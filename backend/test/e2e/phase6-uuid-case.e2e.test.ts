// T-SEC-UUID (security remediation F-2, 2026-12-08): rule 1 "nobody changes their own roles,
// status or memberships" (AUTHORIZATION_DESIGN §6.2) cannot be bypassed by writing one's own
// UUID in upper or mixed case, on every Phase 5/6 route that has the rule; operations on
// OTHER users written in any case keep working exactly as before; department ids in any case
// are decided like their lowercase form. Isolated test stack, fake OIDC issuer and fake
// Keycloak admin API (as T-ACC).
import test from 'node:test';
import assert from 'node:assert/strict';
import { PrismaService } from '../../src/platform/database/prisma.service';
import { startFakeIssuer, type FakeIssuer } from '../support/fake-issuer';
import { cleanupSyntheticUsers, fixtures, type FxUser } from '../support/fixtures';
import { ensureTestEnvironment, startApp, testConfig, type RunningApp } from '../support/test-app';

let fake: FakeIssuer;
let s: RunningApp;
let db: PrismaService['client'];
let fx: ReturnType<typeof fixtures>;
let sa: FxUser;

test.before(async () => {
  await ensureTestEnvironment();
  fake = await startFakeIssuer();
  fake.kc.enabled = true;
  // A synthetic secret for the fake admin API only (never a development credential).
  s = await startApp(testConfig({ OIDC_ISSUER: fake.issuer, HEALTH_STARTUP_GRACE_MS: '0', KC_BACKEND_ADMIN_CLIENT_SECRET: 'fake-admin-secret-for-tests-only' }));
  db = s.app.get(PrismaService).client;
  fx = fixtures(db);
  sa = await fx.persona(['SUPER_ADMIN']);
  await fx.persona(['SUPER_ADMIN']); // a second SA, so LAST_SUPER_ADMIN never decides these tests
});
test.after(async () => {
  if (db) await cleanupSyntheticUsers(db); // BL-P5-14
  await s.close(); await fake.close();
});

async function call(who: FxUser, path: string, init: { method?: string; body?: unknown } = {}) {
  const token = await fake.token({ sub: who.sub });
  const r = await fetch(s.url(path), {
    method: init.method ?? 'GET',
    headers: { authorization: `Bearer ${token}`, ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : undefined, requestId: r.headers.get('x-request-id')! };
}
const post = (who: FxUser, path: string, body: unknown = {}) => call(who, path, { method: 'POST', body });
const auditFor = (requestId: string) => db.auditEvent.findMany({ where: { requestId, action: { not: 'auth.login' } }, orderBy: { id: 'asc' } });

/** The three spellings of one UUID: as stored, UPPER, and alternating mIxEd case. */
const SPELLINGS = (id: string): Array<[string, string]> => [
  ['lower', id.toLowerCase()],
  ['upper', id.toUpperCase()],
  ['mixed', [...id].map((ch, i) => (i % 2 ? ch.toUpperCase() : ch.toLowerCase())).join('')],
];

async function assertSelfRefused(r: { status: number; body: any; requestId: string }, action: string, label: string) {
  assert.deepEqual([r.status, r.body?.code], [403, 'SELF_MODIFICATION_FORBIDDEN'], `${label}: ${JSON.stringify(r.body)}`);
  const a = await auditFor(r.requestId);
  assert.deepEqual(a.map((x) => [x.action, x.outcome, x.reasonCode]), [[action, 'DENIED', 'SELF_MODIFICATION_FORBIDDEN']], label);
}

test('T-SEC-UUID-01 Super Admin: own id in any case → 403 on membership add, role grant, role revoke, deactivate, activate; nothing changes', async () => {
  const d = await fx.department();
  const saGrant = await db.userRoleAssignment.findFirstOrThrow({ where: { userId: sa.id, roleCode: 'SUPER_ADMIN', revokedAt: null } });
  for (const [label, me] of SPELLINGS(sa.id)) {
    await assertSelfRefused(await post(sa, `/api/v1/departments/${d.id}/memberships`, { userId: me }), 'department.membership_add', `membership ${label}`);
    await assertSelfRefused(await post(sa, `/api/v1/users/${me}/role-assignments`, { role: 'AUDITOR', departmentId: null }), 'role.assign', `grant ${label}`);
    await assertSelfRefused(await post(sa, `/api/v1/users/${me}/role-assignments/${saGrant.id}/revoke`, { reason: 'synthetic' }), 'role.revoke', `revoke ${label}`);
    await assertSelfRefused(await post(sa, `/api/v1/users/${me}/deactivate`, { reason: 'synthetic' }), 'user.deactivate', `deactivate ${label}`);
    await assertSelfRefused(await post(sa, `/api/v1/users/${me}/activate`, { reason: 'synthetic' }), 'user.activate', `activate ${label}`);
  }
  assert.equal(await db.departmentMembership.count({ where: { userId: sa.id } }), 0, 'no membership');
  assert.deepEqual((await db.userRoleAssignment.findMany({ where: { userId: sa.id, revokedAt: null } })).map((g) => g.roleCode), ['SUPER_ADMIN'], 'grants unchanged');
  assert.equal((await db.user.findUniqueOrThrow({ where: { id: sa.id } })).status, 'ACTIVE');
});

test('T-SEC-UUID-02 Department Admin: own id in any case → 403 on role grant and membership end; department id in any case decided alike', async () => {
  const d = await fx.department();
  const da = await fx.persona(['DEPARTMENT_ADMIN'], [d.id]);
  const mine = await db.departmentMembership.findFirstOrThrow({ where: { userId: da.id, departmentId: d.id } });
  for (const [label, me] of SPELLINGS(da.id)) {
    const [, dep] = SPELLINGS(d.id).find(([l]) => l === label)!;
    await assertSelfRefused(await post(da, `/api/v1/users/${me}/role-assignments`, { role: 'PROSECUTOR', departmentId: dep }), 'role.assign', `grant ${label}`);
    const [, mid] = SPELLINGS(mine.id).find(([l]) => l === label)!;
    await assertSelfRefused(await post(da, `/api/v1/departments/${dep}/memberships/${mid}/end`, { reason: 'synthetic' }), 'department.membership_end', `end ${label}`);
    // the department id decides like its lowercase form (before: an upper-case id was refused 404)
    assert.equal((await call(da, `/api/v1/departments/${dep}`)).status, 200, `GET department ${label}`);
  }
  assert.equal((await db.departmentMembership.findUniqueOrThrow({ where: { id: mine.id } })).status, 'ACTIVE');
  assert.deepEqual((await db.userRoleAssignment.findMany({ where: { userId: da.id, revokedAt: null } })).map((g) => g.roleCode), ['DEPARTMENT_ADMIN']);
  // another department, any case: still 404 (no cross-department access)
  const other = await fx.department();
  for (const [label, dep] of SPELLINGS(other.id)) assert.equal((await call(da, `/api/v1/departments/${dep}`)).status, 404, label);
});

test('T-SEC-UUID-03 operations on OTHER users in any case work as before; stored and audited ids are canonical; repeats are still detected', async () => {
  const d = await fx.department();
  const da = await fx.persona(['DEPARTMENT_ADMIN'], [d.id]);
  const spellings = SPELLINGS('00000000-0000-4000-8000-000000000000').map(([l]) => l);
  for (const label of spellings) {
    const u = await fx.user();
    const pick = (id: string) => SPELLINGS(id).find(([l]) => l === label)![1];
    const add = await post(sa, `/api/v1/departments/${pick(d.id)}/memberships`, { userId: pick(u.id) });
    assert.equal(add.status, 201, `${label}: ${JSON.stringify(add.body)}`);
    assert.equal((await auditFor(add.requestId))[0].outcome, 'SUCCESS');
    const again = await post(sa, `/api/v1/departments/${d.id}/memberships`, { userId: u.id.toUpperCase() });
    assert.equal(again.status, 409, `${label}: repeat add of the same user is still a conflict`);
    const g = await post(da, `/api/v1/users/${pick(u.id)}/role-assignments`, { role: 'POLICE_OFFICER', departmentId: pick(d.id) });
    assert.equal(g.status, 201, `${label}: ${JSON.stringify(g.body)}`);
    const dup = await post(da, `/api/v1/users/${u.id.toUpperCase()}/role-assignments`, { role: 'POLICE_OFFICER', departmentId: d.id.toUpperCase() });
    assert.deepEqual([dup.status, dup.body.code], [409, 'ROLE_ALREADY_ACTIVE'], `${label}: repeat grant detected across spellings`);
    const grant = await db.userRoleAssignment.findFirstOrThrow({ where: { userId: u.id, roleCode: 'POLICE_OFFICER', revokedAt: null } });
    assert.equal(grant.departmentId, d.id, 'stored canonical');
    const rv = await post(da, `/api/v1/users/${pick(u.id)}/role-assignments/${pick(grant.id)}/revoke`, { reason: 'synthetic' });
    assert.equal(rv.status, 200, `${label}: ${JSON.stringify(rv.body)}`);
    const deact = await post(sa, `/api/v1/users/${pick(u.id)}/deactivate`, { reason: 'synthetic' });
    assert.equal(deact.status, 200, `${label}: ${JSON.stringify(deact.body)}`);
    const a = (await auditFor(deact.requestId)).find((x) => x.action === 'user.deactivate')!;
    assert.deepEqual([a.outcome, a.resourceId, a.actorUserId], ['SUCCESS', u.id, sa.id], 'audit names the canonical target and the real actor');
    assert.equal((await post(sa, `/api/v1/users/${pick(u.id)}/activate`, { reason: 'synthetic' })).status, 200);
  }
});
