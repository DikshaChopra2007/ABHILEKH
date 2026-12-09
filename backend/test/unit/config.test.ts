// B-CFG: configuration validation (no network).
import test from 'node:test';
import assert from 'node:assert/strict';
import { ConfigValidationError, loadConfig } from '../../src/platform/config/app-config';

const S3 = { S3_ACCESS_KEY: 'APPKEY00000000000000', S3_SECRET_KEY: 'unit-test-secret-value' };
const DEV = { ...S3, DATABASE_URL: 'postgresql://abhilekh_app:pw@127.0.0.1:5432/abhilekh' };
const PROD = {
  ...S3, APP_ENV: 'production', DATABASE_URL: 'postgresql://abhilekh_app:pw@db:5432/abhilekh',
  OIDC_ISSUER: 'https://id.example.internal/realms/abhilekh', S3_ENDPOINT: 'https://s3.example.internal',
  KC_BACKEND_ADMIN_CLIENT_SECRET: 'unit-test-admin-client-secret',
  CURSOR_SIGNING_KEY: 'unit-test-cursor-signing-key-0123456789abcdef',
};

function problems(env: Record<string, string>): string[] {
  try { loadConfig(env); } catch (e) {
    assert.ok(e instanceof ConfigValidationError);
    return e.problems;
  }
  assert.fail('expected ConfigValidationError');
}

test('B-CFG-01 development defaults: port 3000 on loopback, local Keycloak realm, scanning required, Swagger on', () => {
  const c = loadConfig(DEV);
  assert.equal(c.env, 'development');
  assert.deepEqual(c.http, { host: '127.0.0.1', port: 3000, corsOrigins: [], trustProxyHops: 0 });
  assert.equal(c.oidc.issuer, 'http://localhost:8080/realms/abhilekh');
  assert.equal(c.scan.mode, 'required');
  assert.equal(c.swagger.enabled, true);
  assert.equal(c.storage.buckets.evidence, 'abhilekh-evidence');
});

test('B-CFG-02 production fails closed: DB URL, https issuer, https S3, scanning required; Swagger off by default', () => {
  assert.equal(loadConfig(PROD).swagger.enabled, false);
  const keys = (env: Record<string, string>) => problems(env).map((p) => p.split(':')[0]);
  const { DATABASE_URL: _d, ...noDb } = PROD;
  assert.ok(keys(noDb).includes('DATABASE_URL'));
  assert.ok(keys({ ...PROD, OIDC_ISSUER: 'http://id.example.internal/realms/abhilekh' }).includes('OIDC_ISSUER'));
  assert.ok(keys({ ...PROD, SCAN_MODE: 'disabled' }).includes('SCAN_MODE'));
  assert.ok(keys({ ...PROD, S3_ENDPOINT: 'http://s3.example.internal' }).includes('S3'));
  const { CURSOR_SIGNING_KEY: _k, ...noCursorKey } = PROD; // Phase 7 M3: history cursors are HMAC-signed
  assert.ok(keys(noCursorKey).includes('CURSOR_SIGNING_KEY'));
  assert.ok(keys({ ...PROD, CURSOR_SIGNING_KEY: 'too-short' }).includes('CURSOR_SIGNING_KEY'));
});

test('B-CFG-03 invalid values are reported by key name only; values (secrets) are never printed', () => {
  const secret = 'TopSecretValue-123';
  const p = problems({ ...DEV, DATABASE_URL: `mysql://abhilekh_app:${secret}@h/db`, APP_PORT: 'eighty', LOG_LEVEL: 'loud' });
  const text = p.join('\n');
  for (const key of ['DATABASE_URL', 'APP_PORT', 'LOG_LEVEL']) assert.ok(text.includes(key), key);
  assert.ok(!text.includes(secret));
  assert.ok(!text.includes('eighty'));
});

test('B-CFG-04 CORS needs explicit origins: "*" and non-URLs are refused', () => {
  assert.deepEqual(loadConfig({ ...DEV, APP_CORS_ORIGINS: 'http://localhost:3001, https://app.example' }).http.corsOrigins, ['http://localhost:3001', 'https://app.example']);
  assert.ok(problems({ ...DEV, APP_CORS_ORIGINS: '*' }).some((x) => x.startsWith('APP_CORS_ORIGINS')));
  assert.ok(problems({ ...DEV, APP_CORS_ORIGINS: 'not a url' }).some((x) => x.startsWith('APP_CORS_ORIGINS')));
});

test('B-CFG-05 S3 settings are delegated to the storage package (provider-neutral S3_* contract)', () => {
  const c = loadConfig({ ...DEV, S3_ENDPOINT: 'http://127.0.0.1:9100', S3_EVIDENCE_BUCKET: 'ev', S3_STAGING_BUCKET: 'st' });
  assert.equal(c.storage.endpoint, 'http://127.0.0.1:9100');
  assert.deepEqual(c.storage.buckets, { staging: 'st', evidence: 'ev' });
  assert.ok(problems({ ...DEV, S3_EVIDENCE_BUCKET: 'x', S3_STAGING_BUCKET: 'x' }).some((x) => x.startsWith('S3')));
});
