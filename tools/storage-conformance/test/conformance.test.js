'use strict';
// T-STORE-01..09, 11, 13: functional and permission conformance on a live provider.
const crypto = require('node:crypto');
const {
  PutObjectCommand, GetObjectCommand, HeadObjectCommand, DeleteObjectCommand, CopyObjectCommand,
  ListObjectsV2Command, ListObjectVersionsCommand, GetBucketVersioningCommand,
  GetObjectRetentionCommand, PutObjectRetentionCommand, GetObjectLockConfigurationCommand,
  PutObjectLockConfigurationCommand, PutBucketLifecycleConfigurationCommand, GetBucketLifecycleConfigurationCommand,
  PutBucketPolicyCommand, CreateBucketCommand, CreateMultipartUploadCommand, UploadPartCommand,
  ListPartsCommand, AbortMultipartUploadCommand,
} = require('@aws-sdk/client-s3');
const { Upload } = require('@aws-sdk/lib-storage');
const H = require('./helpers');

const { b, clients: c, attempt, denied, record, sha256, bodySha256, bodyToBuffer, syntheticStream, evidenceKey, cfg } = H;
const MiB = 1024 * 1024;
const rand = (n) => crypto.randomBytes(n);

async function putEvidence(body, key = evidenceKey()) {
  const r = await c.app.send(new PutObjectCommand({ Bucket: b.evidence, Key: key, Body: body }));
  return { key, versionId: r.VersionId };
}

describe(`[${cfg.provider}] T-STORE-01 basic operations`, () => {
  test('evidence bucket has versioning Enabled', async () => {
    const v = await c.admin.send(new GetBucketVersioningCommand({ Bucket: b.evidence }));
    expect(v.Status).toBe('Enabled');
  });

  test('app: put/get/head/delete on staging', async () => {
    const key = `uploads/${H.uuid()}`;
    const body = rand(64 * 1024);
    await c.app.send(new PutObjectCommand({ Bucket: b.staging, Key: key, Body: body }));
    const got = await c.app.send(new GetObjectCommand({ Bucket: b.staging, Key: key }));
    expect(sha256(await bodyToBuffer(got.Body))).toBe(sha256(body));
    const head = await c.app.send(new HeadObjectCommand({ Bucket: b.staging, Key: key }));
    expect(Number(head.ContentLength)).toBe(body.length);
    await c.app.send(new DeleteObjectCommand({ Bucket: b.staging, Key: key }));
    const after = await attempt(() => c.app.send(new HeadObjectCommand({ Bucket: b.staging, Key: key })));
    expect(after.ok).toBe(false);
    expect(after.status).toBe(404);
  });

  test('app: put/get on evidence returns a VersionId', async () => {
    const body = rand(32 * 1024);
    const { key, versionId } = await putEvidence(body);
    expect(versionId).toBeTruthy();
    const got = await c.app.send(new GetObjectCommand({ Bucket: b.evidence, Key: key, VersionId: versionId }));
    expect(sha256(await bodyToBuffer(got.Body))).toBe(sha256(body));
  });
});

describe(`[${cfg.provider}] T-STORE-02 multipart`, () => {
  test('200 MiB multipart upload to staging round-trips (SHA-256)', async () => {
    const key = `uploads/${H.uuid()}`;
    const src = syntheticStream(200 * MiB);
    const t0 = Date.now();
    await new Upload({ client: c.app, params: { Bucket: b.staging, Key: key, Body: src.stream }, partSize: 16 * MiB, queueSize: 4 }).done();
    const upMs = Date.now() - t0;
    const expected = src.digest();
    const t1 = Date.now();
    const got = await c.app.send(new GetObjectCommand({ Bucket: b.staging, Key: key }));
    const { sha256: actual, bytes } = await bodySha256(got.Body);
    record('T-STORE-02', { sizeMiB: 200, uploadMs: upMs, downloadMs: Date.now() - t1 });
    expect(bytes).toBe(200 * MiB);
    expect(actual).toBe(expected);
    await c.app.send(new DeleteObjectCommand({ Bucket: b.staging, Key: key }));
  });

  test('app can list parts and abort an incomplete multipart upload', async () => {
    const key = `uploads/${H.uuid()}`;
    const mpu = await c.app.send(new CreateMultipartUploadCommand({ Bucket: b.staging, Key: key }));
    await c.app.send(new UploadPartCommand({ Bucket: b.staging, Key: key, UploadId: mpu.UploadId, PartNumber: 1, Body: rand(5 * MiB) }));
    const parts = await c.app.send(new ListPartsCommand({ Bucket: b.staging, Key: key, UploadId: mpu.UploadId }));
    expect(parts.Parts?.length).toBe(1);
    await c.app.send(new AbortMultipartUploadCommand({ Bucket: b.staging, Key: key, UploadId: mpu.UploadId }));
    const after = await attempt(() => c.app.send(new ListPartsCommand({ Bucket: b.staging, Key: key, UploadId: mpu.UploadId })));
    record('T-STORE-02', { listPartsAfterAbort: { ok: after.ok, status: after.status, code: after.code, parts: after.res?.Parts?.length } });
    expect(after.ok).toBe(false);
    const head = await attempt(() => c.app.send(new HeadObjectCommand({ Bucket: b.staging, Key: key })));
    expect(head.status).toBe(404);
  });

  test('100 MiB multipart upload directly to evidence (locked bucket) round-trips', async () => {
    const key = evidenceKey();
    const src = syntheticStream(100 * MiB);
    const res = await attempt(() => new Upload({ client: c.app, params: { Bucket: b.evidence, Key: key, Body: src.stream }, partSize: 16 * MiB, queueSize: 4 }).done());
    record('T-STORE-02', { evidenceMultipart: { ok: res.ok, status: res.status, code: res.code } });
    expect(res.ok).toBe(true);
    const got = await c.app.send(new GetObjectCommand({ Bucket: b.evidence, Key: key, VersionId: res.res.VersionId }));
    expect((await bodySha256(got.Body)).sha256).toBe(src.digest());
  });
});

describe(`[${cfg.provider}] T-STORE-03 promotion copy and ranged reads`, () => {
  test('CopyObject staging -> evidence, then ranged GET by VersionId', async () => {
    const stagingKey = `uploads/${H.uuid()}`;
    const body = rand(3 * MiB);
    await c.app.send(new PutObjectCommand({ Bucket: b.staging, Key: stagingKey, Body: body }));
    const key = evidenceKey();
    const copy = await c.app.send(new CopyObjectCommand({ Bucket: b.evidence, Key: key, CopySource: `${b.staging}/${stagingKey}` }));
    expect(copy.VersionId).toBeTruthy();
    const range = await c.app.send(new GetObjectCommand({ Bucket: b.evidence, Key: key, VersionId: copy.VersionId, Range: 'bytes=1048576-1052671' }));
    const part = await bodyToBuffer(range.Body);
    expect(range.$metadata.httpStatusCode).toBe(206);
    expect(sha256(part)).toBe(sha256(body.subarray(1048576, 1052672)));
    const full = await c.app.send(new GetObjectCommand({ Bucket: b.evidence, Key: key, VersionId: copy.VersionId }));
    expect(sha256(await bodyToBuffer(full.Body))).toBe(sha256(body));
  });
});

describe(`[${cfg.provider}] T-STORE-04 overwrite protection`, () => {
  test('writing the same evidence key keeps the original version byte-identical', async () => {
    const v1 = rand(256 * 1024);
    const v2 = rand(256 * 1024);
    const { key, versionId: first } = await putEvidence(v1);
    const second = (await putEvidence(v2, key)).versionId;
    expect(second).toBeTruthy();
    expect(second).not.toBe(first);
    const got1 = await c.app.send(new GetObjectCommand({ Bucket: b.evidence, Key: key, VersionId: first }));
    expect(sha256(await bodyToBuffer(got1.Body))).toBe(sha256(v1));
    const got2 = await c.app.send(new GetObjectCommand({ Bucket: b.evidence, Key: key, VersionId: second }));
    expect(sha256(await bodyToBuffer(got2.Body))).toBe(sha256(v2));
    const versions = await c.ops.send(new ListObjectVersionsCommand({ Bucket: b.evidence, Prefix: key }));
    expect((versions.Versions || []).filter((v) => v.Key === key).length).toBe(2);
  });

  test('a delete without VersionId (ops) only adds a delete marker; the locked version survives', async () => {
    const body = rand(16 * 1024);
    const { key, versionId } = await putEvidence(body);
    const del = await attempt(() => c.ops.send(new DeleteObjectCommand({ Bucket: b.evidence, Key: key })));
    record('T-STORE-04', { deleteWithoutVersion: { ok: del.ok, status: del.status, code: del.code, deleteMarker: del.res?.DeleteMarker } });
    const got = await c.ops.send(new GetObjectCommand({ Bucket: b.evidence, Key: key, VersionId: versionId }));
    expect(sha256(await bodyToBuffer(got.Body))).toBe(sha256(body));
  });
});

describe(`[${cfg.provider}] T-STORE-05 default GOVERNANCE retention`, () => {
  test('new versions get GOVERNANCE retention of ~1 day from the bucket default', async () => {
    const { key, versionId } = await putEvidence(rand(1024));
    const r = await c.app.send(new GetObjectRetentionCommand({ Bucket: b.evidence, Key: key, VersionId: versionId }));
    expect(r.Retention?.Mode).toBe('GOVERNANCE');
    const hours = (new Date(r.Retention.RetainUntilDate) - Date.now()) / 3.6e6;
    record('T-STORE-05', { mode: r.Retention.Mode, hoursRemaining: Number(hours.toFixed(2)) });
    expect(hours).toBeGreaterThan(23);
    expect(hours).toBeLessThan(25.1);
  });

  test('app can read the bucket Object Lock configuration', async () => {
    const r = await c.app.send(new GetObjectLockConfigurationCommand({ Bucket: b.evidence }));
    expect(r.ObjectLockConfiguration?.ObjectLockEnabled).toBe('Enabled');
    expect(r.ObjectLockConfiguration?.Rule?.DefaultRetention?.Mode).toBe('GOVERNANCE');
  });
});

describe(`[${cfg.provider}] T-STORE-06 governance bypass matrix`, () => {
  let key; let versionId;
  beforeAll(async () => { ({ key, versionId } = await putEvidence(rand(4096))); });
  const del = (who, bypass) => attempt(() => c[who].send(new DeleteObjectCommand({
    Bucket: b.evidence, Key: key, VersionId: versionId, ...(bypass ? { BypassGovernanceRetention: true } : {}),
  })));
  const stillThere = async () => (await attempt(() => c.backup.send(new HeadObjectCommand({ Bucket: b.evidence, Key: key, VersionId: versionId })))).ok;

  test('ops WITHOUT bypass header cannot delete a locked version', async () => {
    const r = await del('ops', false);
    record('T-STORE-06', { case: 'ops-no-header', ok: r.ok, status: r.status, code: r.code });
    expect(r.ok).toBe(false);
    expect(await stillThere()).toBe(true);
  });

  test('app WITH bypass header cannot delete (no permission)', async () => {
    const r = await del('app', true);
    record('T-STORE-06', { case: 'app-header', ok: r.ok, status: r.status, code: r.code });
    expect(denied(r)).toBe(true);
    expect(await stillThere()).toBe(true);
  });

  test('ops without s3:BypassGovernanceRetention, WITH header, cannot delete', async () => {
    const r = await del('opsnb', true);
    record('T-STORE-06', { case: 'opsnb-header', ok: r.ok, status: r.status, code: r.code });
    expect(r.ok).toBe(false);
    expect(await stillThere()).toBe(true);
  });

  test('backup WITH header cannot delete (no permission)', async () => {
    const r = await del('backup', true);
    record('T-STORE-06', { case: 'backup-header', ok: r.ok, status: r.status, code: r.code });
    expect(denied(r)).toBe(true);
    expect(await stillThere()).toBe(true);
  });

  test('admin cannot shorten GOVERNANCE retention without the bypass header', async () => {
    const { key, versionId } = await putEvidence(rand(1024)); // own object: does not disturb the matrix
    const r = await attempt(() => c.admin.send(new PutObjectRetentionCommand({
      Bucket: b.evidence, Key: key, VersionId: versionId,
      Retention: { Mode: 'GOVERNANCE', RetainUntilDate: new Date(Date.now() + 60 * 1000) },
    })));
    const after = await c.backup.send(new GetObjectRetentionCommand({ Bucket: b.evidence, Key: key, VersionId: versionId }));
    const hours = (new Date(after.Retention.RetainUntilDate) - Date.now()) / 3.6e6;
    record('T-STORE-06', { case: 'admin-shorten-no-header', ok: r.ok, status: r.status, code: r.code, hoursAfter: Number(hours.toFixed(2)) });
    expect(r.ok).toBe(false);
    expect(hours).toBeGreaterThan(23);
  });

  test('admin cannot delete a locked version without the bypass header', async () => {
    const own = await putEvidence(rand(1024)); // own object: does not disturb the matrix
    const r = await attempt(() => c.admin.send(new DeleteObjectCommand({ Bucket: b.evidence, Key: own.key, VersionId: own.versionId })));
    const survives = (await attempt(() => c.backup.send(new HeadObjectCommand({ Bucket: b.evidence, Key: own.key, VersionId: own.versionId })))).ok;
    record('T-STORE-06', { case: 'admin-no-header', ok: r.ok, status: r.status, code: r.code, survives });
    expect(r.ok).toBe(false);
    expect(survives).toBe(true);
  });

  test('ops WITH s3:BypassGovernanceRetention and header CAN delete (controlled correction path)', async () => {
    if (!(await stillThere())) {
      record('T-STORE-06', { case: 'ops-header', skippedBecause: 'version already deleted by an earlier case' });
      throw new Error('version was already deleted by an earlier (failed) case');
    }
    const r = await del('ops', true);
    record('T-STORE-06', { case: 'ops-header', ok: r.ok, status: r.status, code: r.code });
    expect(r.ok).toBe(true);
    expect(await stillThere()).toBe(false);
  });
});

describe(`[${cfg.provider}] T-STORE-07 app identity on evidence is write-once`, () => {
  let key; let versionId;
  beforeAll(async () => { ({ key, versionId } = await putEvidence(rand(2048))); });
  const cases = {
    'DeleteObject (no version)': () => new DeleteObjectCommand({ Bucket: b.evidence, Key: key }),
    'DeleteObject (version)': () => new DeleteObjectCommand({ Bucket: b.evidence, Key: key, VersionId: versionId }),
    ListObjectsV2: () => new ListObjectsV2Command({ Bucket: b.evidence }),
    ListObjectVersions: () => new ListObjectVersionsCommand({ Bucket: b.evidence }),
    PutObjectRetention: () => new PutObjectRetentionCommand({ Bucket: b.evidence, Key: key, VersionId: versionId, Retention: { Mode: 'GOVERNANCE', RetainUntilDate: new Date(Date.now() + 60000) } }),
    PutObjectLockConfiguration: () => new PutObjectLockConfigurationCommand({ Bucket: b.evidence, ObjectLockConfiguration: { ObjectLockEnabled: 'Enabled', Rule: { DefaultRetention: { Mode: 'GOVERNANCE', Days: 1 } } } }),
    PutBucketLifecycleConfiguration: () => new PutBucketLifecycleConfigurationCommand({ Bucket: b.evidence, LifecycleConfiguration: { Rules: [{ ID: 'x', Status: 'Enabled', Filter: { Prefix: '' }, Expiration: { Days: 1 } }] } }),
    PutBucketPolicy: () => new PutBucketPolicyCommand({ Bucket: b.evidence, Policy: JSON.stringify({ Version: '2012-10-17', Statement: [{ Effect: 'Allow', Principal: '*', Action: 's3:GetObject', Resource: `arn:aws:s3:::${b.evidence}/*` }] }) }),
  };
  for (const [name, mk] of Object.entries(cases)) {
    test(`app is denied ${name}`, async () => {
      const r = await attempt(() => c.app.send(mk()));
      record('T-STORE-07', { op: name, ok: r.ok, status: r.status, code: r.code });
      expect(denied(r)).toBe(true);
    });
  }
  test('the version is intact after all denied attempts', async () => {
    const r = await c.app.send(new GetObjectRetentionCommand({ Bucket: b.evidence, Key: key, VersionId: versionId }));
    expect(r.Retention?.Mode).toBe('GOVERNANCE');
  });
});

describe(`[${cfg.provider}] T-STORE-08 least privilege across buckets and identities`, () => {
  const body = () => rand(512);
  const matrix = [
    ['app', 'PutObject other', () => new PutObjectCommand({ Bucket: b.other, Key: 'x', Body: body() })],
    ['app', 'ListObjectsV2 other', () => new ListObjectsV2Command({ Bucket: b.other })],
    ['app', 'ListObjectsV2 staging', () => new ListObjectsV2Command({ Bucket: b.staging })],
    ['app', 'CreateBucket', () => new CreateBucketCommand({ Bucket: `${b.other}-x` })],
    ['ops', 'PutObject evidence', () => new PutObjectCommand({ Bucket: b.evidence, Key: evidenceKey(), Body: body() })],
    ['ops', 'PutObject staging', () => new PutObjectCommand({ Bucket: b.staging, Key: 'x', Body: body() })],
    ['backup', 'PutObject evidence', () => new PutObjectCommand({ Bucket: b.evidence, Key: evidenceKey(), Body: body() })],
    ['backup', 'DeleteObject evidence', () => new DeleteObjectCommand({ Bucket: b.evidence, Key: 'x' })],
    ['backup', 'GetObject staging', () => new GetObjectCommand({ Bucket: b.staging, Key: 'x' })],
    ['opsnb', 'PutObject evidence', () => new PutObjectCommand({ Bucket: b.evidence, Key: evidenceKey(), Body: body() })],
  ];
  for (const [who, name, mk] of matrix) {
    test(`${who} is denied ${name}`, async () => {
      const r = await attempt(() => c[who].send(mk()));
      record('T-STORE-08', { who, op: name, ok: r.ok, status: r.status, code: r.code });
      expect(denied(r)).toBe(true);
    });
  }
  test('backup can list versions and read evidence', async () => {
    const { key, versionId } = await putEvidence(rand(1024));
    const l = await c.backup.send(new ListObjectVersionsCommand({ Bucket: b.evidence, Prefix: key }));
    expect((l.Versions || []).some((v) => v.VersionId === versionId)).toBe(true);
    const g = await attempt(() => c.backup.send(new GetObjectCommand({ Bucket: b.evidence, Key: key, VersionId: versionId })));
    expect(g.ok).toBe(true);
  });
});

describe(`[${cfg.provider}] T-STORE-09 staging expiry configuration`, () => {
  test('lifecycle rule (expire 1 day, abort MPU 1 day) is stored and read back', async () => {
    const r = await c.admin.send(new GetBucketLifecycleConfigurationCommand({ Bucket: b.staging }));
    const rule = (r.Rules || []).find((x) => x.ID === 'expire-staging') || (r.Rules || [])[0];
    record('T-STORE-09', { rules: r.Rules });
    expect(rule?.Status).toBe('Enabled');
    expect(rule?.Expiration?.Days).toBe(1);
    expect(rule?.AbortIncompleteMultipartUpload?.DaysAfterInitiation).toBe(1);
  });
});

describe(`[${cfg.provider}] T-STORE-11 integrity checksums`, () => {
  test('correct x-amz-checksum-sha256 is accepted', async () => {
    const body = rand(8192);
    const r = await attempt(() => c.app.send(new PutObjectCommand({ Bucket: b.staging, Key: `uploads/${H.uuid()}`, Body: body, ChecksumSHA256: crypto.createHash('sha256').update(body).digest('base64') })));
    record('T-STORE-11', { case: 'sha256-correct', ok: r.ok, status: r.status, code: r.code });
    expect(r.ok).toBe(true);
  });
  test('wrong x-amz-checksum-sha256 is rejected and nothing is stored', async () => {
    const key = `uploads/${H.uuid()}`;
    const r = await attempt(() => c.app.send(new PutObjectCommand({ Bucket: b.staging, Key: key, Body: rand(8192), ChecksumSHA256: crypto.createHash('sha256').update('other').digest('base64') })));
    record('T-STORE-11', { case: 'sha256-wrong', ok: r.ok, status: r.status, code: r.code });
    expect(r.ok).toBe(false);
    expect((await attempt(() => c.app.send(new HeadObjectCommand({ Bucket: b.staging, Key: key })))).status).toBe(404);
  });
  test('wrong Content-MD5 is rejected and nothing is stored', async () => {
    const key = `uploads/${H.uuid()}`;
    const r = await attempt(() => c.app.send(new PutObjectCommand({ Bucket: b.staging, Key: key, Body: rand(8192), ContentMD5: crypto.createHash('md5').update('other').digest('base64') })));
    record('T-STORE-11', { case: 'md5-wrong', ok: r.ok, status: r.status, code: r.code });
    expect(r.ok).toBe(false);
    expect((await attempt(() => c.app.send(new HeadObjectCommand({ Bucket: b.staging, Key: key })))).status).toBe(404);
  });
});

describe(`[${cfg.provider}] T-STORE-13 anonymous access`, () => {
  let key;
  beforeAll(async () => { ({ key } = await putEvidence(rand(256))); });
  const cases = [
    ['GET evidence object', () => [`/${b.evidence}/${key}`, 'GET']],
    ['PUT evidence object', () => [`/${b.evidence}/${evidenceKey()}`, 'PUT']],
    ['LIST evidence bucket', () => [`/${b.evidence}?list-type=2`, 'GET']],
    ['DELETE evidence object', () => [`/${b.evidence}/${key}`, 'DELETE']],
    ['LIST all buckets', () => ['/', 'GET']],
  ];
  for (const [name, mk] of cases) {
    test(`unsigned ${name} is denied`, async () => {
      const [p, method] = mk();
      const res = await fetch(cfg.endpoint + p, { method, body: method === 'PUT' ? 'x' : undefined });
      const text = await res.text();
      record('T-STORE-13', { op: name, status: res.status });
      expect(res.status).toBe(403);
      expect(text).not.toMatch(/<Contents>|<Bucket><Name>/);
    });
  }
});
