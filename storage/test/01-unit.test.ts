// Unit tests: configuration, key validation, error mapping. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { describeConfig, storageConfigFromEnv } from '../src/config.ts';
import { evidenceKey } from '../src/evidence-store.ts';
import { StorageError, toStorageError } from '../src/errors.ts';

const U = '0f8fad5b-d9cb-469f-a165-70867728950e';
const base = { S3_ACCESS_KEY: 'AKEXAMPLE0000000000', S3_SECRET_KEY: 'example-secret' };

test('U-01 config: provider-neutral S3_* settings with documented defaults', () => {
  const c = storageConfigFromEnv({ ...base });
  assert.equal(c.endpoint, 'http://127.0.0.1:9000');
  assert.equal(c.region, 'us-east-1');
  assert.equal(c.forcePathStyle, true);
  assert.deepEqual(c.buckets, { staging: 'abhilekh-staging', evidence: 'abhilekh-evidence' });
  assert.equal(c.maxAttempts, 3);
  const d = storageConfigFromEnv({ ...base, S3_ENDPOINT: 'https://s3.example.internal', S3_FORCE_PATH_STYLE: 'false', S3_EVIDENCE_BUCKET: 'ev', S3_STAGING_BUCKET: 'st' });
  assert.equal(d.endpoint, 'https://s3.example.internal');
  assert.equal(d.forcePathStyle, false);
  assert.deepEqual(d.buckets, { staging: 'st', evidence: 'ev' });
});

test('U-02 config: fails closed on missing credentials, http in production, identical buckets, bad numbers', () => {
  assert.throws(() => storageConfigFromEnv({}), /S3_ACCESS_KEY/);
  assert.throws(() => storageConfigFromEnv({ ...base, NODE_ENV: 'production' }), /https/);
  assert.throws(() => storageConfigFromEnv({ ...base, S3_STAGING_BUCKET: 'x', S3_EVIDENCE_BUCKET: 'x' }), /differ/);
  assert.throws(() => storageConfigFromEnv({ ...base, S3_MAX_ATTEMPTS: '0' }), /S3_MAX_ATTEMPTS/);
  assert.throws(() => storageConfigFromEnv({ ...base, S3_ENDPOINT: 'not a url' }), /valid URL/);
});

test('U-03 config: development falls back to the provisioned app identity; secrets are redacted', () => {
  const c = storageConfigFromEnv({ OBJECTSTORE_APP_ACCESS_KEY: 'APPKEY00000000000000', OBJECTSTORE_APP_SECRET_KEY: 'very-secret-value' });
  assert.equal(c.credentials.accessKeyId, 'APPKEY00000000000000');
  const shown = JSON.stringify(describeConfig(c));
  assert.ok(!shown.includes('very-secret-value'));
  assert.ok(!shown.includes('APPKEY00000000000000'));
});

test('U-04 evidence keys: server-generated UUIDs only, no traversal or user text', () => {
  assert.equal(evidenceKey({ caseId: U, documentId: U, versionId: U }), `v1/cases/${U}/documents/${U}/versions/${U}`);
  for (const bad of ['../../etc', `${U}/..`, U.toUpperCase(), '', 'report.pdf']) {
    assert.throws(() => evidenceKey({ caseId: bad, documentId: U, versionId: U }), (e: unknown) => e instanceof StorageError && e.code === 'INVALID');
  }
});

test('U-05 error mapping: provider errors become provider-neutral codes', () => {
  const m = (name: string, status?: number) => toStorageError('op', Object.assign(new Error(name), { name, $metadata: { httpStatusCode: status } })).code;
  assert.equal(m('NoSuchKey', 404), 'NOT_FOUND');
  assert.equal(m('PreconditionFailed', 412), 'CONFLICT');
  assert.equal(m('AccessDenied', 403), 'DENIED');
  assert.equal(m('InternalError', 500), 'UNAVAILABLE');
  assert.equal(m('ServiceUnavailable', 503), 'UNAVAILABLE');
  assert.equal(toStorageError('op', Object.assign(new Error('x'), { code: 'ECONNREFUSED' })).code, 'UNAVAILABLE');
  assert.equal(m('Weird', 400), 'STORAGE_ERROR');
});
