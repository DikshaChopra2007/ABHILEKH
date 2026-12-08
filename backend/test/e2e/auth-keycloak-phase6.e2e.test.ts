// B-KC6 (Phase 6 final verification, 2026-12-07): Phase 6 identity-provider behaviour against the
// REAL test Keycloak (localhost:8081, realm abhilekh-test ONLY; support/keycloak.ts refuses any
// other realm). Needs `node tools/test-stack/test-stack.mjs up full`; runs in suite backend-e2e.
//
//   B-KC6-01  PATCH email is pushed to Keycloak; a Keycloak email conflict leaves idpSyncPending
//             (derived from audit on later reads) until identity re-sync succeeds
//   B-KC6-02  credential reset without a mail server: 503 CREDENTIAL_EMAIL_UNAVAILABLE; a disabled
//             Keycloak account: 409 CREDENTIAL_RESET_REJECTED (C-2, real answers)
//   B-KC6-03  D-12b against the real attribute search: link only when username AND email match
//   B-KC6-04  identity re-sync re-applies the enabled state and email after drift in Keycloak
//   B-KC6-05  BL-P5-09: Keycloak admin API unreachable during deactivate and activate; the database
//             stays authoritative; the drift is listed (BL-P5-01) and repaired by CLI sync-idp
//   B-KC6-06  BL-P5-11: CLI deactivate / activate against the real Keycloak; state conflicts are
//             unaudited (exit 1); a PENDING target is refused and audited DENIED; no secret printed
//
// A credential reset WITH a mail server is not testable here: the test realm has no SMTP by
// design (SMTP is Phase 10, D-12). It is listed as not run in the verification report.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { UserProvisioningService, type OperationActor } from '../../src/modules/users/user-provisioning.service';
import { APP_CONFIG } from '../../src/platform/config/config.module';
import type { AppConfig } from '../../src/platform/config/app-config';
import { PrismaService } from '../../src/platform/database/prisma.service';
import { KeycloakAdminClient } from '../../src/platform/identity-provider/keycloak-admin.client';
import { AuditService } from '../../src/security/audit/audit.service';
import { cleanupSyntheticUsers, fixtures } from '../support/fixtures';
import { deleteKcUser, getKcUser, kcAdmin, login, randomPassword, setTestPassword } from '../support/keycloak';
import { ensureTestEnvironment, startApp, testConfig, type RunningApp } from '../support/test-app';

const SYSTEM: OperationActor = { type: 'SYSTEM', username: 'test' };
const createdKc: string[] = [];
let s: RunningApp;
let db: PrismaService['client'];
let users: UserProvisioningService;
/** The same service wired to an UNREACHABLE Keycloak admin API (BL-P5-09 outage). */
let offline: UserProvisioningService;
let saToken: string;

const tag = () => randomUUID().slice(0, 8);
const input = (t = tag()) => ({ username: `t-p6k-${t}`, email: `t-p6k-${t}@example.test`, fullName: 'Synthetic Kc Six' });
type KcView = { id: string; username: string; email?: string; enabled: boolean };
const kcUser = async (id: string) => (await getKcUser(id)) as unknown as KcView;

test.before(async () => {
  await ensureTestEnvironment(); // marker check + stubs before anything connects (test-environment.ts)
  s = await startApp(testConfig({ HEALTH_STARTUP_GRACE_MS: '0' }));
  db = s.app.get(PrismaService).client;
  users = s.app.get(UserProvisioningService);
  const config = s.app.get<AppConfig>(APP_CONFIG);
  const unreachable = new KeycloakAdminClient({ ...config, oidc: { ...config.oidc, admin: { ...config.oidc.admin, baseUrl: 'http://127.0.0.1:1', timeoutMs: 1000 } } });
  offline = new UserProvisioningService(s.app.get(PrismaService), s.app.get(AuditService), unreachable);

  // A real Super Admin who signs in through Keycloak (code + PKCE) for the HTTP calls.
  const r = await users.provision(input(), SYSTEM);
  assert.equal(r.pending, false, r.idpError);
  createdKc.push(r.user.keycloakSubject!);
  await fixtures(db).grant(r.user.id, 'SUPER_ADMIN');
  const password = randomPassword();
  await setTestPassword(r.user.keycloakSubject!, password);
  saToken = (await login(r.user.username, password)).access_token;
});
test.after(async () => {
  if (db) await cleanupSyntheticUsers(db, ['t-p6']); // BL-P5-14 (DB rows; t-p6k- and t-p6- fixtures)
  for (const id of createdKc) await deleteKcUser(id).catch(() => undefined);
  await s?.close();
});

async function call(p: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}) {
  const r = await fetch(s.url(p), {
    method: init.method ?? 'GET',
    headers: { authorization: `Bearer ${saToken}`, ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}), ...init.headers },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : undefined, requestId: r.headers.get('x-request-id')! };
}
const auditFor = (requestId: string) => db.auditEvent.findMany({ where: { requestId, action: { not: 'auth.login' } }, orderBy: { id: 'asc' } });
const etagOf = async (id: string) => `"${(await db.user.findUniqueOrThrow({ where: { id } })).rowVersion}"`;
async function provisionReal() {
  const r = await users.provision(input(), SYSTEM);
  assert.equal(r.pending, false, r.idpError);
  createdKc.push(r.user.keycloakSubject!);
  return r.user;
}
function cli(args: string[]) {
  const file = path.resolve(__dirname, '..', '..', 'src', 'cli', 'users.js');
  const r = spawnSync(process.execPath, [file, ...args], { encoding: 'utf8', timeout: 90000, env: { ...process.env, LOG_LEVEL: 'warn' } });
  const all = `${r.stdout}${r.stderr}`;
  for (const k of ['KC_BACKEND_ADMIN_CLIENT_SECRET', 'ABHILEKH_APP_PASSWORD', 'ABHILEKH_OWNER_PASSWORD']) {
    const v = process.env[k];
    if (v) assert.ok(!all.includes(v), `${k} is never printed`);
  }
  const last = r.stdout.trim().split('\n').pop();
  let json: Record<string, unknown> | undefined;
  try { json = last ? JSON.parse(last) : undefined; } catch { json = undefined; }
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, json };
}

test('B-KC6-01 PATCH email reaches Keycloak; a Keycloak email conflict leaves idpSyncPending until identity re-sync succeeds', async () => {
  const u = await provisionReal();
  const first = `t-p6k-${tag()}@example.test`;
  const ok = await call(`/api/v1/users/${u.id}`, { method: 'PATCH', body: { email: first }, headers: { 'if-match': await etagOf(u.id) } });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.idpSyncPending, false);
  assert.equal((await kcUser(u.keycloakSubject!)).email, first, 'Keycloak email updated');

  // Another Keycloak-only account already holds the next address (case differs: Keycloak compares case-insensitively).
  const clash = `t-p6k-${tag()}@example.test`;
  const other = await kcAdmin('POST', '/users', { username: `t-p6k-other-${tag()}`, email: clash.toUpperCase(), firstName: 'Kc', lastName: 'Other', enabled: true });
  assert.equal(other.status, 201);
  const otherId = other.headers.get('location')!.split('/').pop()!;
  createdKc.push(otherId);
  const conflicted = await call(`/api/v1/users/${u.id}`, { method: 'PATCH', body: { email: clash }, headers: { 'if-match': await etagOf(u.id) } });
  assert.equal(conflicted.status, 200, 'the database change stands (authoritative)');
  assert.equal(conflicted.body.idpSyncPending, true);
  assert.deepEqual((await auditFor(conflicted.requestId)).filter((x) => x.action === 'user.idp_sync_failed').map((x) => (x.metadata as { operation: string; idpError: string })), [{ operation: 'email', idpError: 'CONFLICT' }]);
  assert.equal((await kcUser(u.keycloakSubject!)).email, first, 'Keycloak keeps the old email');
  assert.equal((await call(`/api/v1/users/${u.id}`)).body.idpSyncPending, true, 'shown on a later read');

  const stillTaken = await call(`/api/v1/users/${u.id}/identity-sync`, { method: 'POST', body: {} });
  assert.deepEqual([stillTaken.status, stillTaken.body.code], [409, 'EMAIL_TAKEN'], 'real Keycloak 409 → EMAIL_TAKEN');
  await deleteKcUser(otherId);
  const fixed = await call(`/api/v1/users/${u.id}/identity-sync`, { method: 'POST', body: {} });
  assert.equal(fixed.status, 200, JSON.stringify(fixed.body));
  assert.equal(fixed.body.idpSyncPending, false);
  assert.equal((await kcUser(u.keycloakSubject!)).email, clash);
  assert.equal((await call(`/api/v1/users/${u.id}`)).body.idpSyncPending, false);
});

test('B-KC6-02 credential reset on the real realm (no mail server): 503 CREDENTIAL_EMAIL_UNAVAILABLE; disabled in Keycloak: 409 CREDENTIAL_RESET_REJECTED', async () => {
  const u = await provisionReal();
  const noMail = await call(`/api/v1/users/${u.id}/credential-reset`, { method: 'POST', body: {} });
  assert.deepEqual([noMail.status, noMail.body.code], [503, 'CREDENTIAL_EMAIL_UNAVAILABLE'], JSON.stringify(noMail.body));
  assert.deepEqual((await auditFor(noMail.requestId)).map((x) => [x.action, x.outcome, x.reasonCode, (x.metadata as { actions: string[] }).actions]), [['user.credential_reset', 'FAILURE', 'CREDENTIAL_EMAIL_UNAVAILABLE', ['UPDATE_PASSWORD']]]);
  assert.ok(!JSON.stringify(noMail.body).includes('Invalid sender'), 'the Keycloak message is not returned');

  assert.equal((await kcAdmin('PUT', `/users/${u.keycloakSubject}`, { enabled: false })).status, 204); // drift
  const rejected = await call(`/api/v1/users/${u.id}/credential-reset`, { method: 'POST', body: {} });
  assert.deepEqual([rejected.status, rejected.body.code], [409, 'CREDENTIAL_RESET_REJECTED']);
  assert.equal((await call(`/api/v1/users/${u.id}/identity-sync`, { method: 'POST', body: {} })).status, 200);
  assert.equal((await kcUser(u.keycloakSubject!)).enabled, true, 're-sync repaired the drift');
  assert.equal((await call(`/api/v1/users/${u.id}/credential-reset`, { method: 'POST', body: {} })).body.code, 'CREDENTIAL_EMAIL_UNAVAILABLE');
});

test('B-KC6-03 D-12b on the real attribute search: an account found by abhilekh_user_id is linked only when username AND email match', async () => {
  const p = await fixtures(db).user('PENDING_PROVISIONING');
  const r = await kcAdmin('POST', '/users', { username: p.username, email: `other-${p.email}`, firstName: 'Kc', lastName: 'Partial', enabled: true, attributes: { abhilekh_user_id: [p.id] } });
  assert.equal(r.status, 201);
  const kcId = r.headers.get('location')!.split('/').pop()!;
  createdKc.push(kcId);

  const bad = await users.retry(p.id, SYSTEM);
  assert.equal(bad.pending, true);
  assert.equal(bad.idpError, 'IDENTITY_MISMATCH');
  const mismatch = await db.auditEvent.findFirstOrThrow({ where: { resourceId: p.id, action: 'user.provision_retry', reasonCode: 'IDP_IDENTITY_MISMATCH' }, orderBy: { id: 'desc' } });
  assert.deepEqual((mismatch.metadata as { mismatch: string[] }).mismatch, ['email']);
  assert.equal((await db.user.findUniqueOrThrow({ where: { id: p.id } })).keycloakSubject, null, 'not linked');

  assert.equal((await kcAdmin('PUT', `/users/${kcId}`, { email: p.email })).status, 204);
  const good = await users.retry(p.id, SYSTEM);
  assert.equal(good.pending, false, good.idpError);
  assert.equal(good.user.status, 'ACTIVE');
  assert.equal(good.user.keycloakSubject, kcId, 'the existing account is linked, never duplicated');
  const found = await (await kcAdmin('GET', `/users?${new URLSearchParams({ username: p.username, exact: 'true' })}`)).json() as unknown[];
  assert.equal(found.length, 1, 'exactly one Keycloak account');
});

test('B-KC6-04 identity re-sync re-applies the enabled state and email after drift in Keycloak', async () => {
  const u = await provisionReal();
  assert.equal((await kcAdmin('PUT', `/users/${u.keycloakSubject}`, { enabled: false, email: `drifted-${tag()}@example.test` })).status, 204);
  const r = await call(`/api/v1/users/${u.id}/identity-sync`, { method: 'POST', body: {} });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const k = await kcUser(u.keycloakSubject!);
  assert.equal(k.enabled, true);
  assert.equal(k.email, u.email);
  assert.deepEqual((await auditFor(r.requestId)).map((x) => [x.action, x.outcome, x.metadata]), [['user.idp_sync', 'SUCCESS', { enabled: true, emailSynced: true }]]);
});

test('B-KC6-05 BL-P5-09: Keycloak unreachable during deactivate and activate; the database is authoritative; the drift is listed and CLI sync-idp repairs it', async () => {
  const u = await provisionReal();
  const d = await offline.deactivate(u.id, 'synthetic outage test', SYSTEM);
  assert.equal(d.user.status, 'DEACTIVATED');
  assert.equal(d.idpSyncPending, true);
  assert.equal((await kcUser(u.keycloakSubject!)).enabled, true, 'real Keycloak account still enabled (drift)');
  const failed = await db.auditEvent.findFirstOrThrow({ where: { resourceId: u.id, action: 'user.idp_sync_failed' }, orderBy: { id: 'desc' } });
  assert.deepEqual(failed.metadata, { operation: 'deactivate', idpError: 'UNAVAILABLE' });
  assert.equal((await call(`/api/v1/users/${u.id}`)).body.idpSyncPending, true);

  const listed = cli(['idp-out-of-sync']);
  assert.equal(listed.status, 0, listed.stderr);
  assert.ok((listed.json!.users as Array<{ id: string; status: string }>).some((x) => x.id === u.id && x.status === 'DEACTIVATED'), 'BL-P5-01 list');
  const sync = cli(['sync-idp', '--user-id', u.id]);
  assert.equal(sync.status, 0, sync.stderr);
  assert.deepEqual(sync.json, { results: [{ id: u.id, synced: true }] });
  assert.equal((await kcUser(u.keycloakSubject!)).enabled, false, 'repaired: Keycloak account disabled');
  assert.equal((await call(`/api/v1/users/${u.id}`)).body.idpSyncPending, false);

  const a = await offline.activate(u.id, 'synthetic outage test', SYSTEM);
  assert.equal(a.user.status, 'ACTIVE');
  assert.equal(a.idpSyncPending, true);
  assert.equal((await kcUser(u.keycloakSubject!)).enabled, false, 'still disabled in Keycloak (drift)');
  assert.ok((cli(['idp-out-of-sync']).json!.users as Array<{ id: string }>).some((x) => x.id === u.id));
  assert.equal(cli(['sync-idp', '--user-id', u.id]).status, 0);
  assert.equal((await kcUser(u.keycloakSubject!)).enabled, true, 'repaired: enabled again');
  assert.equal(cli(['sync-idp']).status, 1, 'usage: exactly one of --user-id or --all');
});

test('B-KC6-06 BL-P5-11: CLI deactivate / activate against the real Keycloak; conflicts exit 1 unaudited; a PENDING target is refused and audited', async () => {
  const u = await provisionReal();
  const de = cli(['deactivate', '--user-id', u.id, '--reason', 'synthetic CLI test']);
  assert.equal(de.status, 0, de.stderr);
  assert.deepEqual({ status: de.json!.status, idpSyncPending: de.json!.idpSyncPending }, { status: 'DEACTIVATED', idpSyncPending: false });
  assert.equal((await kcUser(u.keycloakSubject!)).enabled, false);
  const rows = await db.auditEvent.findMany({ where: { resourceId: u.id, action: 'user.deactivate' } });
  assert.deepEqual(rows.map((x) => [x.outcome, x.actorType]), [['SUCCESS', 'SYSTEM']]);

  const countBefore = await db.auditEvent.count({ where: { resourceId: u.id } });
  const again = cli(['deactivate', '--user-id', u.id, '--reason', 'synthetic CLI test']);
  assert.equal(again.status, 1);
  assert.match(again.stderr, /ALREADY_DEACTIVATED|already deactivated/);
  assert.equal(await db.auditEvent.count({ where: { resourceId: u.id } }), countBefore, 'a state conflict writes no audit row');

  const ac = cli(['activate', '--user-id', u.id, '--reason', 'synthetic CLI test']);
  assert.equal(ac.status, 0, ac.stderr);
  assert.equal(ac.json!.status, 'ACTIVE');
  assert.equal((await kcUser(u.keycloakSubject!)).enabled, true);
  const twice = cli(['activate', '--user-id', u.id, '--reason', 'synthetic CLI test']);
  assert.equal(twice.status, 1);
  assert.match(twice.stderr, /already active/i);

  const p = await fixtures(db).user('PENDING_PROVISIONING');
  const pend = cli(['deactivate', '--user-id', p.id, '--reason', 'synthetic CLI test']);
  assert.equal(pend.status, 1);
  assert.deepEqual((await db.auditEvent.findMany({ where: { resourceId: p.id, action: 'user.deactivate' } })).map((x) => [x.outcome, x.reasonCode, x.actorType]), [['DENIED', 'NOT_ACTIVE', 'SYSTEM']]);
  assert.equal(cli(['deactivate', '--user-id', u.id]).status, 1, 'missing --reason');
  assert.equal(cli(['no-such-command']).status, 2, 'usage error');
});
