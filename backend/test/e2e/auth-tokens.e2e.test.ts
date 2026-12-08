// B-AUTH: access-token validation and identity mapping over real HTTP, with a
// TEST-ONLY issuer whose keys the test controls (test/support/fake-issuer.ts),
// so every kind of bad token can be produced. PostgreSQL is the real dev
// database (synthetic users, unique names). The real-Keycloak flow is B-KC.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import net from 'node:net';
import path from 'node:path';
import { RequestMethod } from '@nestjs/common';
import { DiscoveryModule, DiscoveryService, MetadataScanner } from '@nestjs/core';
import { SignJWT } from 'jose';
import { IS_PUBLIC } from '../../src/platform/common/http/public.decorator';
import { REQUIRED_PERMISSION, type PermissionRequirement } from '../../src/security/authorization/require-permission.decorator';
import { isPermission, PERMISSIONS } from '../../src/security/authorization/permissions';
import { PrismaService } from '../../src/platform/database/prisma.service';
import { UserProvisioningService } from '../../src/modules/users/user-provisioning.service';
import { startFakeIssuer, unsignedToken, type FakeIssuer } from '../support/fake-issuer';
import { cleanupSyntheticUsers } from '../support/fixtures';
import { ensureTestEnvironment, startApp, testConfig, type RunningApp } from '../support/test-app';

let fake: FakeIssuer;
let s: RunningApp;
let prisma: PrismaService['client'];

const cfg = (issuer: string, extra: Record<string, string> = {}) => testConfig({ OIDC_ISSUER: issuer, HEALTH_STARTUP_GRACE_MS: '0', ...extra });

test.before(async () => {
  await ensureTestEnvironment(); // marker check + stubs before anything connects (test-environment.ts)
  fake = await startFakeIssuer();
  s = await startApp(cfg(fake.issuer));
  prisma = s.app.get(PrismaService).client;
});
test.after(async () => {
  if (prisma) await cleanupSyntheticUsers(prisma); // BL-P5-14
  await s.close(); await fake.close();
});

const tag = () => randomUUID().slice(0, 8);
async function provisioned(status: 'ACTIVE' | 'DEACTIVATED' = 'ACTIVE') {
  const sub = randomUUID();
  const t = tag();
  const u = await prisma.user.create({ data: { username: `t-auth-${t}`, email: `t-auth-${t}@example.test`, fullName: 'Synthetic Tester', keycloakSubject: sub, status } });
  return { sub, id: u.id, username: u.username };
}
async function get(token: string | undefined, p = '/api/v1/me', app = s, method = 'GET') {
  const r = await fetch(app.url(p), { method, headers: token ? { authorization: `Bearer ${token}` } : {} });
  const text = await r.text();
  return { status: r.status, headers: r.headers, body: text ? JSON.parse(text) : undefined, requestId: r.headers.get('x-request-id')! };
}
const auditFor = (requestId: string) => prisma.auditEvent.findMany({ where: { requestId }, orderBy: { id: 'asc' } });
const now = () => Math.floor(Date.now() / 1000);

test('B-AUTH-01 no token → 401 AUTH_TOKEN_MISSING (problem+json, WWW-Authenticate), audited once as ANONYMOUS', async () => {
  const r = await get(undefined);
  assert.equal(r.status, 401);
  assert.equal(r.headers.get('content-type'), 'application/problem+json; charset=utf-8');
  assert.equal(r.body.code, 'AUTH_TOKEN_MISSING');
  assert.equal(r.headers.get('www-authenticate'), 'Bearer realm="abhilekh"');
  const [row] = await auditFor(r.requestId);
  assert.deepEqual({ a: row.action, o: row.outcome, rc: row.reasonCode, t: row.actorType, route: row.route, m: row.httpMethod },
    { a: 'auth.token_rejected', o: 'DENIED', rc: 'AUTH_TOKEN_MISSING', t: 'ANONYMOUS', route: '/api/v1/me', m: 'GET' });
});

test('B-AUTH-02 a valid token of an ACTIVE user → 200 /me; roles in the token are ignored', async () => {
  const u = await provisioned();
  const r = await get(await fake.token({ sub: u.sub, realm_access: { roles: ['SUPER_ADMIN', 'AUDITOR'] }, resource_access: { 'abhilekh-api': { roles: ['SUPER_ADMIN'] } }, groups: ['admins'] }));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.id, u.id);
  assert.equal(r.body.username, u.username);
  // No grant in the database → no role; the token's realm/client roles and groups play no part (AD-03, T-AUTHZ-15).
  assert.deepEqual([r.body.roles, r.body.memberships, r.body.primaryDepartment], [[], [], null]);
  assert.deepEqual(r.body.capabilities, ['document:delete-attempt', 'reference:read', 'self:logout', 'self:read', 'self:update-preferences'], 'self-service only');
});

test('B-AUTH-03 invalid, expired and incorrectly signed tokens → 401 with the right code (one case each)', async () => {
  const u = await provisioned();
  const ok = { sub: u.sub };
  const hsSecret = new TextEncoder().encode(JSON.stringify(fake.publicJwk));
  const valid = await fake.token(ok);
  const [h, p, sig] = valid.split('.');
  const tampered = `${h}.${Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(p, 'base64url').toString()), sub: randomUUID() })).toString('base64url')}.${sig}`;

  const cases: Array<[string, Promise<string> | string, string]> = [
    ['expired', fake.token({ ...ok, iat: now() - 600, exp: now() - 120 }), 'AUTH_TOKEN_EXPIRED'],
    ['signed by an unknown key, same kid', fake.token(ok, { key: fake.foreignKey }), 'AUTH_TOKEN_INVALID'],
    ['signed by an unknown key, unknown kid', fake.token(ok, { key: fake.foreignKey, kid: 'not-in-jwks' }), 'AUTH_TOKEN_INVALID'],
    ['payload tampered after signing', tampered, 'AUTH_TOKEN_INVALID'],
    ['alg none, empty signature', unsignedToken({ iss: fake.issuer, aud: 'abhilekh-api', azp: 'abhilekh-web', typ: 'Bearer', sub: u.sub, iat: now(), exp: now() + 300 }), 'AUTH_TOKEN_INVALID'],
    ['alg none, junk signature', `${unsignedToken({ sub: u.sub })}eA`, 'AUTH_TOKEN_INVALID'],
    ['HS256 key confusion (public key as HMAC secret)', new SignJWT({ iss: fake.issuer, aud: 'abhilekh-api', azp: 'abhilekh-web', typ: 'Bearer', sub: u.sub, iat: now(), exp: now() + 300 }).setProtectedHeader({ alg: 'HS256', kid: 'k1' }).sign(hsSecret), 'AUTH_TOKEN_INVALID'],
    ['wrong issuer', fake.token({ ...ok, iss: 'http://127.0.0.1:1/realms/other' }), 'AUTH_TOKEN_INVALID'],
    ['wrong audience', fake.token({ ...ok, aud: 'account' }), 'AUTH_TOKEN_INVALID'],
    ['no audience', fake.token({ ...ok, aud: undefined }), 'AUTH_TOKEN_INVALID'],
    ['wrong authorized party', fake.token({ ...ok, azp: 'some-other-client' }), 'AUTH_TOKEN_INVALID'],
    ['ID token (typ ID)', fake.token({ ...ok, typ: 'ID' }), 'AUTH_TOKEN_INVALID'],
    ['refresh token (typ Refresh)', fake.token({ ...ok, typ: 'Refresh' }), 'AUTH_TOKEN_INVALID'],
    ['no typ claim', fake.token({ ...ok, typ: undefined }), 'AUTH_TOKEN_INVALID'],
    ['not yet valid (nbf +5 min)', fake.token({ ...ok, nbf: now() + 300 }), 'AUTH_TOKEN_INVALID'],
    ['issued in the future (iat +5 min)', fake.token({ ...ok, iat: now() + 300, exp: now() + 600 }), 'AUTH_TOKEN_INVALID'],
    ['no subject', fake.token({ sub: undefined }), 'AUTH_TOKEN_INVALID'],
    ['subject longer than 255', fake.token({ sub: 'x'.repeat(256) }), 'AUTH_TOKEN_INVALID'],
    ['no expiry', fake.token({ ...ok, exp: undefined }), 'AUTH_TOKEN_INVALID'],
    // D-12a (Phase 6): a token must carry a session id.
    ['no sid (D-12a)', fake.token({ ...ok, sid: undefined }), 'AUTH_TOKEN_INVALID'],
    ['empty sid (D-12a)', fake.token({ ...ok, sid: '' }), 'AUTH_TOKEN_INVALID'],
    ['sid longer than 255 (D-12a)', fake.token({ ...ok, sid: 's'.repeat(256) }), 'AUTH_TOKEN_INVALID'],
    ['non-string sid (D-12a)', fake.token({ ...ok, sid: 42 }), 'AUTH_TOKEN_INVALID'],
    ['garbage', 'aaaa.bbbb.cccc', 'AUTH_TOKEN_INVALID'],
  ];
  for (const [name, tok, code] of cases) {
    const r = await get(await tok);
    assert.equal(r.status, 401, `${name}: status ${r.status} ${JSON.stringify(r.body)}`);
    assert.equal(r.body.code, code, name);
    assert.match(r.headers.get('www-authenticate') ?? '', /Bearer realm="abhilekh"/, name);
  }
  // Control: the same user with a correct token, and one that expired within the 30 s clock tolerance, are accepted.
  assert.equal((await get(valid)).status, 200);
  assert.equal((await get(await fake.token({ ...ok, iat: now() - 300, exp: now() - 10 }))).status, 200, 'clock tolerance 30 s');
});

test('B-AUTH-04 rejection audit is rate-limited per source IP and reason (1 row per minute)', async () => {
  const app = await startApp(cfg(fake.issuer));
  try {
    const bad = await fake.token({ sub: randomUUID() }, { key: fake.foreignKey });
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) ids.push((await get(bad, '/api/v1/me', app)).requestId);
    const rows = await prisma.auditEvent.findMany({ where: { requestId: { in: ids } } });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].requestId, ids[0]);
    assert.deepEqual(rows[0].metadata, { check: 'signature', suppressedSincePrevious: 0 });
  } finally { await app.close(); }
});

test('B-AUTH-05 a valid token whose subject is not provisioned → 403 USER_NOT_PROVISIONED, audited with the subject', async () => {
  const sub = randomUUID();
  const r = await get(await fake.token({ sub, preferred_username: 'nobody' }));
  assert.equal(r.status, 403);
  assert.equal(r.body.code, 'USER_NOT_PROVISIONED');
  const [row] = await auditFor(r.requestId);
  assert.deepEqual({ a: row.action, o: row.outcome, rc: row.reasonCode, sub: row.actorSubject, uid: row.actorUserId },
    { a: 'auth.access_denied', o: 'DENIED', rc: 'USER_NOT_PROVISIONED', sub, uid: null });
});

test('B-AUTH-06 mapping is by subject only: same username or email in the token does not match a user', async () => {
  const u = await provisioned();
  const r = await get(await fake.token({ sub: randomUUID(), preferred_username: u.username, email: `${u.username}@example.test` }));
  assert.equal(r.body.code, 'USER_NOT_PROVISIONED');
});

test('B-AUTH-07 a DEACTIVATED user → 403 USER_NOT_ACTIVE', async () => {
  const u = await provisioned('DEACTIVATED');
  const r = await get(await fake.token({ sub: u.sub }));
  assert.equal(r.status, 403);
  assert.equal(r.body.code, 'USER_NOT_ACTIVE');
});

test('B-AUTH-08 first sight of a session id = one auth.login, even with concurrent first requests', async () => {
  const u = await provisioned();
  const sid = randomUUID();
  const token = await fake.token({ sub: u.sub, sid });
  const first = await Promise.all([get(token), get(token), get(token)]);
  assert.deepEqual(first.map((r) => r.status), [200, 200, 200]);
  await get(token);
  const session = await prisma.authSession.findUnique({ where: { sessionId: sid } });
  assert.equal(session?.userId, u.id);
  assert.equal(session?.endedAt, null);
  const logins = await prisma.auditEvent.findMany({ where: { action: 'auth.login', sessionId: sid } });
  assert.equal(logins.length, 1);
  assert.deepEqual({ t: logins[0].actorType, uid: logins[0].actorUserId, sub: logins[0].actorSubject, rid: logins[0].resourceId }, { t: 'USER', uid: u.id, sub: u.sub, rid: u.id });
  const me = await prisma.user.findUniqueOrThrow({ where: { id: u.id } });
  assert.ok(me.lastSeenAt, 'last_seen_at recorded');
});

test('B-AUTH-08b BL-P5-05 a token reusing the session id of another user → 403 SESSION_ENDED, audited; no login row for the intruder', async () => {
  const a = await provisioned();
  const b = await provisioned();
  const sid = randomUUID();
  assert.equal((await get(await fake.token({ sub: a.sub, sid }))).status, 200);
  const r = await get(await fake.token({ sub: b.sub, sid }));
  assert.equal(r.status, 403);
  assert.equal(r.body.code, 'SESSION_ENDED');
  const [row] = await auditFor(r.requestId);
  assert.deepEqual({ a: row.action, o: row.outcome, rc: row.reasonCode, uid: row.actorUserId }, { a: 'auth.access_denied', o: 'DENIED', rc: 'SESSION_ENDED', uid: b.id });
  assert.equal((await prisma.authSession.findUniqueOrThrow({ where: { sessionId: sid } })).userId, a.id, 'the session stays with its owner');
  assert.equal((await prisma.auditEvent.count({ where: { action: 'auth.login', sessionId: sid } })), 1);
  // Concurrent first sight of one new sid by two users: at most one owner; the other is refused.
  const sid2 = randomUUID();
  const both = await Promise.all([get(await fake.token({ sub: a.sub, sid: sid2 })), get(await fake.token({ sub: b.sub, sid: sid2 }))]);
  assert.deepEqual(both.map((x) => x.status).sort(), [200, 403], JSON.stringify(both.map((x) => x.body)));
});

test('B-AUTH-09 logout: 204, session ended and audited; the same token is then refused; logout is idempotent; a new session works', async () => {
  const u = await provisioned();
  const sid = randomUUID();
  const token = await fake.token({ sub: u.sub, sid });
  assert.equal((await get(token)).status, 200);
  const out = await get(token, '/api/v1/auth/logout', s, 'POST');
  assert.equal(out.status, 204);
  // The fake issuer has no admin API, so ending the IdP session fails: the local logout still stands, with a Warning.
  assert.match(out.headers.get('warning') ?? '', /identity provider session not ended/);
  const audit = (await auditFor(out.requestId)).map((r) => `${r.action}:${r.outcome}`);
  assert.deepEqual(audit, ['auth.logout:SUCCESS', 'user.idp_sync_failed:FAILURE']);
  const session = await prisma.authSession.findUniqueOrThrow({ where: { sessionId: sid } });
  assert.equal(session.endReason, 'LOGOUT');

  const after = await get(token);
  assert.equal(after.status, 403);
  assert.equal(after.body.code, 'SESSION_ENDED');
  const again = await get(token, '/api/v1/auth/logout', s, 'POST');
  assert.equal(again.status, 204);
  assert.equal((await auditFor(again.requestId)).length, 0, 'a repeated logout records nothing new');
  assert.equal((await get(await fake.token({ sub: u.sub, sid: randomUUID() }))).status, 200, 'a new login (new session) is accepted');
});

test('B-AUTH-10 deactivation takes effect on the next request; observed sessions are ended', async () => {
  const u = await provisioned();
  const sid = randomUUID();
  const token = await fake.token({ sub: u.sub, sid });
  assert.equal((await get(token)).status, 200);
  const r = await s.app.get(UserProvisioningService).deactivate(u.id, 'synthetic test: left the department', { type: 'SYSTEM', username: 'test' });
  assert.equal(r.user.status, 'DEACTIVATED');
  assert.equal(r.idpSyncPending, true, 'the fake issuer has no admin API: reported, not hidden');
  const denied = await get(token);
  assert.equal(denied.body.code, 'USER_NOT_ACTIVE');
  assert.equal((await prisma.authSession.findUniqueOrThrow({ where: { sessionId: sid } })).endReason, 'USER_DEACTIVATED');
  const trail = await prisma.auditEvent.findMany({ where: { resourceId: u.id, action: { in: ['user.deactivate', 'user.idp_sync_failed'] } }, orderBy: { id: 'asc' } });
  assert.deepEqual(trail.map((t) => `${t.action}:${t.actorType}`), ['user.deactivate:SYSTEM', 'user.idp_sync_failed:SYSTEM']);
});

test('B-AUTH-11 identity provider unreachable → 503 DEPENDENCY_UNAVAILABLE, not 401', async () => {
  const down = await startFakeIssuer();
  down.setJwksDown(true);
  const app = await startApp(cfg(down.issuer));
  const closed = await startApp(cfg('http://127.0.0.1:1/realms/abhilekh', { OIDC_JWKS_TIMEOUT_MS: '1000' }));
  try {
    const r1 = await get(await down.token(), '/api/v1/me', app);
    assert.equal(r1.status, 503, JSON.stringify(r1.body));
    assert.equal(r1.body.code, 'DEPENDENCY_UNAVAILABLE');
    const r2 = await get(await down.token(), '/api/v1/me', closed);
    assert.equal(r2.status, 503);
    // Recovery: once the key set is reachable, the same kind of token is accepted (no stuck failure state).
    down.setJwksDown(false);
    const u = await provisioned();
    assert.equal((await get(await down.token({ sub: u.sub }), '/api/v1/me', app)).status, 200);
  } finally { await app.close(); await closed.close(); await down.close(); }
});

test('B-AUTH-12 / T-AUTHZ-20 route coverage: only /health/live and /health/ready are public; every other route declares exactly one permission and answers 401 without a token', async () => {
  // A separate instance with DiscoveryModule (the application itself does not import it).
  const app = await startApp(cfg(fake.issuer), [DiscoveryModule]);
  try {
  const discovery = app.app.get(DiscoveryService);
  const scanner = app.app.get(MetadataScanner);
  const routes: Array<{ name: string; method: string; path: string; isPublic: boolean; req?: PermissionRequirement }> = [];
  for (const w of discovery.getControllers()) {
    const cls = w.metatype as (new (...a: never[]) => unknown) | undefined;
    if (!cls || !w.instance) continue;
    const base = String(Reflect.getMetadata('path', cls) ?? '');
    for (const name of scanner.getAllMethodNames(Object.getPrototypeOf(w.instance))) {
      const handler = (w.instance as Record<string, unknown>)[name] as object;
      const sub = Reflect.getMetadata('path', handler);
      if (sub === undefined) continue;
      const method = RequestMethod[Reflect.getMetadata('method', handler) as number];
      const full = `/api/v1/${[base, String(sub)].map((x) => x.replace(/^\/|\/$/g, '')).filter(Boolean).join('/')}`;
      routes.push({ name: `${cls.name}.${name}`, method, path: full, isPublic: Boolean(Reflect.getMetadata(IS_PUBLIC, handler) ?? Reflect.getMetadata(IS_PUBLIC, cls)), req: Reflect.getMetadata(REQUIRED_PERMISSION, handler) });
    }
  }
  assert.deepEqual(routes.filter((r) => r.isPublic).map((r) => r.path).sort(), ['/api/v1/health/live', '/api/v1/health/ready']);
  const protectedRoutes = routes.filter((r) => !r.isPublic);
  assert.ok(protectedRoutes.length >= 3, JSON.stringify(routes));
  for (const r of routes) {
    if (r.isPublic) { assert.equal(r.req, undefined, `${r.name}: a public route declares no permission`); continue; }
    assert.ok(r.req && isPermission(r.req.permission), `${r.name} (${r.method} ${r.path}) has no @RequirePermission (P-12)`);
    assert.notEqual(r.req.permission, 'audit:read', `${r.name}: no Phase 6 route declares audit:read (the audit API is Phase 9)`);
    if (PERMISSIONS[r.req.permission] !== 'SELF') assert.ok(r.req.audit, `${r.name}: a non-self permission names its DENIED audit action`);
  }
  for (const r of protectedRoutes) {
    const res = await get(undefined, r.path, app, r.method);
    assert.equal(res.status, 401, `${r.method} ${r.path} (${r.name})`);
  }
  } finally { await app.close(); }
});

test('B-AUTH-13 tokens never reach the logs (debug level, valid and rejected tokens)', async () => {
  const free = await new Promise<number>((r) => { const srv = net.createServer().listen(0, '127.0.0.1', () => { const p = (srv.address() as net.AddressInfo).port; srv.close(() => r(p)); }); });
  const u = await provisioned();
  const good = await fake.token({ sub: u.sub });
  const bad = await fake.token({ sub: u.sub }, { key: fake.foreignKey });
  const child = spawn(process.execPath, [path.resolve(__dirname, '..', '..', 'src', 'main.js')], {
    env: { ...process.env, APP_PORT: String(free), OIDC_ISSUER: fake.issuer, LOG_LEVEL: 'debug', HEALTH_STARTUP_GRACE_MS: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  try {
    const url = `http://127.0.0.1:${free}/api/v1/me`;
    for (let i = 0; i < 60; i++) { try { await fetch(`http://127.0.0.1:${free}/api/v1/health/live`); break; } catch { await new Promise((r) => setTimeout(r, 250)); } }
    assert.equal((await fetch(url, { headers: { authorization: `Bearer ${good}` } })).status, 200);
    assert.equal((await fetch(url, { headers: { authorization: `Bearer ${bad}` } })).status, 401);
    await new Promise((r) => setTimeout(r, 300));
  } finally {
    child.kill();
    await new Promise((r) => child.once('exit', r));
  }
  assert.ok(out.includes('access token rejected'), 'the rejection itself is logged');
  for (const t of [good, bad]) {
    assert.ok(!out.includes(t), 'no full token in the logs');
    assert.ok(!out.includes(t.split('.')[2]), 'no signature in the logs');
  }
});
