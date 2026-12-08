// T-USER-E / T-ROLE-E (Phase 6 M6–M7) over real HTTP on the isolated test stack
// (test PostgreSQL; fake OIDC issuer; a TEST-ONLY in-memory Keycloak admin API on
// the issuer's origin). Never touches a real Keycloak. Verifies against rows:
//   - provisioning (TX1 writes membership, grants, history; R-11a narrow writer), 201 / 202;
//   - the PENDING refusals (R-11a): grant, membership add, deactivate → 409 NOT_ACTIVE, audited;
//   - retry under P-14 and D-12b (username AND email must match);
//   - list / view visibility (P-13 404) and D-18 filtering; AUDITOR none (D-2b);
//   - PATCH under P-14, rule 3, D-20 and If-Match; email saga to Keycloak;
//   - D-8 / D-8a / D-15 over HTTP; role grant / revoke anti-escalation and history;
//   - credential reset (UPDATE_PASSWORD only; 503 without SMTP), identity re-sync;
//   - the bootstrap refusal (D-7b), GET /roles.
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { UserProvisioningService } from '../../src/modules/users/user-provisioning.service';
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
  await ensureTestEnvironment(); // marker check + stubs before anything connects (test-environment.ts)
  fake = await startFakeIssuer();
  fake.kc.enabled = true; // this suite uses the fake Keycloak admin API
  // A synthetic secret for the fake admin API only (never a development credential).
  s = await startApp(testConfig({ OIDC_ISSUER: fake.issuer, HEALTH_STARTUP_GRACE_MS: '0', KC_BACKEND_ADMIN_CLIENT_SECRET: 'fake-admin-secret-for-tests-only' }));
  db = s.app.get(PrismaService).client;
  fx = fixtures(db);
  sa = await fx.persona(['SUPER_ADMIN']);
});
test.after(async () => {
  if (db) await cleanupSyntheticUsers(db); // BL-P5-14
  await s.close(); await fake.close();
});

type Who = { sub: string };
async function call(who: Who, path: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}) {
  const token = await fake.token({ sub: who.sub });
  const r = await fetch(s.url(path), {
    method: init.method ?? 'GET',
    headers: { authorization: `Bearer ${token}`, ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}), ...init.headers },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : undefined, etag: r.headers.get('etag'), requestId: r.headers.get('x-request-id')! };
}
const post = (who: Who, path: string, body: unknown = {}, headers?: Record<string, string>) => call(who, path, { method: 'POST', body, headers });
const auditFor = (requestId: string) => db.auditEvent.findMany({ where: { requestId, action: { not: 'auth.login' } }, orderBy: { id: 'asc' } });
const tag = () => Math.random().toString(16).slice(2, 10);
const newUser = (extra: Record<string, unknown> = {}) => { const t = tag(); return { username: `t-p6u-${t}`, email: `t-p6u-${t}@example.test`, fullName: `Synthetic ${t}`, ...extra }; };
/** Provisions through the API and returns the user with its Keycloak subject as `sub`. */
async function provisioned(by: Who, departmentId: string, roles: string[]) {
  const r = await post(by, '/api/v1/users', newUser({ departmentId, roles }));
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const u = await db.user.findUniqueOrThrow({ where: { id: r.body.id } });
  return { id: u.id, sub: u.keycloakSubject!, username: u.username, email: u.email, rowVersion: u.rowVersion };
}

test('T-USER-E01 provisioning: DA into own department (TX1 membership, grants, history; Keycloak attribute); every refusal audited', async () => {
  const d = await fx.department(); const other = await fx.department();
  const da = await fx.persona(['DEPARTMENT_ADMIN'], [d.id]);
  const body = newUser({ departmentId: d.id, roles: ['INVESTIGATING_OFFICER', 'POLICE_OFFICER'] });
  const r = await post(da, '/api/v1/users', body);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.status, 'ACTIVE');
  assert.equal(r.body.idpSyncPending, false);
  const kcUser = [...fake.kc.users.values()].find((u) => u.username === body.username)!;
  assert.deepEqual(kcUser.attributes.abhilekh_user_id, [r.body.id]);
  assert.deepEqual(kcUser.requiredActions, ['UPDATE_PASSWORD']);
  const m = await db.departmentMembership.findFirstOrThrow({ where: { userId: r.body.id, departmentId: d.id } });
  const h = await db.departmentMembershipHistory.findMany({ where: { membershipId: m.id }, orderBy: { id: 'asc' } });
  assert.deepEqual(h.map((x) => `${x.eventType}/${x.cause}/${x.roleCode ?? '-'}`), ['MEMBERSHIP_CREATED/PROVISIONING/-', 'ROLE_GRANTED/PROVISIONING/INVESTIGATING_OFFICER', 'ROLE_GRANTED/PROVISIONING/POLICE_OFFICER']);
  const a = await auditFor(r.requestId);
  assert.deepEqual(a.map((x) => [x.action, x.outcome, (x.metadata as { stage?: string })?.stage]), [['user.provision', 'SUCCESS', 'REQUESTED'], ['user.provision', 'SUCCESS', 'COMPLETED']]);

  const esc = await post(da, '/api/v1/users', newUser({ departmentId: d.id, roles: ['DEPARTMENT_ADMIN'] }));
  assert.equal(esc.status, 403);
  assert.equal(esc.body.code, 'ROLE_NOT_GRANTABLE');
  assert.deepEqual((await auditFor(esc.requestId)).map((x) => [x.action, x.outcome, x.reasonCode]), [['user.provision', 'DENIED', 'ROLE_NOT_GRANTABLE']]);
  assert.equal((await post(da, '/api/v1/users', newUser({ departmentId: other.id, roles: ['POLICE_OFFICER'] }))).status, 403, 'D-5: own department only');
  assert.equal((await post(da, '/api/v1/users', newUser({ roles: ['AUDITOR'] }))).status, 403, 'D-10: platform-only is SA only');
  assert.equal((await post(da, '/api/v1/users', { ...body, email: `x${body.email}` })).body.code, 'USERNAME_TAKEN');

  const plat = await post(sa, '/api/v1/users', newUser({ roles: ['AUDITOR'] }));
  assert.equal(plat.status, 201, JSON.stringify(plat.body));
  assert.equal(await db.departmentMembership.count({ where: { userId: plat.body.id } }), 0);
  const noDept = await post(sa, '/api/v1/users', newUser({ roles: ['POLICE_OFFICER'] }));
  assert.equal(noDept.status, 422);
  assert.equal(noDept.body.code, 'ROLE_REQUIRES_DEPARTMENT');
  await fx.setDepartmentStatus(other.id, 'INACTIVE');
  assert.equal((await post(sa, '/api/v1/users', newUser({ departmentId: other.id, roles: ['POLICE_OFFICER'] }))).body.code, 'DEPARTMENT_INACTIVE');
  assert.equal((await post(sa, '/api/v1/users', newUser({ departmentId: d.id, roles: [] }))).status, 400);
  assert.equal((await post(sa, '/api/v1/users', newUser({ departmentId: d.id, roles: ['POLICE_OFFICER'], status: 'ACTIVE' }))).status, 400, 'rule 9');
});

test('T-USER-E02 R-11a: a PENDING user (Keycloak down) keeps TX1\'s rows; grant, add membership, end, deactivate → 409 NOT_ACTIVE audited; retry finishes it', async () => {
  const d = await fx.department(); const d2 = await fx.department();
  const da = await fx.persona(['DEPARTMENT_ADMIN'], [d.id]);
  fake.kc.down = true;
  let r;
  try { r = await post(da, '/api/v1/users', newUser({ departmentId: d.id, roles: ['FORENSIC_EXPERT'] })); } finally { fake.kc.down = false; }
  assert.equal(r.status, 202, JSON.stringify(r.body));
  assert.equal(r.body.status, 'PENDING_PROVISIONING');
  const id = r.body.id;
  assert.equal(await db.userRoleAssignment.count({ where: { userId: id, revokedAt: null } }), 1, 'TX1 wrote the grant');

  const g = await post(da, `/api/v1/users/${id}/role-assignments`, { role: 'POLICE_OFFICER', departmentId: d.id });
  assert.equal(g.status, 409);
  assert.equal(g.body.code, 'NOT_ACTIVE');
  assert.deepEqual((await auditFor(g.requestId)).map((x) => [x.action, x.outcome, x.reasonCode]), [['role.assign', 'DENIED', 'NOT_ACTIVE']]);
  assert.equal((await post(sa, `/api/v1/departments/${d2.id}/memberships`, { userId: id })).body.code, 'NOT_ACTIVE');
  const m = await db.departmentMembership.findFirstOrThrow({ where: { userId: id } });
  assert.equal((await post(da, `/api/v1/departments/${d.id}/memberships/${m.id}/end`, { reason: 'x' })).body.code, 'NOT_ACTIVE');
  const grantId = (await db.userRoleAssignment.findFirstOrThrow({ where: { userId: id } })).id;
  assert.equal((await post(da, `/api/v1/users/${id}/role-assignments/${grantId}/revoke`, { reason: 'x' })).body.code, 'NOT_ACTIVE');
  const de = await post(sa, `/api/v1/users/${id}/deactivate`, { reason: 'x' });
  assert.equal(de.status, 409);
  assert.equal(de.body.code, 'NOT_ACTIVE');
  assert.deepEqual((await auditFor(de.requestId)).map((x) => [x.action, x.outcome]), [['user.deactivate', 'DENIED']]);
  assert.equal(await db.userRoleAssignment.count({ where: { userId: id, revokedAt: null } }), 1, 'nothing changed');

  const ok = await post(da, `/api/v1/users/${id}/provisioning/retry`);
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.status, 'ACTIVE');
});

test('T-USER-E03 D-12b: retry links a Keycloak account found by attribute only when username AND email match', async () => {
  const d = await fx.department();
  fake.kc.down = true;
  let r;
  try { r = await post(sa, '/api/v1/users', newUser({ departmentId: d.id, roles: ['PROSECUTOR'] })); } finally { fake.kc.down = false; }
  const u = await db.user.findUniqueOrThrow({ where: { id: r.body.id } });
  // An account carrying this user's id but a different email (e.g. edited in Keycloak).
  // A unique id per run: test rows persist (no delete rights) and keycloak_subject is unique.
  const kcId = randomUUID();
  fake.kc.users.set(kcId, { id: kcId, username: u.username, email: `other-${u.email}`, enabled: true, attributes: { abhilekh_user_id: [u.id] }, requiredActions: [] });
  const bad = await post(sa, `/api/v1/users/${u.id}/provisioning/retry`);
  assert.equal(bad.status, 202);
  assert.equal(bad.body.status, 'PENDING_PROVISIONING');
  const a = await auditFor(bad.requestId);
  assert.deepEqual(a.map((x) => [x.action, x.outcome, x.reasonCode, (x.metadata as { mismatch?: string[] }).mismatch]), [['user.provision_retry', 'FAILURE', 'IDP_IDENTITY_MISMATCH', ['email']]]);
  fake.kc.users.get(kcId)!.email = u.email;
  const good = await post(sa, `/api/v1/users/${u.id}/provisioning/retry`);
  assert.equal(good.status, 200, JSON.stringify(good.body));
  assert.equal((await db.user.findUniqueOrThrow({ where: { id: u.id } })).keycloakSubject, kcId);
  assert.equal((await auditFor(good.requestId)).at(-1)!.metadata && ((await auditFor(good.requestId)).at(-1)!.metadata as { linkedExisting?: boolean }).linkedExisting, true);
});

test('T-USER-E04 visibility: DA sees own-department users only (404 audited otherwise); D-18 filtering; AUDITOR 403', async () => {
  const d1 = await fx.department(); const d2 = await fx.department();
  const da = await fx.persona(['DEPARTMENT_ADMIN'], [d1.id]);
  const both = await fx.persona(['INVESTIGATING_OFFICER'], [d1.id, d2.id]);
  const outsider = await fx.persona(['POLICE_OFFICER'], [d2.id]);

  const list = await call(da, `/api/v1/users?limit=100&departmentId=${d1.id}`);
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.data.map((u: { id: string }) => u.id).sort(), [da.id, both.id].sort());
  // A-2 (D-18, final verification): filtering by a department the DA does not administer is
  // refused like an unknown department (404, audited), so it cannot reveal other memberships.
  const foreign = await call(da, `/api/v1/users?departmentId=${d2.id}`);
  assert.equal(foreign.status, 404);
  assert.equal(foreign.body.code, 'DEPARTMENT_NOT_FOUND');
  assert.deepEqual((await auditFor(foreign.requestId)).map((x) => [x.action, x.outcome, x.reasonCode, x.departmentId]), [['user.read', 'DENIED', 'NOT_VISIBLE', d2.id]]);
  const unknown = await call(da, '/api/v1/users?departmentId=00000000-0000-4000-8000-000000000000');
  assert.deepEqual([unknown.status, unknown.body.code], [404, 'DEPARTMENT_NOT_FOUND'], 'foreign and unknown look the same');
  assert.equal((await call(sa, `/api/v1/users?departmentId=${d2.id}`)).body.page.total, 2, 'a Super Admin may filter by any department');

  // A-1 (D-18): the primary department is shown to a DA only when it is one of the DA's departments.
  await db.user.update({ where: { id: both.id }, data: { primaryDepartmentId: d2.id } });
  const pv = await call(da, `/api/v1/users/${both.id}`);
  assert.equal(pv.body.primaryDepartmentId, null, 'a primary department outside the DA departments is not revealed');
  const pl = await call(da, `/api/v1/users?limit=100&departmentId=${d1.id}`);
  assert.equal(pl.body.data.find((x: { id: string }) => x.id === both.id).primaryDepartmentId, null, 'nor in the list');
  assert.equal((await call(sa, `/api/v1/users/${both.id}`)).body.primaryDepartmentId, d2.id, 'a Super Admin sees it');
  await db.user.update({ where: { id: both.id }, data: { primaryDepartmentId: d1.id } });
  assert.equal((await call(da, `/api/v1/users/${both.id}`)).body.primaryDepartmentId, d1.id, 'an own-department primary is shown');
  // C-1: idpSyncPending is on every user response, reads included.
  assert.equal(pv.body.idpSyncPending, false);
  assert.ok(pl.body.data.every((x: { idpSyncPending?: unknown }) => typeof x.idpSyncPending === 'boolean'));

  const view = await call(da, `/api/v1/users/${both.id}`);
  assert.equal(view.status, 200);
  assert.deepEqual(view.body.memberships.map((m: { departmentId: string }) => m.departmentId), [d1.id], 'D-18');
  assert.deepEqual(view.body.roles.map((g: { departmentId: string }) => g.departmentId), [d1.id]);
  assert.equal((await call(sa, `/api/v1/users/${both.id}`)).body.roles.length, 2);

  const hidden = await call(da, `/api/v1/users/${outsider.id}`);
  assert.equal(hidden.status, 404);
  assert.deepEqual((await auditFor(hidden.requestId)).map((x) => [x.action, x.outcome, x.reasonCode]), [['user.read', 'DENIED', 'NOT_VISIBLE']]);
  assert.equal((await call(da, '/api/v1/users/00000000-0000-4000-8000-000000000000')).status, 404, 'unknown and hidden look the same');
  assert.equal((await call(da, `/api/v1/users/${outsider.id}/role-assignments`)).status, 404);

  const auditor = await fx.persona(['AUDITOR']);
  assert.equal((await call(auditor, '/api/v1/users')).status, 403);
  assert.equal((await call(both, '/api/v1/users')).status, 403, 'operational roles have no user:read');
  assert.equal((await call(sa, '/api/v1/users?sort=email')).body.code, 'INVALID_SORT');
});

test('T-USER-E05 PATCH: If-Match; P-14 CROSS_DEPARTMENT_USER; rule 3; D-20 primary department SA only; email saga; EMAIL_TAKEN', async () => {
  const d1 = await fx.department(); const d2 = await fx.department();
  const da = await fx.persona(['DEPARTMENT_ADMIN'], [d1.id]);
  const io = await provisioned(da, d1.id, ['INVESTIGATING_OFFICER']);
  const path = `/api/v1/users/${io.id}`;
  assert.equal((await call(da, path, { method: 'PATCH', body: { fullName: 'Renamed' } })).status, 428);
  assert.equal((await call(da, path, { method: 'PATCH', body: { fullName: 'Renamed' }, headers: { 'if-match': '"99"' } })).status, 412);
  const newEmail = `moved-${io.email}`;
  const ok = await call(da, path, { method: 'PATCH', body: { fullName: 'Renamed', email: newEmail }, headers: { 'if-match': `"${io.rowVersion}"` } });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.email, newEmail);
  assert.equal(ok.body.idpSyncPending, false);
  assert.equal(fake.kc.users.get(io.sub)!.email, newEmail, 'email pushed to Keycloak');
  assert.deepEqual((await auditFor(ok.requestId)).map((x) => [x.action, x.outcome, JSON.stringify((x.metadata as { fields: string[] }).fields)]), [['user.update', 'SUCCESS', '["email","fullName"]']]);

  const prim = await call(da, path, { method: 'PATCH', body: { primaryDepartmentId: d1.id }, headers: { 'if-match': ok.etag! } });
  assert.equal(prim.status, 403);
  assert.equal(prim.body.code, 'PERMISSION_DENIED');
  assert.equal((await call(sa, path, { method: 'PATCH', body: { primaryDepartmentId: d2.id }, headers: { 'if-match': ok.etag! } })).body.code, 'NOT_A_MEMBER');
  const setP = await call(sa, path, { method: 'PATCH', body: { primaryDepartmentId: d1.id }, headers: { 'if-match': ok.etag! } });
  assert.equal(setP.status, 200);
  assert.equal(setP.body.primaryDepartmentId, d1.id);

  await fx.member(io.id, d2.id);
  const cross = await call(da, path, { method: 'PATCH', body: { fullName: 'x' }, headers: { 'if-match': setP.etag! } });
  assert.equal(cross.status, 403);
  assert.equal(cross.body.code, 'CROSS_DEPARTMENT_USER');
  assert.deepEqual((await auditFor(cross.requestId)).map((x) => [x.action, x.outcome, x.reasonCode]), [['user.update', 'DENIED', 'CROSS_DEPARTMENT_USER']]);

  const da2 = await fx.persona(['DEPARTMENT_ADMIN'], [d1.id]);
  const v = (await db.user.findUniqueOrThrow({ where: { id: da2.id } })).rowVersion;
  assert.equal((await call(da, `/api/v1/users/${da2.id}`, { method: 'PATCH', body: { fullName: 'x' }, headers: { 'if-match': `"${v}"` } })).body.code, 'TARGET_IS_ADMINISTRATOR');
  const other = await provisioned(sa, d1.id, ['POLICE_OFFICER']);
  const ov = (await db.user.findUniqueOrThrow({ where: { id: other.id } })).rowVersion;
  assert.equal((await call(sa, `/api/v1/users/${other.id}`, { method: 'PATCH', body: { email: newEmail }, headers: { 'if-match': `"${ov}"` } })).body.code, 'EMAIL_TAKEN');
  assert.equal((await call(sa, `/api/v1/users/${other.id}`, { method: 'PATCH', body: { status: 'DEACTIVATED' }, headers: { 'if-match': `"${ov}"` } })).status, 400);
});

test('T-USER-E06 D-8 / D-8a / D-15 over HTTP: SA only, never oneself; Keycloak disabled and logged out; reactivation restores nothing', async () => {
  const d = await fx.department();
  const da = await fx.persona(['DEPARTMENT_ADMIN'], [d.id]);
  const u = await provisioned(sa, d.id, ['POLICE_OFFICER']);
  const byDa = await post(da, `/api/v1/users/${u.id}/deactivate`, { reason: 'x' });
  assert.equal(byDa.status, 403);
  assert.deepEqual((await auditFor(byDa.requestId)).map((x) => [x.action, x.outcome]), [['user.deactivate', 'DENIED']]);
  const self = await post(sa, `/api/v1/users/${sa.id}/deactivate`, { reason: 'x' });
  assert.equal(self.status, 403);
  assert.equal(self.body.code, 'SELF_MODIFICATION_FORBIDDEN');
  assert.deepEqual((await auditFor(self.requestId)).map((x) => [x.action, x.outcome, x.reasonCode]), [['user.deactivate', 'DENIED', 'SELF_MODIFICATION_FORBIDDEN']]);
  assert.equal((await post(sa, `/api/v1/users/${u.id}/deactivate`, {})).status, 400, 'reason required');

  const off = await post(sa, `/api/v1/users/${u.id}/deactivate`, { reason: 'retired' });
  assert.equal(off.status, 200, JSON.stringify(off.body));
  assert.equal(off.body.status, 'DEACTIVATED');
  assert.equal(off.body.membershipsEnded, 1);
  assert.equal(off.body.rolesRevoked, 1);
  assert.equal(off.body.idpSyncPending, false);
  assert.equal(fake.kc.users.get(u.sub)!.enabled, false);
  assert.ok(fake.kc.logouts.includes(u.sub));
  assert.equal((await post(sa, `/api/v1/users/${u.id}/deactivate`, { reason: 'again' })).body.code, 'ALREADY_DEACTIVATED');
  assert.equal((await call(da, `/api/v1/users/${u.id}`)).status, 404, 'a DEACTIVATED user has no membership a DA can see');

  assert.equal((await post(da, `/api/v1/users/${u.id}/activate`, { reason: 'x' })).status, 403);
  const on = await post(sa, `/api/v1/users/${u.id}/activate`, { reason: 'back' });
  assert.equal(on.status, 200);
  assert.equal(fake.kc.users.get(u.sub)!.enabled, true);
  assert.equal(await db.userRoleAssignment.count({ where: { userId: u.id, revokedAt: null } }), 0, 'D-15: nothing restored');
  assert.equal((await post(sa, `/api/v1/users/${u.id}/activate`, { reason: 'again' })).body.code, 'ALREADY_ACTIVE');
});

test('T-ROLE-E01 grant / revoke: DA operational roles in own department to members; anti-escalation; history; audit before/after', async () => {
  const d = await fx.department(); const d2 = await fx.department();
  const da = await fx.persona(['DEPARTMENT_ADMIN'], [d.id]);
  const u = await provisioned(da, d.id, ['POLICE_OFFICER']);
  const path = `/api/v1/users/${u.id}/role-assignments`;
  const g = await post(da, path, { role: 'PROSECUTOR', departmentId: d.id });
  assert.equal(g.status, 201, JSON.stringify(g.body));
  assert.equal(g.body.grantedBy, da.id, 'rule 9: from the token, never the body');
  const a = await auditFor(g.requestId);
  assert.equal(a.length, 1);
  assert.deepEqual((a[0].metadata as { rolesAfter: string[] }).rolesAfter, [`POLICE_OFFICER@${d.id}`, `PROSECUTOR@${d.id}`]);
  const m = await db.departmentMembership.findFirstOrThrow({ where: { userId: u.id, departmentId: d.id } });
  const last = (await db.departmentMembershipHistory.findMany({ where: { membershipId: m.id }, orderBy: { id: 'desc' }, take: 1 }))[0];
  assert.deepEqual([last.eventType, last.cause, last.roleCode, last.actorUserId], ['ROLE_GRANTED', 'MANUAL', 'PROSECUTOR', da.id]);

  const dup = await post(da, path, { role: 'PROSECUTOR', departmentId: d.id });
  assert.equal(dup.status, 409);
  assert.equal(dup.body.code, 'ROLE_ALREADY_ACTIVE');
  // A state conflict writes no audit row (decision 2026-12-07, final verification).
  assert.deepEqual(await auditFor(dup.requestId), []);
  assert.equal((await post(da, path, { role: 'DEPARTMENT_ADMIN', departmentId: d.id })).body.code, 'ROLE_NOT_GRANTABLE');
  assert.equal((await post(da, path, { role: 'AUDITOR', departmentId: null })).body.code, 'ROLE_NOT_GRANTABLE');
  assert.equal((await post(da, `/api/v1/users/${da.id}/role-assignments`, { role: 'PROSECUTOR', departmentId: d.id })).body.code, 'SELF_MODIFICATION_FORBIDDEN');
  assert.equal((await post(sa, path, { role: 'PROSECUTOR', departmentId: d2.id })).body.code, 'NOT_A_MEMBER');
  assert.equal((await post(sa, path, { role: 'PROSECUTOR' })).status, 400, 'department role needs departmentId');
  assert.equal((await post(sa, path, { role: 'AUDITOR', departmentId: d.id })).status, 400, 'platform role must have null departmentId');
  assert.equal((await post(sa, path, { role: 'AUDITOR', departmentId: null })).status, 201);
  assert.equal((await post(da, path, { role: 'COURT_AUTHORITY', departmentId: d.id })).body.code, 'TARGET_IS_ADMINISTRATOR', 'rule 3: the target now holds AUDITOR');

  const rv = `${path}/${g.body.id}/revoke`;
  assert.equal((await post(sa, rv, {})).status, 400, 'reason mandatory');
  const r = await post(sa, rv, { reason: 'reassigned' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.revokeCause, 'MANUAL');
  const revokedAgain = await post(sa, rv, { reason: 'again' });
  assert.equal(revokedAgain.status, 409);
  assert.equal(revokedAgain.body.code, 'ALREADY_REVOKED');
  // A state conflict writes no audit row (decision 2026-12-08, final verification).
  assert.deepEqual(await auditFor(revokedAgain.requestId), []);
  const hist = await call(sa, path);
  assert.ok(hist.body.some((x: { id: string; revokedAt: string | null }) => x.id === g.body.id && x.revokedAt), 'historical grants are listed');
  const daView = await call(da, path);
  assert.ok(daView.body.every((x: { departmentId: string | null }) => x.departmentId === d.id), 'D-18: DA sees own-department grants only');
});

test('T-ROLE-E02 Super Admin role: SA grants and revokes another SA (not the last); the revoke takes the lock', async () => {
  const other = await fx.persona(['POLICE_OFFICER'], [(await fx.department()).id]);
  const g = await post(sa, `/api/v1/users/${other.id}/role-assignments`, { role: 'SUPER_ADMIN', departmentId: null });
  assert.equal(g.status, 201, JSON.stringify(g.body));
  const r = await post(sa, `/api/v1/users/${other.id}/role-assignments/${g.body.id}/revoke`, { reason: 'temporary' });
  assert.equal(r.status, 200);
  const selfSa = await db.userRoleAssignment.findFirstOrThrow({ where: { userId: sa.id, roleCode: 'SUPER_ADMIN', revokedAt: null } });
  assert.equal((await post(sa, `/api/v1/users/${sa.id}/role-assignments/${selfSa.id}/revoke`, { reason: 'x' })).body.code, 'SELF_MODIFICATION_FORBIDDEN');
});

test('T-USER-E07 credential reset: UPDATE_PASSWORD only; no SMTP → 503 CREDENTIAL_EMAIL_UNAVAILABLE audited FAILURE; identity re-sync', async () => {
  const d = await fx.department();
  const da = await fx.persona(['DEPARTMENT_ADMIN'], [d.id]);
  const u = await provisioned(da, d.id, ['POLICE_OFFICER']);
  fake.kc.smtp = false;
  const no = await post(da, `/api/v1/users/${u.id}/credential-reset`);
  assert.equal(no.status, 503);
  assert.equal(no.body.code, 'CREDENTIAL_EMAIL_UNAVAILABLE');
  assert.deepEqual((await auditFor(no.requestId)).map((x) => [x.action, x.outcome, x.reasonCode]), [['user.credential_reset', 'FAILURE', 'CREDENTIAL_EMAIL_UNAVAILABLE']]);
  fake.kc.smtp = true;
  try {
    const yes = await post(da, `/api/v1/users/${u.id}/credential-reset`);
    assert.equal(yes.status, 202, JSON.stringify(yes.body));
    assert.deepEqual(fake.kc.emails.at(-1), { userId: u.sub, actions: ['UPDATE_PASSWORD'] });
  } finally { fake.kc.smtp = false; }

  fake.kc.users.get(u.sub)!.enabled = false; // drifted in Keycloak
  const sync = await post(da, `/api/v1/users/${u.id}/identity-sync`);
  assert.equal(sync.status, 200, JSON.stringify(sync.body));
  assert.equal(fake.kc.users.get(u.sub)!.enabled, true);
  assert.deepEqual((await auditFor(sync.requestId)).map((x) => [x.action, x.outcome]), [['user.idp_sync', 'SUCCESS']]);

  const outsider = await fx.persona(['POLICE_OFFICER'], [(await fx.department()).id]);
  assert.equal((await post(da, `/api/v1/users/${outsider.id}/credential-reset`)).status, 404, 'P-13');
});

test('T-USER-E08 bootstrap (D-7b): refused while an ACTIVE Super Admin exists, audited DENIED, nothing written', async () => {
  const users = s.app.get(UserProvisioningService);
  const t = tag();
  await assert.rejects(
    users.bootstrapSuperAdmin({ username: `t-p6b-${t}`, email: `t-p6b-${t}@example.test`, fullName: 'Bootstrap attempt' }, { type: 'SYSTEM', username: 'cli' }),
    (e: { code: string }) => e.code === 'SUPER_ADMIN_EXISTS',
  );
  assert.equal(await db.user.count({ where: { username: `t-p6b-${t}` } }), 0);
  const denied = await db.auditEvent.findFirst({ where: { action: 'system.bootstrap_super_admin', outcome: 'DENIED', reasonCode: 'SUPER_ADMIN_EXISTS' }, orderBy: { id: 'desc' } });
  assert.equal((denied?.metadata as { username?: string })?.username, `t-p6b-${t}`);
  assert.equal(denied?.actorType, 'SYSTEM');
});

test('T-USER-E09 GET /roles: every ACTIVE user, eight roles with scope', async () => {
  const io = await fx.persona(['INVESTIGATING_OFFICER'], [(await fx.department()).id]);
  const r = await call(io, '/api/v1/roles');
  assert.equal(r.status, 200);
  assert.equal(r.body.data.length, 8);
  assert.deepEqual(r.body.data.find((x: { code: string }) => x.code === 'DEPARTMENT_ADMIN'), { code: 'DEPARTMENT_ADMIN', scope: 'DEPARTMENT' });
});
