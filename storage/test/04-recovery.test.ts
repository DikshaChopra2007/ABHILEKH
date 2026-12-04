// T-OBJ-14…16: recovery behaviour on the development store.
//   14 accidental delete (delete marker) is recoverable; pinned reads never break
//   15 backup identity can enumerate and re-hash every evidence version (restore manifest)
//   16 store restart: the API fails closed (UNAVAILABLE) while down, then data is intact
// Restoring into a NEW bucket, with version-ID re-mapping, was verified on both
// candidates in the Q-06 evaluation (T-STORE-10, OBJECT_STORE_EVALUATION.md).
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, ListObjectVersionsCommand } from '@aws-sdk/client-s3';
import { StorageError } from '../src/errors.ts';
import type { PromotedEvidence } from '../src/evidence-store.ts';
import { MiB, app, attempt, backup, cfg, cleanupEvidence, ops, sha256, store, target, track } from './helpers.ts';

test.after(async () => { await cleanupEvidence(); });

const E = cfg.buckets.evidence;
const CONTAINER = process.env.OBJECTSTORE_CONTAINER || 'abhilekh-objectstore-1';

async function promoteNew(content: Buffer): Promise<PromotedEvidence> {
  const s = await store.stage(content, { maxBytes: MiB });
  const e = await store.promote(s.stagingKey, target(), { sha256: s.sha256, bytes: s.bytes, contentType: 'application/pdf', preview: 'allowed' });
  track(e.key);
  await store.discardStaged(s.stagingKey);
  return e;
}

test('T-OBJ-14 accidental delete creates only a delete marker: pinned reads keep working, and ops recovers by removing the marker', async () => {
  const content = Buffer.from('recoverable evidence');
  const e = await promoteNew(content);
  // An operator mistake: a delete without a version ID.
  const del = await ops.send(new DeleteObjectCommand({ Bucket: E, Key: e.key }));
  assert.equal(del.DeleteMarker, true);
  assert.equal((await attempt(() => app.send(new HeadObjectCommand({ Bucket: E, Key: e.key })))).ok, false, 'unpinned lookup now fails');
  assert.equal((await store.verifyEvidence(e, sha256(content))).ok, true, 'the pinned version is untouched');
  // Recovery: delete the delete marker (not retention-locked; no bypass needed).
  await ops.send(new DeleteObjectCommand({ Bucket: E, Key: e.key, VersionId: del.VersionId }));
  const head = await app.send(new HeadObjectCommand({ Bucket: E, Key: e.key }));
  assert.equal(head.VersionId, e.objectVersionId, 'original version is current again');
});

test('T-OBJ-15 backup identity: enumerate every version and re-hash it (restore manifest key → version → SHA-256)', async () => {
  const items = await Promise.all([0, 1, 2].map(async (i) => {
    const content = Buffer.from(`backup item ${i} ${'z'.repeat(1000 * (i + 1))}`);
    return { e: await promoteNew(content), sha: sha256(content) };
  }));
  const manifest: Array<{ key: string; versionId: string; sha256: string }> = [];
  for (const { e } of items) {
    const l = await backup.send(new ListObjectVersionsCommand({ Bucket: E, Prefix: e.key }));
    for (const v of l.Versions ?? []) {
      const body = (await backup.send(new GetObjectCommand({ Bucket: E, Key: v.Key!, VersionId: v.VersionId! }))).Body as AsyncIterable<Uint8Array>;
      const h = createHash('sha256');
      for await (const c of body) h.update(c);
      manifest.push({ key: v.Key!, versionId: v.VersionId!, sha256: h.digest('hex') });
    }
  }
  assert.equal(manifest.length, 3);
  for (const { e, sha } of items) {
    const m = manifest.find((x) => x.key === e.key)!;
    assert.equal(m.versionId, e.objectVersionId);
    assert.equal(m.sha256, sha);
  }
});

test('T-OBJ-16 store restart: operations fail closed with UNAVAILABLE while it is down, then evidence is intact and uploads work again', { timeout: 300_000 }, async () => {
  const content = Buffer.from('survives a restart');
  const e = await promoteNew(content);
  execFileSync('docker', ['stop', CONTAINER], { stdio: 'ignore' });
  try {
    await assert.rejects(store.stage(Buffer.from('during outage'), { maxBytes: MiB }), (x: unknown) => x instanceof StorageError && x.code === 'UNAVAILABLE');
    await assert.rejects(store.openEvidence(e), (x: unknown) => x instanceof StorageError && x.code === 'UNAVAILABLE');
  } finally {
    execFileSync('docker', ['start', CONTAINER], { stdio: 'ignore' });
  }
  // Wait until the store API reports ready (it fails closed until then).
  const t0 = Date.now();
  const seen = new Set<string>();
  for (;;) {
    try { await store.checkReadiness(); break; } catch (x) {
      seen.add(x instanceof StorageError ? x.code : String(x));
      if (Date.now() - t0 > 240_000) throw new Error(`store not ready after restart; errors: ${[...seen].join(',')}`);
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  console.log(JSON.stringify({ readyAfterMs: Date.now() - t0, errorsWhileStarting: [...seen] }));
  // Reads can still see the short post-restart 500/503 window (condition C-4): the SDK retries.
  let ok = false;
  for (let i = 0; i < 30 && !ok; i++) {
    try { ok = (await store.verifyEvidence(e, sha256(content))).ok; } catch { await new Promise((r) => setTimeout(r, 2000)); }
  }
  assert.equal(ok, true, 'evidence intact after restart');
  const again = await promoteNew(Buffer.from('upload after restart'));
  assert.equal((await store.verifyEvidence(again, sha256(Buffer.from('upload after restart')))).ok, true);
});
