// B-KC: the real development Keycloak (realm abhilekh) end to end:
// provisioning through the Admin API, a real Authorization Code + PKCE login
// through abhilekh-web, /me, logout, deactivation and reactivation, an
// unprovisioned Keycloak account, idempotent retry and conflicts.
//
// Synthetic users only (t-kc-<random>). Keycloak users created here are
// deleted at the end; their ABHILEKH rows stay (abhilekh_app cannot delete:
// I-12), deactivated, with a synthetic prefix.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { PrismaService } from '../../src/platform/database/prisma.service';
import { UserProvisioningService, type OperationActor } from '../../src/modules/users/user-provisioning.service';
import { claims, createKcOnlyUser, deleteKcUser, getKcUser, kcUserSessions, login, randomPassword, refreshStatus, setTestPassword } from '../support/keycloak';
import { putAttribute } from '../support/keycloak-attr';
import { ensureTestEnvironment, startApp, testConfig, type RunningApp } from '../support/test-app';

const SYSTEM: OperationActor = { type: 'SYSTEM', username: 'test' };
const created: string[] = [];
let s: RunningApp;
let prisma: PrismaService['client'];
let users: UserProvisioningService;

test.before(async () => {
  await ensureTestEnvironment(); // marker check + stubs before anything connects (test-environment.ts)
  s = await startApp(testConfig({ HEALTH_STARTUP_GRACE_MS: '0' }));
  prisma = s.app.get(PrismaService).client;
  users = s.app.get(UserProvisioningService);
});
test.after(async () => {
  for (const id of created) await deleteKcUser(id).catch(() => undefined);
  await s.close();
});

const tag = () => randomUUID().slice(0, 8);
const input = (t = tag()) => ({ username: `t-kc-${t}`, email: `T-KC-${t}@Example.test`, fullName: 'Synthetic Kc Tester', designation: 'Inspector (synthetic)' });
async function me(token: string) {
  const r = await fetch(s.url('/api/v1/me'), { headers: { authorization: `Bearer ${token}` } });
  return { status: r.status, body: await r.json().catch(() => undefined) };
}
/** Provisions through the service and gives the Keycloak user a test password. */
async function provisionAndEnableLogin() {
  const r = await users.provision(input(), SYSTEM);
  assert.equal(r.pending, false, r.idpError);
  created.push(r.user.keycloakSubject!);
  const password = randomPassword();
  await setTestPassword(r.user.keycloakSubject!, password);
  return { user: r.user, password };
}

test('B-KC-01 provisioning: Keycloak user with abhilekh_user_id, names and UPDATE_PASSWORD; ABHILEKH user ACTIVE, linked by subject', async () => {
  const r = await users.provision(input(), SYSTEM);
  assert.equal(r.pending, false, r.idpError);
  created.push(r.user.keycloakSubject!);
  assert.equal(r.user.status, 'ACTIVE');
  assert.match(r.user.email, /^t-kc-[0-9a-f]{8}@example\.test$/, 'email stored lowercase');
  const kc = await getKcUser(r.user.keycloakSubject!);
  assert.ok(kc);
  assert.equal(kc.username, r.user.username);
  assert.equal(kc.enabled, true);
  assert.deepEqual(kc.attributes?.abhilekh_user_id, [r.user.id]);
  assert.deepEqual([kc.firstName, kc.lastName], ['Synthetic Kc', 'Tester']);
  assert.deepEqual(kc.requiredActions, ['UPDATE_PASSWORD']);
  const trail = await prisma.auditEvent.findMany({ where: { resourceId: r.user.id, action: 'user.provision' }, orderBy: { id: 'asc' } });
  assert.deepEqual(trail.map((t) => [t.actorType, t.outcome, (t.metadata as { stage: string }).stage]), [['SYSTEM', 'SUCCESS', 'REQUESTED'], ['SYSTEM', 'SUCCESS', 'COMPLETED']]);
});

test('B-KC-02 a provisioned user logs in through Keycloak (code + PKCE) and reaches /me; the login is audited', async () => {
  const { user, password } = await provisionAndEnableLogin();
  const t = await login(user.username, password);
  const c = claims(t.access_token);
  assert.equal(c.sub, user.keycloakSubject);
  const r = await me(t.access_token);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual({ id: r.body.id, username: r.body.username, email: r.body.email }, { id: user.id, username: user.username, email: user.email });
  const logins = await prisma.auditEvent.findMany({ where: { action: 'auth.login', actorUserId: user.id } });
  assert.equal(logins.length, 1);
  assert.equal(logins[0].sessionId, c.sid);
  // The ID token and the refresh token are not access tokens.
  assert.equal((await me(t.id_token)).status, 401);
  assert.equal((await me(t.refresh_token)).status, 401);
});

test('B-KC-03 logout ends the ABHILEKH session AND the Keycloak session; the token is refused afterwards', async () => {
  const { user, password } = await provisionAndEnableLogin();
  const t = await login(user.username, password);
  assert.equal((await me(t.access_token)).status, 200);
  assert.equal((await kcUserSessions(user.keycloakSubject!)).length, 1);
  const out = await fetch(s.url('/api/v1/auth/logout'), { method: 'POST', headers: { authorization: `Bearer ${t.access_token}` } });
  assert.equal(out.status, 204);
  assert.equal(out.headers.get('warning'), null, 'Keycloak was told');
  assert.equal((await kcUserSessions(user.keycloakSubject!)).length, 0);
  assert.equal(await refreshStatus(t.refresh_token), 400, 'the refresh token died with the session');
  const after = await me(t.access_token);
  assert.equal(after.status, 403);
  assert.equal(after.body.code, 'SESSION_ENDED');
});

test('B-KC-04 deactivation disables the Keycloak account and blocks the live token; reactivation restores login', async () => {
  const { user, password } = await provisionAndEnableLogin();
  const t = await login(user.username, password);
  assert.equal((await me(t.access_token)).status, 200);

  const d = await users.deactivate(user.id, 'synthetic test: suspended', SYSTEM);
  assert.equal(d.idpSyncPending, false);
  assert.equal((await getKcUser(user.keycloakSubject!))?.enabled, false);
  assert.equal((await kcUserSessions(user.keycloakSubject!)).length, 0);
  assert.equal((await me(t.access_token)).body.code, 'USER_NOT_ACTIVE', 'the still-unexpired token is refused at once');
  await assert.rejects(login(user.username, password), /login failed/);

  const a = await users.activate(user.id, 'synthetic test: reinstated', SYSTEM);
  assert.equal(a.idpSyncPending, false);
  assert.equal((await getKcUser(user.keycloakSubject!))?.enabled, true);
  assert.equal((await me((await login(user.username, password)).access_token)).status, 200);
});

test('B-KC-05 a Keycloak account that was never provisioned in ABHILEKH → 403 USER_NOT_PROVISIONED', async () => {
  const password = randomPassword();
  const id = await createKcOnlyUser(`t-kconly-${tag()}`, password);
  created.push(id);
  const kc = await getKcUser(id);
  const r = await me((await login(kc!.username, password)).access_token);
  assert.equal(r.status, 403);
  assert.equal(r.body.code, 'USER_NOT_PROVISIONED');
});

test('B-KC-06 Keycloak unreachable → user stays PENDING_PROVISIONING; retry completes it; a partial failure is re-linked by attribute, never duplicated', async () => {
  const offline = await startApp(testConfig({ OIDC_ISSUER: 'http://127.0.0.1:1/realms/abhilekh', KC_ADMIN_TIMEOUT_MS: '1000', HEALTH_STARTUP_GRACE_MS: '0' }));
  try {
    const offlineUsers = offline.app.get(UserProvisioningService);
    // (a) Keycloak down during provisioning, then retry.
    const p = await offlineUsers.provision(input(), SYSTEM);
    assert.equal(p.pending, true);
    assert.equal(p.user.status, 'PENDING_PROVISIONING');
    assert.equal(p.user.keycloakSubject, null);
    const failed = await prisma.auditEvent.findFirst({ where: { resourceId: p.user.id, action: 'user.provision', outcome: 'FAILURE' } });
    assert.equal(failed?.reasonCode, 'IDP_PROVISIONING_FAILED');
    const r = await users.retry(p.user.id, SYSTEM);
    assert.equal(r.pending, false);
    created.push(r.user.keycloakSubject!);
    assert.equal(r.user.status, 'ACTIVE');
    await assert.rejects(users.retry(p.user.id, SYSTEM), /not waiting for provisioning/);

    // (b) The Keycloak user exists (created, then the final DB step failed): retry links it instead of creating another.
    const q = await offlineUsers.provision(input(), SYSTEM);
    const kcId = await createKcOnlyUser(q.user.username, randomPassword());
    created.push(kcId);
    await putAttribute(kcId, q.user.id);
    const linked = await users.retry(q.user.id, SYSTEM);
    assert.equal(linked.user.keycloakSubject, kcId);
    const audit = await prisma.auditEvent.findFirst({ where: { resourceId: q.user.id, action: 'user.provision_retry', outcome: 'SUCCESS' } });
    assert.deepEqual(audit?.metadata, { stage: 'COMPLETED', linkedExisting: true });
  } finally { await offline.close(); }
});

test('B-KC-07 a Keycloak account with the same username but no link is never adopted: provisioning stays pending (CONFLICT)', async () => {
  const t = tag();
  const squatter = await createKcOnlyUser(`t-kc-${t}`, randomPassword());
  created.push(squatter);
  const r = await users.provision(input(t), SYSTEM);
  assert.equal(r.pending, true);
  assert.equal(r.idpError, 'CONFLICT');
  assert.equal(r.user.keycloakSubject, null);
  const again = await users.retry(r.user.id, SYSTEM);
  assert.equal(again.pending, true, 'retry looks up by abhilekh_user_id only, so it does not take over the existing account');
});

test('B-KC-08 input validation and uniqueness: VALIDATION_FAILED, USERNAME_TAKEN, EMAIL_TAKEN; self-deactivation forbidden', async () => {
  await assert.rejects(users.provision({ username: 'Bad Name', email: 'not-an-email', fullName: '' }, SYSTEM), (e: { code: string; fieldErrors: Array<{ field: string }> }) =>
    e.code === 'VALIDATION_FAILED' && e.fieldErrors.map((f) => f.field).join() === 'username,email,fullName');
  const { user } = await provisionAndEnableLogin();
  await assert.rejects(users.provision({ ...input(), username: user.username }, SYSTEM), { code: 'USERNAME_TAKEN' });
  await assert.rejects(users.provision({ ...input(), email: user.email.toUpperCase() }, SYSTEM), { code: 'EMAIL_TAKEN' });
  await assert.rejects(users.deactivate(user.id, 'x', { type: 'USER', userId: user.id }), { code: 'SELF_MODIFICATION_FORBIDDEN' });
});

test('B-KC-09 operator CLI: provision prints a JSON summary only (no secret), and the user is ACTIVE', () => {
  const t = tag();
  const cli = path.resolve(__dirname, '..', '..', 'src', 'cli', 'users.js');
  const r = spawnSync(process.execPath, [cli, 'provision', '--username', `t-cli-${t}`, '--email', `t-cli-${t}@example.test`, '--full-name', 'Synthetic Cli User'], { encoding: 'utf8', timeout: 60000, env: { ...process.env, LOG_LEVEL: 'warn' } });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout.trim().split('\n').pop()!);
  assert.equal(out.status, 'ACTIVE');
  assert.equal(out.pending, false);
  const all = `${r.stdout}${r.stderr}`;
  for (const k of ['KC_BACKEND_ADMIN_CLIENT_SECRET', 'ABHILEKH_APP_PASSWORD']) {
    const v = process.env[k];
    if (v) assert.ok(!all.includes(v), `${k} not printed`);
  }
  return prisma.user.findUniqueOrThrow({ where: { id: out.id } }).then((u) => { created.push(u.keycloakSubject!); });
});

test('B-KC-10 clean-up of synthetic accounts: deactivate every ACTIVE t-kc/t-cli user created by this run', async () => {
  // Keycloak users are deleted in test.after; the ABHILEKH rows cannot be deleted (I-12), so they are deactivated.
  const mine = await prisma.user.findMany({ where: { keycloakSubject: { in: created }, status: 'ACTIVE' }, select: { id: true } });
  for (const u of mine) await users.deactivate(u.id, 'synthetic test data (B-KC run)', SYSTEM); // audited, like any deactivation
  assert.equal(await prisma.user.count({ where: { keycloakSubject: { in: created }, status: 'ACTIVE' } }), 0);
});
