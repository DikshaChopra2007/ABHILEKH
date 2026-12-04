// Shared test helpers. The tests run against the development object store
// (docker compose --profile storage --profile scan) with SYNTHETIC data only.
//
// Every evidence object a test creates is tracked and removed at the end by
// the ops identity with governance bypass: the documented orphan-removal
// procedure (DOCUMENT_STORAGE_DESIGN §8). Nothing else is ever deleted.
import path from 'node:path';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { Readable } from 'node:stream';
import { DeleteObjectCommand, ListObjectVersionsCommand, type S3Client } from '@aws-sdk/client-s3';
import { createS3Client } from '../src/client.ts';
import { storageConfigFromEnv, type S3Credentials } from '../src/config.ts';
import { EvidenceStore, type EvidenceTarget } from '../src/evidence-store.ts';

export const REPO = path.resolve(import.meta.dirname, '..', '..');
process.loadEnvFile(path.join(REPO, '.env'));

export const cfg = storageConfigFromEnv(process.env);
export const store = new EvidenceStore(cfg);

export function cred(prefix: 'ADMIN' | 'APP' | 'OPS' | 'BACKUP'): S3Credentials {
  return { accessKeyId: process.env[`OBJECTSTORE_${prefix}_ACCESS_KEY`]!, secretAccessKey: process.env[`OBJECTSTORE_${prefix}_SECRET_KEY`]! };
}
// Raw clients with maxAttempts 1, so denials and failures are observed exactly.
const raw = (c: S3Credentials): S3Client => createS3Client({ ...cfg, maxAttempts: 1 }, c);
export const app = raw(cred('APP'));
export const ops = raw(cred('OPS'));
export const backup = raw(cred('BACKUP'));
export const admin = raw(cred('ADMIN'));

// The scanning workflow (tools/scan-conformance, verified T-SCAN suite).
const require = createRequire(import.meta.url);
const scanPolicy = require('../../tools/scan-conformance/src/scan-policy.js');
export const fixtures = require('../../tools/scan-conformance/src/fixtures.js');
export const scanCfg = scanPolicy.configFromEnv({ ...process.env, SCAN_MODE: 'required' });
export const scanUpload = (buf: Buffer, filename: string): Promise<{ outcome: string; reasons: string[]; signatures: string[] }> =>
  scanPolicy.scanUpload(buf, scanCfg, { filename });

export const MiB = 1024 * 1024;
export const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
export const target = (): EvidenceTarget => ({ caseId: randomUUID(), documentId: randomUUID(), versionId: randomUUID() });

export async function toBuffer(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const c of stream) chunks.push(c as Buffer);
  return Buffer.concat(chunks);
}

/** A synthetic random stream of `size` bytes, produced in 1 MiB chunks (never buffered whole). */
export function syntheticStream(size: number): { stream: Readable; digest: () => string } {
  const hash = createHash('sha256');
  let left = size;
  const stream = new Readable({
    read() {
      if (left <= 0) { this.push(null); return; }
      const buf = randomBytes(Math.min(MiB, left));
      left -= buf.length;
      hash.update(buf);
      this.push(buf);
    },
  });
  return { stream, digest: () => hash.digest('hex') };
}

/** Runs an S3 call and returns { ok, status, name } instead of throwing. */
export async function attempt(fn: () => Promise<{ $metadata?: { httpStatusCode?: number } }>): Promise<{ ok: boolean; status: number; name?: string }> {
  try {
    const r = await fn();
    return { ok: true, status: r.$metadata?.httpStatusCode ?? 200 };
  } catch (e) {
    const err = e as { name?: string; $metadata?: { httpStatusCode?: number } };
    return { ok: false, status: err.$metadata?.httpStatusCode ?? 0, name: err.name };
  }
}

const created = new Set<string>();
export const track = (key: string) => { created.add(key); };

/** Removes every version and delete marker of tracked test keys (ops + governance bypass). */
export async function cleanupEvidence(): Promise<number> {
  let removed = 0;
  for (const key of created) {
    const l = await ops.send(new ListObjectVersionsCommand({ Bucket: cfg.buckets.evidence, Prefix: key }));
    for (const v of [...(l.Versions ?? []), ...(l.DeleteMarkers ?? [])]) {
      if (v.Key !== key) continue;
      await ops.send(new DeleteObjectCommand({ Bucket: cfg.buckets.evidence, Key: key, VersionId: v.VersionId, BypassGovernanceRetention: true }));
      removed++;
    }
  }
  created.clear();
  return removed;
}

/** Stage → read back → scan → promote or discard: the backend's upload pipeline (DOCUMENT_STORAGE_DESIGN §4). */
export async function uploadPipeline(content: Buffer, filename: string, contentType: string) {
  const staged = await store.stage(content, { maxBytes: Number(process.env.UPLOAD_MAX_BYTES ?? 100 * MiB) });
  const stagedBytes = await toBuffer(await store.openStaged(staged.stagingKey));
  const verdict = await scanUpload(stagedBytes, filename);
  let evidence = null;
  if (verdict.outcome === 'ACCEPT' || verdict.outcome === 'ACCEPT_NO_PREVIEW') {
    const t = target();
    evidence = await store.promote(staged.stagingKey, t, {
      sha256: staged.sha256, bytes: staged.bytes, contentType, preview: verdict.outcome === 'ACCEPT' ? 'allowed' : 'blocked',
    });
    track(evidence.key);
  }
  await store.discardStaged(staged.stagingKey);
  return { staged, verdict, evidence };
}
