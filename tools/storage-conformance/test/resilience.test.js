'use strict';
// T-STORE-12 (graceful restart and hard kill), T-STORE-14 (lock still enforced
// after restart), T-STORE-15 (kill during a multipart upload). Uses only the
// evaluation container; never touches the main "abhilekh" stack.
const crypto = require('node:crypto');
const {
  PutObjectCommand, GetObjectCommand, HeadObjectCommand, DeleteObjectCommand, GetObjectRetentionCommand,
  CreateMultipartUploadCommand, UploadPartCommand, ListPartsCommand, AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
} = require('@aws-sdk/client-s3');
const H = require('./helpers');

const { b, clients: c, cfg, attempt, record, sha256, bodyToBuffer, evidenceKey, docker, waitReady } = H;
const MiB = 1024 * 1024;
const rand = (n) => crypto.randomBytes(n);

const objects = [];
async function seed(n) {
  for (let i = 0; i < n; i++) {
    const body = rand(64 * 1024 + i);
    const key = evidenceKey();
    const r = await c.app.send(new PutObjectCommand({ Bucket: b.evidence, Key: key, Body: body }));
    objects.push({ key, versionId: r.VersionId, sha: sha256(body) });
  }
}
async function verifyOnce() {
  const failures = [];
  for (const [i, o] of objects.entries()) {
    const g = await attempt(() => c.backup.send(new GetObjectCommand({ Bucket: b.evidence, Key: o.key, VersionId: o.versionId })));
    if (!g.ok) { failures.push({ i, status: g.status, code: g.code }); continue; }
    if (sha256(await bodyToBuffer(g.res.Body)) !== o.sha) failures.push({ i, mismatch: true });
  }
  return failures;
}
// Separates transient unavailability right after a start from real loss or
// corruption: retries for up to 120 s and reports what the first pass saw.
async function verifyAll(label) {
  const t0 = Date.now();
  const first = await verifyOnce();
  let last = first;
  while (last.length && Date.now() - t0 < 120000) {
    await new Promise((r) => setTimeout(r, 2000));
    last = await verifyOnce();
  }
  if (label) record('T-STORE-12', { case: `verify-${label}`, objects: objects.length, firstPassFailures: first, remainingFailures: last, fullyReadableAfterMs: last.length ? null : Date.now() - t0 });
  if (last.some((f) => f.mismatch)) throw new Error('content mismatch after restart');
  return last.length;
}
async function lockStillEnforced() {
  const o = objects[0];
  const r = await c.backup.send(new GetObjectRetentionCommand({ Bucket: b.evidence, Key: o.key, VersionId: o.versionId }));
  const del = await attempt(() => c.ops.send(new DeleteObjectCommand({ Bucket: b.evidence, Key: o.key, VersionId: o.versionId })));
  const still = (await attempt(() => c.backup.send(new HeadObjectCommand({ Bucket: b.evidence, Key: o.key, VersionId: o.versionId })))).ok;
  return { mode: r.Retention?.Mode, deleteDenied: !del.ok, status: del.status, still };
}
async function waitS3() {
  // Ready = the backup identity can read a known version again (not merely an open port).
  const o = objects[0];
  const t0 = Date.now();
  for (;;) {
    const r = await attempt(() => c.backup.send(new HeadObjectCommand({ Bucket: b.evidence, Key: o.key, VersionId: o.versionId })));
    if (r.ok) return Date.now() - t0;
    if (Date.now() - t0 > 180000) throw new Error('not ready after 180 s');
    await new Promise((res) => setTimeout(res, 500));
  }
}

describe(`[${cfg.provider}] T-STORE-12/14 restart behaviour`, () => {
  beforeAll(async () => { await seed(20); });

  test('graceful restart: all versions intact, lock enforced (T-STORE-12, T-STORE-14)', async () => {
    const t0 = Date.now();
    docker('restart', cfg.container);
    const readyMs = await waitS3();
    record('T-STORE-12', { case: 'graceful-restart', totalMs: Date.now() - t0, readyAfterStartMs: readyMs });
    expect(await verifyAll('graceful')).toBe(0);
    const lock = await lockStillEnforced();
    record('T-STORE-14', { case: 'after-graceful-restart', ...lock });
    expect(lock).toMatchObject({ mode: 'GOVERNANCE', deleteDenied: true, still: true });
  });

  test('hard kill (SIGKILL) and start: all versions intact, lock enforced', async () => {
    await seed(10); // written just before the kill
    docker('kill', cfg.container);
    const t0 = Date.now();
    docker('start', cfg.container);
    const readyMs = await waitS3();
    record('T-STORE-12', { case: 'kill-start', readyMs: Date.now() - t0, probeMs: readyMs });
    expect(await verifyAll('kill')).toBe(0);
    const lock = await lockStillEnforced();
    record('T-STORE-14', { case: 'after-kill', ...lock });
    expect(lock).toMatchObject({ mode: 'GOVERNANCE', deleteDenied: true, still: true });
  });

  test('permissions survive restart: app still denied delete, still allowed put', async () => {
    const o = objects[1];
    const del = await attempt(() => c.app.send(new DeleteObjectCommand({ Bucket: b.evidence, Key: o.key })));
    expect(del.ok).toBe(false);
    const put = await attempt(() => c.app.send(new PutObjectCommand({ Bucket: b.evidence, Key: evidenceKey(), Body: rand(100) })));
    expect(put.ok).toBe(true);
  });
});

describe(`[${cfg.provider}] T-STORE-15 kill during multipart upload`, () => {
  test('no partial object becomes visible; the upload can be aborted or retried cleanly', async () => {
    const key = `uploads/${H.uuid()}`;
    const mpu = await c.app.send(new CreateMultipartUploadCommand({ Bucket: b.staging, Key: key }));
    const p1 = await c.app.send(new UploadPartCommand({ Bucket: b.staging, Key: key, UploadId: mpu.UploadId, PartNumber: 1, Body: rand(8 * MiB) }));
    // Part 2 is in flight when the container is killed.
    const inflight = attempt(() => c.app.send(new UploadPartCommand({ Bucket: b.staging, Key: key, UploadId: mpu.UploadId, PartNumber: 2, Body: rand(64 * MiB) })));
    await new Promise((r) => setTimeout(r, 150));
    docker('kill', cfg.container);
    const part2 = await inflight;
    docker('start', cfg.container);
    await waitS3();

    const head = await attempt(() => c.app.send(new HeadObjectCommand({ Bucket: b.staging, Key: key })));
    const parts = await attempt(() => c.app.send(new ListPartsCommand({ Bucket: b.staging, Key: key, UploadId: mpu.UploadId })));
    const abort = await attempt(() => c.app.send(new AbortMultipartUploadCommand({ Bucket: b.staging, Key: key, UploadId: mpu.UploadId })));
    record('T-STORE-15', {
      part2: { ok: part2.ok, status: part2.status, code: part2.code },
      headAfter: head.status,
      listParts: { ok: parts.ok, status: parts.status, partNumbers: (parts.res?.Parts || []).map((p) => p.PartNumber) },
      abort: { ok: abort.ok, status: abort.status, code: abort.code },
      part1ETagKnown: Boolean(p1.ETag),
    });
    expect(head.status).toBe(404); // no partial object

    // A fresh upload of the same key succeeds after the crash.
    const fresh = await c.app.send(new CreateMultipartUploadCommand({ Bucket: b.staging, Key: key }));
    const body = rand(6 * MiB);
    const up = await c.app.send(new UploadPartCommand({ Bucket: b.staging, Key: key, UploadId: fresh.UploadId, PartNumber: 1, Body: body }));
    await c.app.send(new CompleteMultipartUploadCommand({ Bucket: b.staging, Key: key, UploadId: fresh.UploadId, MultipartUpload: { Parts: [{ PartNumber: 1, ETag: up.ETag }] } }));
    const got = await c.app.send(new GetObjectCommand({ Bucket: b.staging, Key: key }));
    expect(sha256(await bodyToBuffer(got.Body))).toBe(sha256(body));
  });

  test('all earlier versions still intact after the second kill', async () => {
    expect(await verifyAll('kill-during-multipart')).toBe(0);
  });
});
