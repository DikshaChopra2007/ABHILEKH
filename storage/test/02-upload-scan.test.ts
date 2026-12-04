// T-OBJ-01…07: provisioning check, readiness, staging uploads and the full
// upload → scan → promote workflow with ClamAV, through the EvidenceStore API.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { HeadObjectCommand, ListMultipartUploadsCommand } from '@aws-sdk/client-s3';
import { provision } from '../src/provision/provision.ts';
import { SeaweedFsAdmin } from '../src/provision/providers/seaweedfs.ts';
import { StorageError } from '../src/errors.ts';
import {
  MiB, admin, app, attempt, cfg, cleanupEvidence, cred, fixtures, sha256, store, syntheticStream, toBuffer, track, target, uploadPipeline, scanUpload,
} from './helpers.ts';

test.after(async () => { await cleanupEvidence(); });

const multipartCount = async () =>
  ((await admin.send(new ListMultipartUploadsCommand({ Bucket: cfg.buckets.staging, Prefix: 'uploads/' }))).Uploads ?? []).length;
const isCode = (code: string) => (e: unknown) => e instanceof StorageError && e.code === code;

test('T-OBJ-01 provisioned configuration verifies (read-only check): versioning, GOVERNANCE lock, expiry, identities, no anonymous access', async () => {
  const report = await provision({
    cfg, check: true, evidenceRetentionDays: 1, stagingExpiryDays: 1,
    identities: { admin: cred('ADMIN'), app: cred('APP'), ops: cred('OPS'), backup: cred('BACKUP') },
    provider: new SeaweedFsAdmin(process.env.OBJECTSTORE_CONTAINER || 'abhilekh-objectstore-1'),
  });
  assert.equal(report.evidence.versioning, 'Enabled');
  assert.equal(report.evidence.objectLock, 'Enabled');
  assert.equal(report.evidence.retentionMode, 'GOVERNANCE');
  assert.equal(report.staging.versioning, 'Off');
  assert.ok(report.staging.expiryDays! >= 1 && report.staging.abortIncompleteDays! >= 1);
  assert.deepEqual(Object.keys(report.checks).sort(), ['anonymousDenied', 'appIdentity', 'backupIdentity', 'evidenceObjectLock', 'evidenceVersioning', 'opsIdentity', 'stagingLifecycle']);
});

test('T-OBJ-02 readiness check as the app identity: evidence lock confirmed, staging writable', async () => {
  const r = await store.checkReadiness();
  assert.equal(r.retentionMode, 'GOVERNANCE');
});

test('T-OBJ-03 staging: small and 100 MiB streamed (multipart) uploads, hash and size exact, full and ranged reads', async () => {
  const small = Buffer.from('synthetic evidence ' + 'x'.repeat(1000));
  const s = await store.stage(small, { maxBytes: 100 * MiB });
  assert.equal(s.sha256, sha256(small));
  assert.equal(s.bytes, small.length);
  assert.deepEqual(await toBuffer(await store.openStaged(s.stagingKey)), small);
  assert.deepEqual(await toBuffer(await store.openStaged(s.stagingKey, { start: 0, end: 8 })), small.subarray(0, 9));
  await store.discardStaged(s.stagingKey);
  await assert.rejects(store.openStaged(s.stagingKey), isCode('NOT_FOUND'));

  const big = syntheticStream(100 * MiB);
  const before = await multipartCount();
  const b = await store.stage(big.stream, { maxBytes: 100 * MiB });
  assert.equal(b.bytes, 100 * MiB);
  assert.equal(b.sha256, big.digest());
  assert.equal(await multipartCount(), before, 'no multipart upload left open');
  await store.discardStaged(b.stagingKey);
});

test('T-OBJ-04 staging fails closed: oversize and aborted sources leave no object and no open multipart upload', async () => {
  const before = await multipartCount();
  const over = syntheticStream(30 * MiB);
  await assert.rejects(store.stage(over.stream, { maxBytes: 20 * MiB }), isCode('TOO_LARGE'));
  const small = syntheticStream(2 * MiB);
  await assert.rejects(store.stage(small.stream, { maxBytes: 1 * MiB }), isCode('TOO_LARGE'));

  let sent = 0;
  const broken = new Readable({
    read() {
      if (sent >= 20 * MiB) { this.destroy(new Error('client disconnected')); return; }
      sent += MiB;
      this.push(Buffer.alloc(MiB, 7));
    },
  });
  await assert.rejects(store.stage(broken, { maxBytes: 100 * MiB }), isCode('ABORTED'));
  assert.equal(await multipartCount(), before, 'aborted uploads leave no open multipart upload');
});

test('T-OBJ-05 clean file: stage → scan (ClamAV) → promote under GOVERNANCE → pinned read returns the exact bytes', async () => {
  const content = Buffer.from('%PDF-1.4\n% synthetic clean evidence\n' + 'y'.repeat(5000));
  const r = await uploadPipeline(content, 'statement.pdf', 'application/pdf');
  assert.equal(r.verdict.outcome, 'ACCEPT');
  assert.ok(r.evidence);
  assert.equal(r.evidence.retentionMode, 'GOVERNANCE');
  assert.ok(r.evidence.retainUntil.getTime() > Date.now());
  const got = await store.openEvidence(r.evidence);
  assert.deepEqual(await toBuffer(got.body), content);
  assert.equal(got.sha256, sha256(content));
  assert.equal(got.preview, 'allowed');
  assert.equal(got.contentType, 'application/pdf');
  await assert.rejects(store.openStaged(r.staged.stagingKey), isCode('NOT_FOUND'), 'staging cleaned');
});

test('T-OBJ-06 EICAR: rejected by the scan, discarded from staging, never written to evidence', async () => {
  const r = await uploadPipeline(fixtures.eicar(), 'invoice.pdf', 'application/pdf');
  assert.equal(r.verdict.outcome, 'REJECT_MALWARE');
  assert.equal(r.evidence, null);
  await assert.rejects(store.openStaged(r.staged.stagingKey), isCode('NOT_FOUND'));
});

test('T-OBJ-07 macro document: kept, preview blocked, not treated as malware', async () => {
  const r = await uploadPipeline(fixtures.docx({ macro: true }), 'report.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  assert.equal(r.verdict.outcome, 'ACCEPT_NO_PREVIEW');
  const got = await store.openEvidence(r.evidence!);
  assert.equal(got.preview, 'blocked');
  got.body.destroy();
});

test('T-OBJ-08 100 MiB file through the whole workflow: staged, fully scanned, promoted, re-hashed from evidence', async () => {
  const content = Buffer.alloc(100 * MiB);
  for (let i = 0; i < content.length; i += 4096) content.writeUInt32LE(i, i); // synthetic, non-trivial
  const r = await uploadPipeline(content, 'cctv-export.pdf', 'application/pdf');
  assert.equal(r.verdict.outcome, 'ACCEPT', JSON.stringify(r.verdict.reasons));
  const v = await store.verifyEvidence(r.evidence!, sha256(content));
  assert.deepEqual(v, { ok: true, sha256: sha256(content), bytes: 100 * MiB });
  const h = await attempt(() => app.send(new HeadObjectCommand({ Bucket: cfg.buckets.evidence, Key: r.evidence!.key, VersionId: r.evidence!.objectVersionId })));
  assert.equal(h.status, 200);
});

test('T-OBJ-08b scan verdict must come from the staged bytes: the staged copy is what gets promoted', async () => {
  const s = await store.stage(Buffer.from('original'), { maxBytes: MiB });
  // promote() refuses when the declared size differs from the staged object.
  await assert.rejects(store.promote(s.stagingKey, target(), { sha256: s.sha256, bytes: s.bytes + 1, contentType: 'text/plain', preview: 'allowed' }), isCode('INTEGRITY'));
  const verdict = await scanUpload(await toBuffer(await store.openStaged(s.stagingKey)), 'note.txt');
  assert.equal(verdict.outcome, 'ACCEPT');
  const e = await store.promote(s.stagingKey, target(), { sha256: s.sha256, bytes: s.bytes, contentType: 'text/plain', preview: 'allowed' });
  track(e.key);
  assert.equal((await store.verifyEvidence(e, s.sha256)).ok, true);
  await store.discardStaged(s.stagingKey);
});
