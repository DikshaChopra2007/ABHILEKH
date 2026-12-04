// T-OBJ-09…13: overwrite protection, pinned reads and identity separation
// (app / ops / backup), exercised on the development store.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DeleteBucketCommand, DeleteObjectCommand, GetObjectCommand, ListObjectVersionsCommand, ListObjectsV2Command,
  PutBucketLifecycleConfigurationCommand, PutObjectCommand, PutObjectLockConfigurationCommand, PutObjectRetentionCommand,
} from '@aws-sdk/client-s3';
import { StorageError } from '../src/errors.ts';
import type { PromotedEvidence } from '../src/evidence-store.ts';
import { MiB, app, attempt, backup, cfg, cleanupEvidence, ops, sha256, store, target, toBuffer, track } from './helpers.ts';

test.after(async () => { await cleanupEvidence(); });

const E = cfg.buckets.evidence;
const isCode = (code: string) => (e: unknown) => e instanceof StorageError && e.code === code;

async function promoteNew(content: Buffer, t = target()): Promise<PromotedEvidence> {
  const s = await store.stage(content, { maxBytes: MiB });
  try {
    const e = await store.promote(s.stagingKey, t, { sha256: s.sha256, bytes: s.bytes, contentType: 'application/pdf', preview: 'allowed' });
    track(e.key);
    return e;
  } finally { await store.discardStaged(s.stagingKey); }
}
const versionsOf = async (key: string) => ((await ops.send(new ListObjectVersionsCommand({ Bucket: E, Prefix: key }))).Versions ?? []).filter((v) => v.Key === key);

test('T-OBJ-09 overwrite refused: promoting different content to an existing key fails with CONFLICT; the original is untouched', async () => {
  const original = Buffer.from('original evidence v1');
  const t = target();
  const first = await promoteNew(original, t);
  await assert.rejects(promoteNew(Buffer.from('tampered replacement'), t), isCode('CONFLICT'));
  const vs = await versionsOf(first.key);
  assert.equal(vs.length, 1, 'still exactly one version');
  assert.equal(vs[0].VersionId, first.objectVersionId);
  assert.equal((await store.verifyEvidence(first, sha256(original))).ok, true);
});

test('T-OBJ-10 promote is idempotent: retrying the same staged upload returns the same version, no duplicate', async () => {
  const s = await store.stage(Buffer.from('retry me'), { maxBytes: MiB });
  const t = target();
  const meta = { sha256: s.sha256, bytes: s.bytes, contentType: 'text/plain', preview: 'allowed' as const };
  const a = await store.promote(s.stagingKey, t, meta);
  track(a.key);
  const b = await store.promote(s.stagingKey, t, meta);
  assert.equal(b.objectVersionId, a.objectVersionId);
  assert.equal((await versionsOf(a.key)).length, 1);
  await store.discardStaged(s.stagingKey);
});

test('T-OBJ-11 a compromised app cannot destroy or alter stored evidence (raw SDK, app identity)', async () => {
  const content = Buffer.from('evidence that must survive');
  const e = await promoteNew(content);
  const results: Record<string, number> = {};
  const denied = async (label: string, fn: () => Promise<{ $metadata?: { httpStatusCode?: number } }>) => {
    const r = await attempt(fn);
    results[label] = r.status;
    assert.equal(r.ok, false, `${label} must be refused`);
  };
  await denied('delete (no version)', () => app.send(new DeleteObjectCommand({ Bucket: E, Key: e.key })));
  await denied('delete version', () => app.send(new DeleteObjectCommand({ Bucket: E, Key: e.key, VersionId: e.objectVersionId })));
  await denied('delete version + bypass header', () => app.send(new DeleteObjectCommand({ Bucket: E, Key: e.key, VersionId: e.objectVersionId, BypassGovernanceRetention: true })));
  await denied('shorten retention', () => app.send(new PutObjectRetentionCommand({ Bucket: E, Key: e.key, VersionId: e.objectVersionId, BypassGovernanceRetention: true, Retention: { Mode: 'GOVERNANCE', RetainUntilDate: new Date(Date.now() + 60_000) } })));
  await denied('list evidence', () => app.send(new ListObjectsV2Command({ Bucket: E })));
  await denied('list versions', () => app.send(new ListObjectVersionsCommand({ Bucket: E })));
  await denied('change lock config', () => app.send(new PutObjectLockConfigurationCommand({ Bucket: E, ObjectLockConfiguration: { ObjectLockEnabled: 'Enabled', Rule: { DefaultRetention: { Mode: 'GOVERNANCE', Days: 1 } } } })));
  await denied('add lifecycle to evidence', () => app.send(new PutBucketLifecycleConfigurationCommand({ Bucket: E, LifecycleConfiguration: { Rules: [{ ID: 'x', Status: 'Enabled', Filter: { Prefix: '' }, Expiration: { Days: 1 } }] } })));
  await denied('delete bucket', () => app.send(new DeleteBucketCommand({ Bucket: E })));
  await denied('conditional overwrite', () => app.send(new PutObjectCommand({ Bucket: E, Key: e.key, Body: 'x', IfNoneMatch: '*' })));

  // Defence in depth: an UNCONDITIONAL PutObject (a bug bypassing the store API)
  // creates a new version, but the original version, its retention, and every
  // pinned read are unchanged.
  const raw = await attempt(() => app.send(new PutObjectCommand({ Bucket: E, Key: e.key, Body: 'overwritten by a bug' })));
  results['unconditional put'] = raw.status;
  assert.equal((await store.verifyEvidence(e, sha256(content))).ok, true, 'pinned read still returns the original bytes');
  assert.equal((await store.retention(e)).mode, 'GOVERNANCE');
  console.log(JSON.stringify(results));
});

test('T-OBJ-12 reads are pinned: the store API refuses a read without an object version ID', async () => {
  const e = await promoteNew(Buffer.from('pinned'));
  await assert.rejects(store.openEvidence({ ...e, objectVersionId: '' }), isCode('INVALID'));
  await assert.rejects(store.openEvidence({ ...e, key: 'v1/../../secrets' }), isCode('INVALID'));
  await assert.rejects(store.openEvidence({ ...e, bucket: cfg.buckets.staging }), isCode('INVALID'));
});

test('T-OBJ-13 ops and backup identities: exactly their documented rights', async () => {
  const content = Buffer.from('identity separation');
  const e = await promoteNew(content);
  // backup: list + read every version; no write, no delete.
  assert.ok((await versionsOf(e.key)).length >= 1);
  assert.equal(sha256(await toBuffer((await backup.send(new GetObjectCommand({ Bucket: E, Key: e.key, VersionId: e.objectVersionId }))).Body as never)), sha256(content));
  assert.equal((await attempt(() => backup.send(new PutObjectCommand({ Bucket: E, Key: e.key, Body: 'x' })))).ok, false);
  assert.equal((await attempt(() => backup.send(new DeleteObjectCommand({ Bucket: E, Key: e.key, VersionId: e.objectVersionId, BypassGovernanceRetention: true })))).ok, false);
  assert.equal((await attempt(() => backup.send(new PutObjectCommand({ Bucket: cfg.buckets.staging, Key: 'uploads/x', Body: 'x' })))).ok, false);
  // ops: cannot write evidence; cannot delete a locked version WITHOUT the bypass header.
  assert.equal((await attempt(() => ops.send(new PutObjectCommand({ Bucket: E, Key: e.key, Body: 'x' })))).ok, false);
  const noBypass = await attempt(() => ops.send(new DeleteObjectCommand({ Bucket: E, Key: e.key, VersionId: e.objectVersionId })));
  assert.equal(noBypass.ok, false, 'Object Lock blocks deletion without explicit governance bypass');
  assert.equal((await store.verifyEvidence(e, sha256(content))).ok, true);
  // ops WITH bypass can remove a confirmed orphan (the documented two-step procedure); done by cleanupEvidence().
});
