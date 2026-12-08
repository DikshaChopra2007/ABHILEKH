// T-SA (Phase 6 final verification, 2026-12-07): the first-Super-Admin bootstrap and the
// last-Super-Admin protection, which need a database with NO ACTIVE or PENDING Super Admin.
//
// Runs ONLY on the SA-isolation database abhilekh_phase6_sa_isolation_test (same isolated test
// server, approved 2026-12-07) through: node tools/test-stack/test-stack.mjs run backend-e2e-sa-isolation
// It refuses to load anywhere else. Between scenarios it "neutralises" that database: every user
// there is left DEACTIVATED the way D-15 leaves an account (direct writes; nothing is deleted).
//
//   T-SA-01  bootstrap succeeds: new platform-only user, SUPER_ADMIN grant (granted_by NULL), the
//            M0b §16 audit rows, a real Keycloak account with UPDATE_PASSWORD; no secret printed
//   T-SA-02  an ACTIVE Super Admin blocks another bootstrap: exit 2, audited DENIED, nothing written
//   T-SA-03  the last ACTIVE Super Admin cannot be deactivated: 409 LAST_SUPER_ADMIN, nothing changed
//   T-SA-04  Keycloak unreachable: the bootstrap leaves a recoverable PENDING Super Admin (exit 1),
//            which blocks a second bootstrap; `retry` completes it
//   T-SA-05  an existing username or email is refused (USERNAME_TAKEN / EMAIL_TAKEN); nothing written
//   T-SA-06  two concurrent bootstraps: exactly one succeeds
//   T-SA-07  two Super Admins deactivate each other at the same time: exactly one succeeds
//   T-SA-08  two Super Admins revoke each other's SUPER_ADMIN grant at the same time: exactly one succeeds
//   T-SA-09  CLI sync-idp --all repairs every listed out-of-sync user (BL-P5-01)
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { UserProvisioningService, type OperationActor } from '../../src/modules/users/user-provisioning.service';
import { PrismaService } from '../../src/platform/database/prisma.service';
import { KeycloakAdminClient } from '../../src/platform/identity-provider/keycloak-admin.client';
import { AuditService } from '../../src/security/audit/audit.service';
import { startFakeIssuer, type FakeIssuer } from '../support/fake-issuer';
import { deactivateDirectly, fixtures, type FxUser } from '../support/fixtures';
import { deleteKcUser, getKcUser } from '../support/keycloak';
import { ensureTestEnvironment, startApp, testConfig, type RunningApp } from '../support/test-app';
import { IS_SA_ISOLATION_RUN, SA_ISOLATION_DB } from '../support/test-environment';

if (!IS_SA_ISOLATION_RUN || process.env.ABHILEKH_DB_NAME !== SA_ISOLATION_DB) {
  throw new Error(`T-SA REFUSED: runs only on ${SA_ISOLATION_DB}, through: node tools/test-stack/test-stack.mjs run backend-e2e-sa-isolation`);
}

const SYSTEM: OperationActor = { type: 'SYSTEM', username: 'test' };
let fake: FakeIssuer;
let s: RunningApp;
let db: PrismaService['client'];
let fx: ReturnType<typeof fixtures>;

test.before(async () => {
  await ensureTestEnvironment(); // marker check (cluster_name) and current_database() = SA_ISOLATION_DB
  fake = await startFakeIssuer();
  fake.kc.enabled = true; // HTTP races use the fake issuer and the fake Keycloak admin API
  s = await startApp(testConfig({ OIDC_ISSUER: fake.issuer, HEALTH_STARTUP_GRACE_MS: '0', KC_BACKEND_ADMIN_CLIENT_SECRET: 'fake-admin-secret-for-tests-only' }));
  db = s.app.get(PrismaService).client;
  fx = fixtures(db);
});
test.after(async () => {
  // Real Keycloak accounts created by the CLI in this run (test realm only).
  if (db) {
    const mine = await db.user.findMany({ where: { username: { startsWith: 't-p6s-' }, keycloakSubject: { not: null } }, select: { keycloakSubject: true } });
    for (const u of mine) await deleteKcUser(u.keycloakSubject!).catch(() => undefined);
    await neutralise('end of T-SA run');
  }
  await s?.close(); await fake?.close();
});

/** Leaves every user of THIS database DEACTIVATED (after proving which database it is). */
async function neutralise(reason = 'T-SA scenario reset'): Promise<void> {
  const [r] = await db.$queryRaw<Array<{ db: string; cluster: string }>>`select current_database() as db, current_setting('cluster_name') as cluster`;
  assert.deepEqual(r, { db: SA_ISOLATION_DB, cluster: 'abhilekh-test' }, 'neutralise only the SA-isolation database');
  const live = await db.user.findMany({ where: { status: { not: 'DEACTIVATED' } }, select: { id: true } });
  await deactivateDirectly(db, live.map((u) => u.id), reason);
  assert.equal(await activeOrPendingSuperAdmins(), 0);
}
const activeOrPendingSuperAdmins = () => db.userRoleAssignment.count({ where: { roleCode: 'SUPER_ADMIN', revokedAt: null, user: { status: { in: ['ACTIVE', 'PENDING_PROVISIONING'] } } } });
const tag = () => randomUUID().slice(0, 8);
const person = (t = tag()) => ({ username: `t-p6s-${t}`, email: `t-p6s-${t}@example.test`, fullName: 'Synthetic First Admin' });

interface CliResult { status: number | null; stdout: string; stderr: string; json?: Record<string, unknown> }
function cli(args: string[], env: Record<string, string> = {}): Promise<CliResult> {
  const file = path.resolve(__dirname, '..', '..', 'src', 'cli', 'users.js');
  return new Promise<CliResult>((resolve) => {
    const c = spawn(process.execPath, [file, ...args], { env: { ...process.env, LOG_LEVEL: 'warn', ...env } });
    let stdout = ''; let stderr = '';
    c.stdout.on('data', (d) => { stdout += d; });
    c.stderr.on('data', (d) => { stderr += d; });
    c.on('close', (status) => {
      let json: Record<string, unknown> | undefined;
      try { json = JSON.parse(stdout.trim().split('\n').pop() ?? ''); } catch { json = undefined; }
      resolve({ status, stdout, stderr, json });
    });
  }).then((r: CliResult) => {
    // Checked in the test's own flow (an assertion inside the child-process callback would escape the test).
    const all = r.stdout + r.stderr;
    for (const k of ['KC_BACKEND_ADMIN_CLIENT_SECRET', 'ABHILEKH_APP_PASSWORD', 'ABHILEKH_OWNER_PASSWORD']) {
      const v = process.env[k];
      if (v) assert.ok(!all.includes(v), `${k} is never printed`);
    }
    assert.ok(!/password"\s*:/i.test(r.stdout), 'no password field in the output');
    return r;
  });
}
const bootstrap = (p: { username: string; email: string; fullName: string }, env?: Record<string, string>) =>
  cli(['bootstrap-super-admin', '--username', p.username, '--email', p.email, '--full-name', p.fullName], env);
/** The CLI with the Keycloak admin API unreachable (the issuer, and so the admin URL, on the closed port 1). */
const KC_DOWN = { OIDC_ISSUER: 'http://127.0.0.1:1/realms/abhilekh-test', KC_ADMIN_TIMEOUT_MS: '1000' };

type Who = { sub: string };
async function call(who: Who, p: string, body: unknown) {
  const token = await fake.token({ sub: who.sub });
  const r = await fetch(s.url(p), { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : undefined };
}
/** A Super Admin signed in through the fake issuer, known to the fake Keycloak (so sagas succeed). */
async function fakeSuperAdmin(): Promise<FxUser> {
  const u = await fx.persona(['SUPER_ADMIN']);
  fake.kc.users.set(u.sub, { id: u.sub, username: u.username, email: u.email, enabled: true, attributes: { abhilekh_user_id: [u.id] }, requiredActions: [] });
  return u;
}

test('T-SA-01 bootstrap succeeds on a database with no Super Admin: platform-only user, grant, audit trail, real Keycloak account; no secret printed', async () => {
  await neutralise();
  const p = person();
  const r = await bootstrap(p);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual({ status: r.json!.status, pending: r.json!.pending, username: r.json!.username }, { status: 'ACTIVE', pending: false, username: p.username });
  const u = await db.user.findUniqueOrThrow({ where: { id: r.json!.id as string }, include: { roleAssignments: true, memberships: true } });
  assert.equal(u.status, 'ACTIVE', 'created in THIS database (the CLI followed ABHILEKH_DB_NAME)');
  assert.equal(u.createdById, null);
  assert.deepEqual(u.memberships, [], 'platform-only (D-7a)');
  assert.deepEqual(u.roleAssignments.map((g) => [g.roleCode, g.roleScope, g.departmentId, g.grantedById, g.revokedAt]), [['SUPER_ADMIN', 'PLATFORM', null, null, null]]);
  const rows = await db.auditEvent.findMany({ where: { resourceId: u.id }, orderBy: { id: 'asc' } });
  assert.deepEqual(rows.map((x) => [x.action, x.outcome, x.actorType, (x.metadata as { stage?: string } | null)?.stage]), [
    ['user.provision', 'SUCCESS', 'SYSTEM', 'REQUESTED'],
    ['role.assign', 'SUCCESS', 'SYSTEM', undefined],
    ['system.bootstrap_super_admin', 'SUCCESS', 'SYSTEM', 'REQUESTED'],
    ['user.provision', 'SUCCESS', 'SYSTEM', 'COMPLETED'],
    ['system.bootstrap_super_admin', 'SUCCESS', 'SYSTEM', 'COMPLETED'],
  ]);
  const kc = await getKcUser(u.keycloakSubject!);
  assert.ok(kc, 'Keycloak account exists');
  assert.deepEqual(kc!.requiredActions, ['UPDATE_PASSWORD'], 'the person sets their own password (Q-16)');
  assert.deepEqual(kc!.attributes?.abhilekh_user_id, [u.id]);
  assert.equal(await activeOrPendingSuperAdmins(), 1);
});

test('T-SA-02 an ACTIVE Super Admin blocks another bootstrap: exit 2 SUPER_ADMIN_EXISTS, audited DENIED, nothing written', async () => {
  assert.equal(await activeOrPendingSuperAdmins(), 1, 'state from T-SA-01');
  const p = person();
  const usersBefore = await db.user.count();
  const r = await bootstrap(p);
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /SUPER_ADMIN_EXISTS: A Super Admin already exists/);
  assert.equal(await db.user.count(), usersBefore, 'no user written');
  const denied = await db.auditEvent.findMany({ where: { action: 'system.bootstrap_super_admin', outcome: 'DENIED', metadata: { path: ['username'], equals: p.username } } });
  assert.deepEqual(denied.map((x) => [x.reasonCode, x.actorType]), [['SUPER_ADMIN_EXISTS', 'SYSTEM']]);
});

test('T-SA-03 the last ACTIVE Super Admin cannot be deactivated: 409 LAST_SUPER_ADMIN, audited DENIED, nothing changed', async () => {
  const [g] = await db.userRoleAssignment.findMany({ where: { roleCode: 'SUPER_ADMIN', revokedAt: null, user: { status: 'ACTIVE' } }, include: { user: true } });
  const before = { status: g.user.status, rowVersion: g.user.rowVersion };
  const r = await cli(['deactivate', '--user-id', g.userId, '--reason', 'synthetic last-SA test']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /last active Super Admin/);
  const after = await db.user.findUniqueOrThrow({ where: { id: g.userId } });
  assert.deepEqual({ status: after.status, rowVersion: after.rowVersion }, before, 'user unchanged');
  assert.equal((await db.userRoleAssignment.findUniqueOrThrow({ where: { id: g.id } })).revokedAt, null, 'grant unchanged');
  const denied = await db.auditEvent.findMany({ where: { resourceId: g.userId, action: 'user.deactivate' } });
  assert.deepEqual(denied.map((x) => [x.outcome, x.reasonCode, x.actorType]), [['DENIED', 'LAST_SUPER_ADMIN', 'SYSTEM']]);
  // The same holds under service-level calls (the lock path), with nothing revoked.
  const users = s.app.get(UserProvisioningService);
  await assert.rejects(users.deactivate(g.userId, 'synthetic', SYSTEM), { code: 'LAST_SUPER_ADMIN' });
  assert.equal(await activeOrPendingSuperAdmins(), 1);
});

test('T-SA-04 Keycloak unreachable: bootstrap leaves a recoverable PENDING Super Admin (exit 1) that blocks a second bootstrap; retry completes it', async () => {
  await neutralise();
  const p = person();
  const down = await bootstrap(p, KC_DOWN);
  assert.equal(down.status, 1, down.stderr);
  assert.deepEqual({ status: down.json!.status, pending: down.json!.pending, idpError: down.json!.idpError }, { status: 'PENDING_PROVISIONING', pending: true, idpError: 'UNAVAILABLE' });
  assert.match(down.stderr, /retry --user-id/);
  const id = down.json!.id as string;
  const u = await db.user.findUniqueOrThrow({ where: { id }, include: { roleAssignments: true } });
  assert.equal(u.status, 'PENDING_PROVISIONING');
  assert.equal(u.keycloakSubject, null);
  assert.deepEqual(u.roleAssignments.map((g) => [g.roleCode, g.revokedAt]), [['SUPER_ADMIN', null]], 'the grant is already in place (narrow PENDING writer)');
  const closing = await db.auditEvent.findFirstOrThrow({ where: { resourceId: id, action: 'system.bootstrap_super_admin' }, orderBy: { id: 'desc' } });
  assert.deepEqual([closing.outcome, closing.reasonCode], ['FAILURE', 'IDP_PROVISIONING_FAILED']);

  const second = await bootstrap(person());
  assert.equal(second.status, 2);
  assert.match(second.stderr, /waiting for provisioning; finish it with: npm run users -- retry --user-id/);

  const retry = await cli(['retry', '--user-id', id]);
  assert.equal(retry.status, 0, retry.stderr);
  assert.deepEqual({ status: retry.json!.status, pending: retry.json!.pending }, { status: 'ACTIVE', pending: false });
  const done = await db.user.findUniqueOrThrow({ where: { id } });
  assert.ok(done.keycloakSubject);
  assert.equal((await getKcUser(done.keycloakSubject!))!.username, p.username);
});

test('T-SA-05 an existing username or email is refused (D-7a: a NEW user only): USERNAME_TAKEN / EMAIL_TAKEN, nothing written', async () => {
  await neutralise();
  const existing = await fx.user('ACTIVE', 't-p6s');
  const usersBefore = await db.user.count();
  const byName = await bootstrap({ ...person(), username: existing.username });
  assert.equal(byName.status, 1);
  assert.match(byName.stderr, /This username is already in use/);
  const byEmail = await bootstrap({ ...person(), email: existing.email.toUpperCase() });
  assert.equal(byEmail.status, 1);
  assert.match(byEmail.stderr, /This email address is already in use/);
  assert.equal(await db.user.count(), usersBefore, 'no user written');
  assert.equal(await activeOrPendingSuperAdmins(), 0, 'no Super Admin created');
  assert.equal(await db.userRoleAssignment.count({ where: { userId: existing.id } }), 0, 'the existing user was not promoted');
});

test('T-SA-06 two concurrent bootstraps: exactly one succeeds, the other is refused SUPER_ADMIN_EXISTS', async () => {
  for (let round = 0; round < 2; round++) {
    await neutralise();
    const [a, b] = await Promise.all([bootstrap(person()), bootstrap(person())]);
    assert.deepEqual([a.status, b.status].sort(), [0, 2], `round ${round}: ${a.stderr} | ${b.stderr}`);
    assert.match((a.status === 2 ? a : b).stderr, /SUPER_ADMIN_EXISTS/);
    assert.equal(await activeOrPendingSuperAdmins(), 1, `round ${round}: exactly one Super Admin`);
  }
});

/** One of the two concurrent requests succeeded; the loser was refused by the lock (409) or, if it was
 *  authenticated after the winner committed, by authentication or authorization (401/403). */
function oneWins(a: { status: number; body: { code?: string } }, b: { status: number; body: { code?: string } }, label: string): 'LOCK' | 'AUTH' {
  const ok = [a, b].filter((x) => x.status === 200);
  assert.equal(ok.length, 1, `${label}: exactly one succeeds (${a.status}/${b.status} ${a.body?.code}/${b.body?.code})`);
  const loser = a.status === 200 ? b : a;
  if (loser.status === 409) { assert.equal(loser.body.code, 'LAST_SUPER_ADMIN', label); return 'LOCK'; }
  assert.ok([401, 403].includes(loser.status), `${label}: loser ${loser.status} ${loser.body?.code}`);
  return 'AUTH';
}

test('T-SA-07 two Super Admins deactivate each other at the same time: exactly one succeeds; one Super Admin remains', async () => {
  const outcomes: string[] = [];
  for (let round = 0; round < 6; round++) {
    await neutralise();
    const a = await fakeSuperAdmin(); const b = await fakeSuperAdmin();
    const [ra, rb] = await Promise.all([
      call(a, `/api/v1/users/${b.id}/deactivate`, { reason: `mutual race ${round}` }),
      call(b, `/api/v1/users/${a.id}/deactivate`, { reason: `mutual race ${round}` }),
    ]);
    outcomes.push(oneWins(ra, rb, `round ${round}`));
    assert.equal(await activeOrPendingSuperAdmins(), 1, `round ${round}: one Super Admin remains`);
    if (outcomes.at(-1) === 'LOCK') {
      const loserTarget = ra.status === 200 ? a.id : b.id; // the loser tried to deactivate the winner
      const denied = await db.auditEvent.findMany({ where: { resourceId: loserTarget, action: 'user.deactivate', outcome: 'DENIED' } });
      assert.deepEqual(denied.map((x) => x.reasonCode), ['LAST_SUPER_ADMIN']);
    }
  }
  console.log(`T-SA-07 loser refused by: ${outcomes.join(', ')}`);
});

test('T-SA-08 two Super Admins revoke each other\'s SUPER_ADMIN grant at the same time: exactly one succeeds; one Super Admin remains', async () => {
  const outcomes: string[] = [];
  for (let round = 0; round < 6; round++) {
    await neutralise();
    const a = await fakeSuperAdmin(); const b = await fakeSuperAdmin();
    const ga = await db.userRoleAssignment.findFirstOrThrow({ where: { userId: a.id, roleCode: 'SUPER_ADMIN', revokedAt: null } });
    const gb = await db.userRoleAssignment.findFirstOrThrow({ where: { userId: b.id, roleCode: 'SUPER_ADMIN', revokedAt: null } });
    const [ra, rb] = await Promise.all([
      call(a, `/api/v1/users/${b.id}/role-assignments/${gb.id}/revoke`, { reason: `mutual revoke ${round}` }),
      call(b, `/api/v1/users/${a.id}/role-assignments/${ga.id}/revoke`, { reason: `mutual revoke ${round}` }),
    ]);
    outcomes.push(oneWins(ra, rb, `round ${round}`));
    assert.equal(await activeOrPendingSuperAdmins(), 1, `round ${round}: one Super Admin grant remains`);
  }
  console.log(`T-SA-08 loser refused by: ${outcomes.join(', ')}`);
});

test('T-SA-09 CLI sync-idp --all repairs every out-of-sync user (BL-P5-01), here with real Keycloak accounts', async () => {
  await neutralise();
  const made = await cli(['provision', '--username', `t-p6s-${tag()}`, '--email', `t-p6s-${tag()}@example.test`, '--full-name', 'Synthetic Sync']);
  assert.equal(made.status, 0, made.stderr);
  const id = made.json!.id as string;
  const u = await db.user.findUniqueOrThrow({ where: { id } });
  // The real service with an unreachable Keycloak admin API: the database is authoritative, Keycloak drifts.
  const cfg = testConfig();
  const offline = new UserProvisioningService(s.app.get(PrismaService), s.app.get(AuditService), new KeycloakAdminClient({ ...cfg, oidc: { ...cfg.oidc, admin: { ...cfg.oidc.admin, baseUrl: 'http://127.0.0.1:1', timeoutMs: 1000 } } }));
  assert.equal((await offline.deactivate(id, 'synthetic drift', SYSTEM)).idpSyncPending, true);
  assert.equal((await getKcUser(u.keycloakSubject!))!.enabled, true, 'drift: still enabled in Keycloak');

  const listed = await cli(['idp-out-of-sync']);
  assert.deepEqual((listed.json!.users as Array<{ id: string }>).map((x) => x.id), [id], 'exactly the drifted user in this database');
  const all = await cli(['sync-idp', '--all']);
  assert.equal(all.status, 0, all.stderr);
  assert.deepEqual(all.json, { results: [{ id, synced: true }] });
  assert.equal((await getKcUser(u.keycloakSubject!))!.enabled, false, 'repaired');
  assert.deepEqual((await cli(['idp-out-of-sync'])).json, { users: [] });
});
