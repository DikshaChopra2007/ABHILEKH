'use strict';
// T-STORE-10: backup with the read-only backup identity, restore into a second,
// empty instance, and prove every version's bytes match a SHA-256 manifest.
const fs = require('node:fs');
const path = require('node:path');
const {
  ListObjectVersionsCommand, GetObjectCommand, CreateBucketCommand, PutObjectLockConfigurationCommand,
  PutObjectCommand, GetObjectRetentionCommand,
} = require('@aws-sdk/client-s3');
const H = require('./helpers');

const { b, clients: c, cfg, record, sha256, bodyToBuffer, docker, client, waitReady, run } = H;

describe(`[${cfg.provider}] T-STORE-10 backup and restore`, () => {
  let restoreAdmin;
  beforeAll(async () => {
    const envFile = path.join(__dirname, '..', '.env.eval');
    docker('compose', '-f', cfg.composeFile, '--env-file', envFile, '--profile', 'restore', 'up', '-d', `${cfg.provider}-restore`);
    await waitReady(cfg, { endpoint: cfg.restoreEndpoint });
    restoreAdmin = client(cfg, 'admin', cfg.restoreEndpoint);
  });
  afterAll(() => {
    restoreAdmin?.destroy();
    // Stop (not remove) the restore instance; its volume is kept for review.
    docker('stop', cfg.restoreContainer);
  });

  test('all evidence versions restore byte-identical into an empty instance', async () => {
    // 1. Backup: enumerate every version with the backup identity (read-only).
    const versions = [];
    let deleteMarkers = 0;
    let KeyMarker; let VersionIdMarker;
    do {
      const page = await c.backup.send(new ListObjectVersionsCommand({ Bucket: b.evidence, KeyMarker, VersionIdMarker }));
      versions.push(...(page.Versions || []));
      deleteMarkers += (page.DeleteMarkers || []).length;
      ({ NextKeyMarker: KeyMarker, NextVersionIdMarker: VersionIdMarker } = page);
      if (!page.IsTruncated) KeyMarker = undefined;
    } while (KeyMarker);
    versions.sort((x, y) => (x.Key === y.Key ? new Date(x.LastModified) - new Date(y.LastModified) : x.Key < y.Key ? -1 : 1));

    const manifest = [];
    const t0 = Date.now();
    const blobs = new Map();
    for (const v of versions) {
      const g = await c.backup.send(new GetObjectCommand({ Bucket: b.evidence, Key: v.Key, VersionId: v.VersionId }));
      const buf = await bodyToBuffer(g.Body);
      manifest.push({ key: v.Key, sourceVersionId: v.VersionId, bytes: buf.length, sha256: sha256(buf) });
      blobs.set(v.VersionId, buf);
    }
    const backupMs = Date.now() - t0;

    // 2. Restore into a fresh Object Lock bucket on the second instance, oldest version first.
    await restoreAdmin.send(new CreateBucketCommand({ Bucket: b.evidence, ObjectLockEnabledForBucket: true }));
    await restoreAdmin.send(new PutObjectLockConfigurationCommand({
      Bucket: b.evidence,
      ObjectLockConfiguration: { ObjectLockEnabled: 'Enabled', Rule: { DefaultRetention: { Mode: 'GOVERNANCE', Days: 1 } } },
    }));
    const t1 = Date.now();
    for (const m of manifest) {
      const r = await restoreAdmin.send(new PutObjectCommand({ Bucket: b.evidence, Key: m.key, Body: blobs.get(m.sourceVersionId) }));
      m.restoredVersionId = r.VersionId;
    }
    const restoreMs = Date.now() - t1;

    // 3. Verify every restored version against the manifest.
    let mismatches = 0; let notGovernance = 0;
    for (const m of manifest) {
      const g = await restoreAdmin.send(new GetObjectCommand({ Bucket: b.evidence, Key: m.key, VersionId: m.restoredVersionId }));
      if (sha256(await bodyToBuffer(g.Body)) !== m.sha256) mismatches++;
      const ret = await restoreAdmin.send(new GetObjectRetentionCommand({ Bucket: b.evidence, Key: m.key, VersionId: m.restoredVersionId }));
      if (ret.Retention?.Mode !== 'GOVERNANCE') notGovernance++;
    }
    const restoredList = await restoreAdmin.send(new ListObjectVersionsCommand({ Bucket: b.evidence }));
    const restoredCount = (restoredList.Versions || []).length;
    const versionIdsPreserved = manifest.every((m) => m.restoredVersionId === m.sourceVersionId);

    fs.writeFileSync(path.join(cfg.runtimeDir, `${cfg.provider}-${run.runId}-restore-manifest.json`), JSON.stringify(manifest.map(({ key, sourceVersionId, restoredVersionId, bytes, sha256: h }) => ({ key, sourceVersionId, restoredVersionId, bytes, sha256: h })), null, 2));
    record('T-STORE-10', {
      versions: manifest.length, deleteMarkersSkipped: deleteMarkers,
      totalBytes: manifest.reduce((a, m) => a + m.bytes, 0), backupMs, restoreMs,
      mismatches, notGovernance, restoredCount, versionIdsPreserved,
    });
    expect(manifest.length).toBeGreaterThan(10);
    expect(mismatches).toBe(0);
    expect(notGovernance).toBe(0);
    expect(restoredCount).toBe(manifest.length);
  });
});
