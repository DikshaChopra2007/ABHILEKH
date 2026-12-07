// B-RES: readiness resilience. A local fake OIDC issuer reproduces the measured
// Keycloak behaviour (dev mode can take > 3 s to answer its first requests
// after a restart) deterministically, plus a genuinely broken issuer and one
// that stays slow. The other dependencies are the real development stack.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { HealthService } from '../../src/platform/health/health.service';
import { startApp, testConfig } from '../support/test-app';

type Mode = 'slow-once' | 'always-slow' | 'not-found';

async function fakeIssuer(mode: Mode, delayMs: number): Promise<{ issuer: string; requests: () => number; close: () => Promise<void> }> {
  let count = 0;
  let port = 0;
  const timers = new Set<NodeJS.Timeout>();
  const server = http.createServer((req, res) => {
    count++;
    const reply = () => {
      if (mode === 'not-found') { res.writeHead(404).end(); return; }
      const base = `http://127.0.0.1:${port}/realms/fake`;
      if (req.url?.endsWith('/.well-known/openid-configuration')) {
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ issuer: base, jwks_uri: `${base}/certs` }));
      } else {
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ keys: [{ kty: 'RSA', kid: 'k1', use: 'sig' }] }));
      }
    };
    const slow = mode === 'always-slow' || (mode === 'slow-once' && count === 1);
    if (slow) {
      const t = setTimeout(() => { timers.delete(t); if (!res.writableEnded && !res.destroyed) reply(); }, delayMs);
      timers.add(t);
    } else reply();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.address() as AddressInfo).port;
  return {
    issuer: `http://127.0.0.1:${port}/realms/fake`,
    requests: () => count,
    close: () => new Promise<void>((r) => { for (const t of timers) clearTimeout(t); timers.clear(); server.closeAllConnections(); server.close(() => r()); }),
  };
}

const oidc = (report: Awaited<ReturnType<HealthService['readiness']>>) => report.dependencies.find((d) => d.name === 'oidcJwks')!;

test('B-RES-01 a slow FIRST identity-provider response (> timeout) is absorbed by one bounded retry: ready', async () => {
  const fake = await fakeIssuer('slow-once', 1500);
  const s = await startApp(testConfig({ OIDC_ISSUER: fake.issuer, HEALTH_CHECK_TIMEOUT_MS: '1000', HEALTH_STARTUP_GRACE_MS: '0' }));
  try {
    const report = await s.app.get(HealthService).readiness();
    assert.equal(oidc(report).ok, true);
    assert.equal(oidc(report).attempts, 2, 'first attempt timed out, the retry succeeded');
    assert.equal(report.ok, true);
  } finally { await s.close(); await fake.close(); }
});

test('B-RES-02 a dependency that STAYS slow is not hidden: 503 after the bounded attempts', async () => {
  const fake = await fakeIssuer('always-slow', 5000);
  const s = await startApp(testConfig({ OIDC_ISSUER: fake.issuer, HEALTH_CHECK_TIMEOUT_MS: '800', HEALTH_STARTUP_GRACE_MS: '0' }));
  try {
    const t0 = Date.now();
    const r = await fetch(s.url('/api/v1/health/ready'));
    const elapsed = Date.now() - t0;
    assert.equal(r.status, 503);
    const report = await s.app.get(HealthService).readiness();
    assert.equal(oidc(report).attempts, 2);
    assert.match(oidc(report).error ?? '', /^(CheckTimeout|TimeoutError)$/);
    assert.ok(elapsed < 4000, `bounded: answered in ${elapsed} ms`);
  } finally { await s.close(); await fake.close(); }
});

test('B-RES-03 a GENUINE failure (wrong realm → HTTP 404) fails immediately, with no retry', async () => {
  const fake = await fakeIssuer('not-found', 0);
  const s = await startApp(testConfig({ OIDC_ISSUER: fake.issuer, HEALTH_STARTUP_GRACE_MS: '0' }));
  try {
    const report = await s.app.get(HealthService).readiness();
    assert.equal(report.ok, false);
    assert.equal(oidc(report).attempts, 1);
    assert.equal(oidc(report).error, 'CheckError:HTTP_404');
  } finally { await s.close(); await fake.close(); }
});

test('B-RES-04 HEALTH_CHECK_RETRIES=0 disables retries (the slow first response then fails)', async () => {
  const fake = await fakeIssuer('slow-once', 1500);
  const s = await startApp(testConfig({ OIDC_ISSUER: fake.issuer, HEALTH_CHECK_TIMEOUT_MS: '1000', HEALTH_CHECK_RETRIES: '0', HEALTH_STARTUP_GRACE_MS: '0' }));
  try {
    const report = await s.app.get(HealthService).readiness();
    assert.equal(oidc(report).ok, false);
    assert.equal(oidc(report).attempts, 1);
  } finally { await s.close(); await fake.close(); }
});

test('B-RES-05 startup grace never fakes readiness: during grace an unreachable dependency still gives 503', async () => {
  const s = await startApp(testConfig({ OIDC_ISSUER: 'http://127.0.0.1:1/realms/abhilekh', HEALTH_STARTUP_GRACE_MS: '600000', HEALTH_CHECK_TIMEOUT_MS: '1000' }));
  try {
    const r = await fetch(s.url('/api/v1/health/ready'));
    assert.equal(r.status, 503);
    assert.deepEqual(await r.json(), { status: 'unavailable' });
  } finally { await s.close(); }
});

test('B-RES-06 repeated readiness requests against the test stack: all 200, no retries needed when warm', async () => {
  const s = await startApp(testConfig({ HEALTH_STARTUP_GRACE_MS: '0' }));
  try {
    const health = s.app.get(HealthService);
    let first = await health.readiness();
    for (let i = 0; i < 20 && !first.ok; i++) { await new Promise((r) => setTimeout(r, 1000)); first = await health.readiness(); }
    assert.equal(first.ok, true, JSON.stringify(first.dependencies));
    const statuses: number[] = [];
    for (let i = 0; i < 20; i++) statuses.push((await fetch(s.url('/api/v1/health/ready'))).status);
    assert.deepEqual([...new Set(statuses)], [200]);
    const warm = await health.readiness();
    assert.ok(warm.dependencies.every((d) => d.ok && d.attempts === 1), JSON.stringify(warm.dependencies));
  } finally { await s.close(); }
});
