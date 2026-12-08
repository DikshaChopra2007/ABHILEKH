// B-DEP: database connection as the restricted role, readiness failing closed
// when a dependency is unreachable, and configuration-dependent behaviour
// (CORS allow-list, Swagger off). Unreachable dependencies are simulated by
// pointing the config at a closed loopback port: no container is stopped.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { PrismaService } from '../../src/platform/database/prisma.service';
import { startApp, testConfig } from '../support/test-app';

const CLOSED = 'http://127.0.0.1:1';

test('B-DEP-01 the backend connects to PostgreSQL as abhilekh_app (not the owner, not a superuser)', async () => {
  const s = await startApp(testConfig());
  try {
    const prisma = s.app.get(PrismaService);
    const [row] = await prisma.client.$queryRaw<Array<{ who: string; superuser: boolean; db: string }>>`
      SELECT current_user AS who, (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS superuser, current_database() AS db`;
    assert.equal(row.who, 'abhilekh_app');
    assert.equal(row.superuser, false);
    assert.equal(row.db, 'abhilekh_phase6_migration_test', 'the isolated test database (test stack), never the development database');
    // The baseline audit table is readable by the runtime role, and protected (T-DB suite covers the full matrix).
    const [priv] = await prisma.client.$queryRaw<Array<{ del: boolean }>>`SELECT has_table_privilege('audit_events', 'DELETE') AS del`;
    assert.equal(priv.del, false);
  } finally { await s.close(); }
});

test('B-DEP-02 readiness fails closed (503, minimal body) when the object store is unreachable; liveness stays 200', async () => {
  const s = await startApp(testConfig({ S3_ENDPOINT: CLOSED, HEALTH_CHECK_TIMEOUT_MS: '2000' }));
  try {
    const r = await fetch(s.url('/api/v1/health/ready'));
    assert.equal(r.status, 503);
    assert.deepEqual(await r.json(), { status: 'unavailable' });
    assert.equal((await fetch(s.url('/api/v1/health/live'))).status, 200);
  } finally { await s.close(); }
});

test('B-DEP-03 readiness fails closed when the database is unreachable', async () => {
  const s = await startApp(testConfig({ DATABASE_URL: 'postgresql://abhilekh_app:x@127.0.0.1:1/abhilekh', HEALTH_CHECK_TIMEOUT_MS: '2000' }));
  try {
    assert.equal((await fetch(s.url('/api/v1/health/ready'))).status, 503);
  } finally { await s.close(); }
});

test('B-DEP-04 readiness fails closed when the identity provider or the malware scanner is unreachable', async () => {
  const cases: Array<Record<string, string>> = [{ OIDC_ISSUER: `${CLOSED}/realms/abhilekh` }, { CLAMAV_PORT: '1' }];
  for (const overrides of cases) {
    const s = await startApp(testConfig({ ...overrides, HEALTH_CHECK_TIMEOUT_MS: '2000' }));
    try {
      assert.equal((await fetch(s.url('/api/v1/health/ready'))).status, 503, JSON.stringify(overrides));
    } finally { await s.close(); }
  }
});

test('B-DEP-05 SCAN_MODE=disabled (local development only) skips the scanner check', async () => {
  const s = await startApp(testConfig({ SCAN_MODE: 'disabled', CLAMAV_PORT: '1' }));
  try {
    let status = 0;
    for (let i = 0; i < 30 && status !== 200; i++) {
      status = (await fetch(s.url('/api/v1/health/ready'))).status;
      if (status !== 200) await new Promise((r) => setTimeout(r, 1000));
    }
    assert.equal(status, 200);
  } finally { await s.close(); }
});

test('B-DEP-06 CORS allow-list: the configured origin is allowed, others are not', async () => {
  const s = await startApp(testConfig({ APP_CORS_ORIGINS: 'http://localhost:3001' }));
  try {
    const ok = await fetch(s.url('/api/v1/health/live'), { method: 'OPTIONS', headers: { Origin: 'http://localhost:3001', 'Access-Control-Request-Method': 'GET' } });
    assert.equal(ok.headers.get('access-control-allow-origin'), 'http://localhost:3001');
    const other = await fetch(s.url('/api/v1/health/live'), { headers: { Origin: 'https://evil.example' } });
    assert.equal(other.headers.get('access-control-allow-origin'), null);
  } finally { await s.close(); }
});

test('B-DEP-07 SWAGGER_ENABLED=false: no API documentation is served', async () => {
  const s = await startApp(testConfig({ SWAGGER_ENABLED: 'false' }));
  try {
    assert.equal((await fetch(s.url('/api/docs/openapi.json'))).status, 404);
  } finally { await s.close(); }
});

test('B-DEP-08 the process refuses to start with invalid configuration, naming keys but never values', () => {
  const main = path.resolve(__dirname, '..', '..', 'src', 'main.js');
  const secret = 'NeverPrintThis-987';
  const r = spawnSync(process.execPath, [main], {
    env: { PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT, APP_ENV: 'production', DATABASE_URL: `mysql://u:${secret}@h/db`, S3_SECRET_KEY: secret },
    encoding: 'utf8', timeout: 30000,
  });
  assert.equal(r.status, 1);
  const out = `${r.stdout}${r.stderr}`;
  assert.ok(out.includes('DATABASE_URL'), 'the invalid key is named');
  assert.ok(!out.includes(secret), 'no secret value in the output');
});
