// Evidence storage operations the backend uses (DOCUMENT_STORAGE_DESIGN §4–§9),
// written against the standard S3 API only, so the provider stays replaceable
// (AD-05, Q-06).
//
// Guarantees, and which layer provides each:
//   - Rejected or infected bytes never reach evidence: upload goes to staging
//     first, and promote() is called only after validation and scanning.
//   - No overwrite: promote() copies with `If-None-Match: *`, so the store
//     itself refuses an existing key (atomic). Keys are unique UUID paths.
//   - No deletion or alteration by the app: identity policy (no delete, no
//     retention change, no bypass) plus Object Lock GOVERNANCE retention.
//   - What was stored is what is served: reads are pinned to the object
//     version ID, and promote() verifies that the version is retention-locked.
//
// Never logs credentials or object content.
import { createHash, randomUUID } from 'node:crypto';
import { pipeline, Readable, Transform } from 'node:stream';
import {
  CopyObjectCommand, DeleteObjectCommand, GetObjectCommand, GetObjectLockConfigurationCommand,
  GetObjectRetentionCommand, HeadObjectCommand, PutObjectCommand, type S3Client,
} from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import type { StorageConfig } from './config.ts';
import { createS3Client } from './client.ts';
import { StorageError, toStorageError } from './errors.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const STAGING_KEY = /^uploads\/([0-9a-f-]{36})$/;

export interface EvidenceTarget { caseId: string; documentId: string; versionId: string }
export type Preview = 'allowed' | 'blocked';

/** What the backend persists in document_versions (storage_bucket, storage_key, storage_object_version_id). */
export interface EvidenceRef {
  bucket: string;
  key: string;
  objectVersionId: string;
}

export interface StagedUpload { uploadId: string; stagingKey: string; sha256: string; bytes: number }
export interface PromotedEvidence extends EvidenceRef { sha256: string; bytes: number; retainUntil: Date; retentionMode: string }
export interface ByteRange { start: number; end: number } // inclusive, as in HTTP Range

function assertUuid(name: string, v: string): void {
  if (typeof v !== 'string' || !UUID.test(v)) throw new StorageError('INVALID', 'validate', `${name} must be a lowercase UUID`);
}

export function evidenceKey(t: EvidenceTarget): string {
  assertUuid('caseId', t.caseId);
  assertUuid('documentId', t.documentId);
  assertUuid('versionId', t.versionId);
  return `v1/cases/${t.caseId}/documents/${t.documentId}/versions/${t.versionId}`;
}

function assertStagingKey(key: string): void {
  const m = STAGING_KEY.exec(key);
  if (!m || !UUID.test(m[1])) throw new StorageError('INVALID', 'validate', 'not a staging key (uploads/{uuid})');
}

function rangeHeader(r?: ByteRange): string | undefined {
  if (!r) return undefined;
  if (!Number.isSafeInteger(r.start) || !Number.isSafeInteger(r.end) || r.start < 0 || r.end < r.start) {
    throw new StorageError('INVALID', 'validate', 'invalid byte range');
  }
  return `bytes=${r.start}-${r.end}`;
}

async function call<T>(operation: string, fn: () => Promise<T>): Promise<T> {
  try { return await fn(); } catch (e) { throw toStorageError(operation, e); }
}

export class EvidenceStore {
  readonly s3: S3Client;
  readonly buckets: StorageConfig['buckets'];
  private readonly partSize: number;

  constructor(cfg: StorageConfig, s3: S3Client = createS3Client(cfg)) {
    this.s3 = s3;
    this.buckets = cfg.buckets;
    this.partSize = cfg.partSizeBytes;
  }

  /**
   * Startup check (run before accepting uploads). Fails closed if the evidence
   * bucket is not protected by Object Lock GOVERNANCE default retention, or if
   * staging is not writable.
   */
  async checkReadiness(): Promise<{ retentionMode: string; retentionDays?: number; retentionYears?: number }> {
    const lock = await call('readiness.lock', () => this.s3.send(new GetObjectLockConfigurationCommand({ Bucket: this.buckets.evidence })));
    const rule = lock.ObjectLockConfiguration?.Rule?.DefaultRetention;
    if (lock.ObjectLockConfiguration?.ObjectLockEnabled !== 'Enabled' || rule?.Mode !== 'GOVERNANCE') {
      throw new StorageError('INTEGRITY', 'readiness', 'evidence bucket has no Object Lock GOVERNANCE default retention; refusing to store evidence');
    }
    const probe = `uploads/${randomUUID()}`;
    await call('readiness.staging', () => this.s3.send(new PutObjectCommand({ Bucket: this.buckets.staging, Key: probe, Body: '' })));
    await call('readiness.staging', () => this.s3.send(new DeleteObjectCommand({ Bucket: this.buckets.staging, Key: probe })));
    return { retentionMode: rule.Mode, retentionDays: rule.Days, retentionYears: rule.Years };
  }

  /**
   * Streams an upload into staging while computing SHA-256 and the byte count.
   * Over `maxBytes`, or if the source fails, the upload is aborted and nothing
   * is left behind (the staging lifecycle rule is the backstop).
   */
  async stage(source: Readable | Uint8Array, opts: { maxBytes: number }): Promise<StagedUpload> {
    if (!Number.isSafeInteger(opts.maxBytes) || opts.maxBytes < 0) throw new StorageError('INVALID', 'stage', 'maxBytes must be a non-negative integer');
    const uploadId = randomUUID();
    const stagingKey = `uploads/${uploadId}`;
    const hash = createHash('sha256');
    let bytes = 0;
    let failure: StorageError | undefined;

    const meter = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        bytes += chunk.length;
        if (bytes > opts.maxBytes) {
          failure = new StorageError('TOO_LARGE', 'stage', `upload exceeds ${opts.maxBytes} bytes`);
          cb(failure);
          return;
        }
        hash.update(chunk);
        cb(null, chunk);
      },
    });
    const src = source instanceof Readable ? source : Readable.from([Buffer.from(source)]);
    pipeline(src, meter, (e) => {
      if (e && !failure) failure = new StorageError('ABORTED', 'stage', 'source stream failed', { cause: e });
    });

    const upload = new Upload({
      client: this.s3,
      params: { Bucket: this.buckets.staging, Key: stagingKey, Body: meter, ContentType: 'application/octet-stream' },
      partSize: this.partSize,
      queueSize: 2,
      leavePartsOnError: false, // aborts the multipart upload on failure
    });
    try {
      await upload.done();
    } catch (e) {
      await this.discardStaged(stagingKey).catch(() => undefined);
      throw failure ?? toStorageError('stage', e);
    }
    if (failure) {
      await this.discardStaged(stagingKey).catch(() => undefined);
      throw failure;
    }
    const head = await call('stage.verify', () => this.s3.send(new HeadObjectCommand({ Bucket: this.buckets.staging, Key: stagingKey })));
    if (head.ContentLength !== bytes) {
      await this.discardStaged(stagingKey).catch(() => undefined);
      throw new StorageError('INTEGRITY', 'stage', `staged size ${head.ContentLength} != streamed size ${bytes}`);
    }
    return { uploadId, stagingKey, sha256: hash.digest('hex'), bytes };
  }

  /** Reads a staged upload (whole, or a byte range for structural validation). */
  async openStaged(stagingKey: string, range?: ByteRange): Promise<Readable> {
    assertStagingKey(stagingKey);
    const res = await call('staging.get', () => this.s3.send(new GetObjectCommand({ Bucket: this.buckets.staging, Key: stagingKey, Range: rangeHeader(range) })));
    return res.Body as Readable;
  }

  /** Removes a staged upload. Missing objects are not an error. */
  async discardStaged(stagingKey: string): Promise<void> {
    assertStagingKey(stagingKey);
    try {
      await this.s3.send(new DeleteObjectCommand({ Bucket: this.buckets.staging, Key: stagingKey }));
    } catch (e) {
      const err = toStorageError('staging.delete', e);
      if (err.code !== 'NOT_FOUND') throw err;
    }
  }

  /**
   * Server-side copy of a validated, scanned staging object into evidence.
   * The store refuses to overwrite an existing key (If-None-Match: *). The
   * result is verified to be a distinct object version under GOVERNANCE
   * retention before it is returned; only then may the caller commit the DB row.
   */
  async promote(stagingKey: string, target: EvidenceTarget, meta: { sha256: string; bytes: number; contentType: string; preview: Preview }): Promise<PromotedEvidence> {
    assertStagingKey(stagingKey);
    const key = evidenceKey(target);
    if (!SHA256.test(meta.sha256)) throw new StorageError('INVALID', 'promote', 'sha256 must be 64 lowercase hex characters');
    if (meta.preview !== 'allowed' && meta.preview !== 'blocked') throw new StorageError('INVALID', 'promote', 'preview must be allowed or blocked');

    const staged = await call('promote.source', () => this.s3.send(new HeadObjectCommand({ Bucket: this.buckets.staging, Key: stagingKey })));
    if (staged.ContentLength !== meta.bytes) throw new StorageError('INTEGRITY', 'promote', 'staged object size differs from the scanned size');

    let objectVersionId: string | undefined;
    try {
      const res = await this.s3.send(new CopyObjectCommand({
        Bucket: this.buckets.evidence,
        Key: key,
        CopySource: `${this.buckets.staging}/${stagingKey}`,
        IfNoneMatch: '*',
        MetadataDirective: 'REPLACE',
        ContentType: meta.contentType,
        Metadata: { sha256: meta.sha256, preview: meta.preview },
      }));
      objectVersionId = res.VersionId;
    } catch (e) {
      const err = toStorageError('promote.copy', e);
      if (err.code !== 'CONFLICT') throw err;
      // The key exists. Idempotent retry: if it holds exactly this content
      // (an earlier attempt succeeded but its response was lost), use it.
      // Anything else is a refused overwrite.
      const existing = await call('promote.existing', () => this.s3.send(new HeadObjectCommand({ Bucket: this.buckets.evidence, Key: key })));
      if (existing.Metadata?.sha256 !== meta.sha256 || existing.ContentLength !== meta.bytes) {
        throw new StorageError('CONFLICT', 'promote', 'evidence key already exists with different content; overwrite refused', { cause: e });
      }
      objectVersionId = existing.VersionId;
    }
    if (!objectVersionId) throw new StorageError('INTEGRITY', 'promote', 'store returned no object version ID (evidence bucket not versioned?)');

    const ret = await this.retention({ bucket: this.buckets.evidence, key, objectVersionId });
    if (ret.mode !== 'GOVERNANCE' || !(ret.retainUntil.getTime() > Date.now())) {
      throw new StorageError('INTEGRITY', 'promote', 'evidence version is not under GOVERNANCE retention');
    }
    return { bucket: this.buckets.evidence, key, objectVersionId, sha256: meta.sha256, bytes: meta.bytes, retainUntil: ret.retainUntil, retentionMode: ret.mode };
  }

  /** Reads evidence. A version ID is mandatory: reads are always pinned (DOCUMENT_STORAGE_DESIGN §9). */
  async openEvidence(ref: EvidenceRef, range?: ByteRange): Promise<{ body: Readable; contentLength?: number; contentType?: string; sha256?: string; preview?: string }> {
    if (!ref.objectVersionId) throw new StorageError('INVALID', 'evidence.get', 'objectVersionId is required (pinned reads only)');
    this.assertEvidenceRef(ref);
    const res = await call('evidence.get', () => this.s3.send(new GetObjectCommand({ Bucket: ref.bucket, Key: ref.key, VersionId: ref.objectVersionId, Range: rangeHeader(range) })));
    return { body: res.Body as Readable, contentLength: res.ContentLength, contentType: res.ContentType, sha256: res.Metadata?.sha256, preview: res.Metadata?.preview };
  }

  /** Re-hashes a stored version (integrity verification, restore drills). */
  async verifyEvidence(ref: EvidenceRef, expectedSha256: string): Promise<{ ok: boolean; sha256: string; bytes: number }> {
    const { body } = await this.openEvidence(ref);
    const hash = createHash('sha256');
    let bytes = 0;
    try {
      for await (const chunk of body) { hash.update(chunk as Buffer); bytes += (chunk as Buffer).length; }
    } catch (e) { throw toStorageError('evidence.verify', e); }
    const sha256 = hash.digest('hex');
    return { ok: sha256 === expectedSha256, sha256, bytes };
  }

  async retention(ref: EvidenceRef): Promise<{ mode: string; retainUntil: Date }> {
    this.assertEvidenceRef(ref);
    const r = await call('evidence.retention', () => this.s3.send(new GetObjectRetentionCommand({ Bucket: ref.bucket, Key: ref.key, VersionId: ref.objectVersionId })));
    return { mode: r.Retention?.Mode ?? 'NONE', retainUntil: r.Retention?.RetainUntilDate ? new Date(r.Retention.RetainUntilDate) : new Date(0) };
  }

  private assertEvidenceRef(ref: EvidenceRef): void {
    if (ref.bucket !== this.buckets.evidence) throw new StorageError('INVALID', 'validate', 'not the evidence bucket');
    if (!/^v1\/cases\/[0-9a-f-]{36}\/documents\/[0-9a-f-]{36}\/versions\/[0-9a-f-]{36}$/.test(ref.key)) {
      throw new StorageError('INVALID', 'validate', 'not an evidence key');
    }
  }
}
