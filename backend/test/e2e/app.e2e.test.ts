// B-E2E: the real application over HTTP, against the development stack
// (docker compose --profile storage --profile scan up -d). Synthetic requests only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ProbeModule, SECRET_IN_ERROR } from '../support/probe.module';
import { ensureTestEnvironment, startApp, testConfig, waitReady, type RunningApp } from '../support/test-app';

let s: RunningApp;
test.before(async () => {
  await ensureTestEnvironment(); // marker check + stubs before anything connects (test-environment.ts)
  s = await startApp(testConfig(), [ProbeModule]);
});
test.after(async () => { await s?.close(); });

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

async function problem(res: Response) {
  assert.match(res.headers.get('content-type') ?? '', /^application\/problem\+json/);
  const body = await res.json() as Record<string, unknown>;
  assert.equal(body.requestId, res.headers.get('x-request-id'), 'requestId in body matches the response header');
  return body;
}

test('B-E2E-01 GET /api/v1/health/live → 200 {status:"ok"} with hardening headers and a generated request ID', async () => {
  const r = await fetch(s.url('/api/v1/health/live'));
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { status: 'ok' });
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(r.headers.get('x-frame-options'), 'DENY');
  assert.match(r.headers.get('content-security-policy') ?? '', /default-src 'none'/);
  assert.equal(r.headers.get('x-powered-by'), null);
  assert.match(r.headers.get('x-request-id') ?? '', UUID);
});

test('B-E2E-02 X-Request-Id: a valid UUID is echoed; anything else is replaced', async () => {
  const id = '3f2b8c1e-6a4d-4f6b-9c2a-1b2c3d4e5f60';
  assert.equal((await fetch(s.url('/api/v1/health/live'), { headers: { 'X-Request-Id': id } })).headers.get('x-request-id'), id);
  const replaced = (await fetch(s.url('/api/v1/health/live'), { headers: { 'X-Request-Id': '<script>' } })).headers.get('x-request-id');
  assert.match(replaced ?? '', UUID);
});

test('B-E2E-03 GET /api/v1/health/ready → 200 on the test stack (test PostgreSQL, test Keycloak JWKS, S3 and clamd stubs)', async () => {
  const r = await waitReady(s.url('/api/v1/health/ready'));
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { status: 'ok' }, 'minimal output: no per-dependency detail');
});

test('B-E2E-04 unknown route → 404 Problem Details; unversioned path is not served', async () => {
  const body = await problem(await fetch(s.url('/api/v1/does-not-exist')));
  assert.equal(body.status, 404);
  assert.equal(body.code, 'NOT_FOUND');
  assert.equal(body.type, 'urn:abhilekh:problem:not-found');
  assert.equal((await fetch(s.url('/health/live'))).status, 404);
});

test('B-E2E-05 malformed JSON → 400 MALFORMED_REQUEST; oversized JSON → 413; parser messages are not echoed', async () => {
  const bad = await fetch(s.url('/api/v1/__probe/echo'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"title": oops' });
  const b = await problem(bad);
  assert.equal(b.code, 'MALFORMED_REQUEST');
  assert.ok(!JSON.stringify(b).includes('oops'));
  const big = await fetch(s.url('/api/v1/__probe/echo'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: 'x'.repeat(200 * 1024) }) });
  assert.equal((await problem(big)).code, 'PAYLOAD_TOO_LARGE');
});

test('B-E2E-06 validation: unknown fields, wrong types and limits → 400 VALIDATION_FAILED with field errors and no echoed values', async () => {
  const r = await fetch(s.url('/api/v1/__probe/echo'), {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'a-very-long-title-that-exceeds', limit: '5', caseId: 'not-a-uuid', nested: { label: 7 }, isAdmin: true }),
  });
  const b = await problem(r);
  assert.equal(b.status, 400);
  assert.equal(b.code, 'VALIDATION_FAILED');
  const errors = b.errors as Array<{ field: string; code: string }>;
  const has = (field: string, code: string) => errors.some((e) => e.field === field && e.code === code);
  assert.ok(has('title', 'MAX_LENGTH'));
  assert.ok(has('limit', 'IS_INT'), 'no implicit "5" → 5 conversion');
  assert.ok(has('caseId', 'IS_UUID'));
  assert.ok(has('nested.label', 'IS_STRING'));
  assert.ok(has('isAdmin', 'UNKNOWN_FIELD'));
  assert.ok(!JSON.stringify(b).includes('a-very-long-title-that-exceeds'));
});

test('B-E2E-07 a valid body is transformed into the DTO class', async () => {
  const r = await fetch(s.url('/api/v1/__probe/echo'), {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'ok', limit: 5, nested: { label: 'x' } }),
  });
  assert.equal(r.status, 201);
  const b = await r.json() as { received: unknown; isInstance: boolean };
  assert.equal(b.isInstance, true);
  assert.deepEqual(b.received, { title: 'ok', limit: 5, nested: { label: 'x' } });
});

test('B-E2E-08 unexpected error → 500 INTERNAL_ERROR with only the request ID; the internal message never leaks', async () => {
  const r = await fetch(s.url('/api/v1/__probe/crash'));
  const b = await problem(r);
  assert.equal(b.status, 500);
  assert.equal(b.code, 'INTERNAL_ERROR');
  assert.deepEqual(Object.keys(b).sort(), ['code', 'detail', 'requestId', 'status', 'title', 'type']);
  const text = JSON.stringify(b);
  assert.ok(!text.includes('do-not-leak') && !text.includes('db.internal') && !text.includes(SECRET_IN_ERROR));
});

test('B-E2E-09 domain errors keep their code, status and safe detail', async () => {
  const b = await problem(await fetch(s.url('/api/v1/__probe/conflict')));
  assert.equal(b.status, 409);
  assert.equal(b.code, 'CASE_READ_ONLY');
  assert.equal(b.detail, 'The case is read-only.');
});

test('B-E2E-10 OpenAPI document is served in development and lists the health endpoints', async () => {
  const r = await fetch(s.url('/api/docs/openapi.json'));
  assert.equal(r.status, 200);
  const doc = await r.json() as { paths: Record<string, unknown> };
  assert.ok(doc.paths['/api/v1/health/live']);
  assert.ok(doc.paths['/api/v1/health/ready']);
});

test('B-E2E-11 no CORS by default: a cross-origin request gets no Access-Control-Allow-Origin', async () => {
  const r = await fetch(s.url('/api/v1/health/live'), { headers: { Origin: 'https://evil.example' } });
  assert.equal(r.headers.get('access-control-allow-origin'), null);
});
