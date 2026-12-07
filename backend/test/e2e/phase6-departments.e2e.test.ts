// T-DEPT-E (Phase 6 M5) over real HTTP on the isolated test stack (test
// PostgreSQL; fake OIDC issuer). Departments, memberships, history and D-15
// account deactivation, verified against database rows:
//   - create / update (If-Match 428 / 412) / deactivate / reactivate: SA only;
//   - list and view: SA all (full), DA own (full), operational own (code and name), AUDITOR 403;
//   - add existing (SA only, D-5) and reinstatement (D-5a: no role restored);
//   - end (reason mandatory, D-8): that department's roles only, history rows, primary cleared;
//   - an INACTIVE department refuses new memberships (G-3) and stops DA powers there (D-3);
//   - D-15: deactivation ends every membership and revokes every grant; reactivation restores nothing;
//   - the last-Super-Admin check and concurrent deactivations serialise on the lock.
import test from 'node:test';
import assert from 'node:assert/strict';
import { UserProvisioningService } from '../../src/modules/users/user-provisioning.service';
import { PrismaService } from '../../src/platform/database/prisma.service';
import type { OperationActor } from '../../src/security/auth/operation-actor';
import { takeSuperAdminLock, wouldRemoveLastSuperAdmin } from '../../src/security/authorization/super-admin-lock';
import { startFakeIssuer, type FakeIssuer } from '../support/fake-issuer';
import { fixtures, type FxUser } from '../support/fixtures';
import { startApp, testConfig, type RunningApp } from '../support/test-app';

let fake: FakeIssuer;
let s: RunningApp;
let db: PrismaService['client'];
let fx: ReturnType<typeof fixtures>;
let sa: FxUser;
const SYSTEM: OperationActor = { type: 'SYSTEM', username: 'test' };

test.before(async () => {
  fake = await startFakeIssuer();
  s = await startApp(testConfig({ OIDC_ISSUER: fake.issuer, HEALTH_STARTUP_GRACE_MS: '0' }));
  db = s.app.get(PrismaService).client;
  fx = fixtures(db);
  sa = await fx.persona(['SUPER_ADMIN']);
});
test.after(async () => { await s.close(); await fake.close(); });

async function call(who: FxUser, path: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}) {
  const token = await fake.token({ sub: who.sub });
  const r = await fetch(s.url(path), {
    method: init.method ?? 'GET',
    headers: { authorization: `Bearer ${token}`, ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}), ...init.headers },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : undefined, etag: r.headers.get('etag'), requestId: r.headers.get('x-request-id')! };
}
const auditFor = (requestId: string) => db.auditEvent.findMany({ where: { requestId, action: { not: 'auth.login' } }, orderBy: { id: 'asc' } });
const history = (membershipId: string) => db.departmentMembershipHistory.findMany({ where: { membershipId }, orderBy: { id: 'asc' } });
const uniq = () => Math.random().toString(16).slice(2, 10).toUpperCase();

test('T-DEPT-E01 create: SA 201 + ETag + audit; duplicate code / name (any case) 409; DA 403 audited; bad body 400', async () => {
  const code = `C${uniq()}`;
  const r = await call(sa, '/api/v1/departments', { method: 'POST', body: { code, name: `Cyber ${code}`, description: 'synthetic' } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.etag, '"1"');
  assert.equal(r.body.status, 'ACTIVE');
  const a = await auditFor(r.requestId);
  assert.deepEqual(a.map((x) => [x.action, x.outcome, x.departmentId]), [['department.create', 'SUCCESS', r.body.id]]);

  assert.equal((await call(sa, '/api/v1/departments', { method: 'POST', body: { code, name: `Other ${code}` } })).body.code, 'DEPARTMENT_CODE_TAKEN');
  const dupName = await call(sa, '/api/v1/departments', { method: 'POST', body: { code: `D${uniq()}`, name: `CYBER ${code}`.toLowerCase() } });
  assert.equal(dupName.status, 409);
  assert.equal(dupName.body.code, 'DEPARTMENT_NAME_TAKEN');

  const d = await fx.department();
  const da = await fx.persona(['DEPARTMENT_ADMIN'], [d.id]);
  const denied = await call(da, '/api/v1/departments', { method: 'POST', body: { code: `E${uniq()}`, name: 'x' } });
  assert.equal(denied.status, 403);
  assert.deepEqual((await auditFor(denied.requestId)).map((x) => [x.action, x.outcome]), [['department.create', 'DENIED']]);

  assert.equal((await call(sa, '/api/v1/departments', { method: 'POST', body: { code: 'lower', name: 'x' } })).status, 400);
  assert.equal((await call(sa, '/api/v1/departments', { method: 'POST', body: { code: `F${uniq()}`, name: 'x', status: 'INACTIVE' } })).status, 400, 'server-controlled field');
});

test('T-DEPT-E02 update: If-Match missing 428, stale 412, current 200 with new ETag; code is immutable', async () => {
  const d = await fx.department();
  const path = `/api/v1/departments/${d.id}`;
  const got = await call(sa, path);
  assert.equal(got.status, 200);
  assert.equal(got.etag, '"1"');
  assert.equal((await call(sa, path, { method: 'PATCH', body: { name: `${d.name} renamed` } })).status, 428);
  assert.equal((await call(sa, path, { method: 'PATCH', body: { name: `${d.name} renamed` }, headers: { 'if-match': '"9"' } })).status, 412);
  const ok = await call(sa, path, { method: 'PATCH', body: { name: `${d.name} renamed` }, headers: { 'if-match': got.etag! } });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.etag, '"2"');
  assert.equal(ok.body.name, `${d.name} renamed`);
  assert.equal((await call(sa, path, { method: 'PATCH', body: { code: 'NEWCODE' }, headers: { 'if-match': '"2"' } })).status, 400);
  const a = await auditFor(ok.requestId);
  assert.deepEqual(a.map((x) => [x.action, x.outcome]), [['department.update', 'SUCCESS']]);
});

test('T-DEPT-E03 visibility: SA all (full), DA own (full), operational own (code + name only), AUDITOR 403, other department 404', async () => {
  const d1 = await fx.department(); const d2 = await fx.department();
  const da = await fx.persona(['DEPARTMENT_ADMIN'], [d1.id]);
  const io = await fx.persona(['INVESTIGATING_OFFICER'], [d1.id]);
  const auditor = await fx.persona(['AUDITOR']);

  const daList = await call(da, '/api/v1/departments?limit=100');
  assert.equal(daList.status, 200);
  assert.deepEqual(daList.body.data.map((x: { id: string }) => x.id), [d1.id]);
  assert.ok('rowVersion' in daList.body.data[0], 'DA sees the full view of its department');

  const ioList = await call(io, '/api/v1/departments');
  assert.deepEqual(ioList.body.data, [{ id: d1.id, code: d1.code, name: d1.name }], 'operational roles see code and name only');
  assert.equal(ioList.body.page.total, 1);

  const other = await call(da, `/api/v1/departments/${d2.id}`);
  assert.equal(other.status, 404);
  assert.deepEqual((await auditFor(other.requestId)).map((x) => [x.action, x.outcome, x.reasonCode]), [['department.read', 'DENIED', 'NOT_VISIBLE']]);

  const aud = await call(auditor, '/api/v1/departments');
  assert.equal(aud.status, 403, 'AUDITOR has no department access (D-2b)');
  assert.equal((await call(sa, `/api/v1/departments?q=${d2.code}`)).body.page.total, 1);
  assert.equal((await call(sa, '/api/v1/departments?sort=password')).body.code, 'INVALID_SORT');
  assert.equal((await call(sa, '/api/v1/departments?limit=101')).status, 400);

  assert.equal((await call(io, `/api/v1/departments/${d1.id}/memberships`)).status, 403, 'members list needs department.member:read');
  const members = await call(da, `/api/v1/departments/${d1.id}/memberships`);
  assert.equal(members.status, 200);
  assert.equal(members.body.page.total, 2);
});

test('T-DEPT-E04 add existing (SA only), duplicate 409, PENDING / DEACTIVATED user 409, INACTIVE department 409, DA 403', async () => {
  const d = await fx.department();
  const u = await fx.user();
  const path = `/api/v1/departments/${d.id}/memberships`;
  const r = await call(sa, path, { method: 'POST', body: { userId: u.id } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.status, 'ACTIVE');
  assert.deepEqual((await history(r.body.id)).map((h) => [h.eventType, h.cause, h.actorType, h.actorUserId]), [['MEMBERSHIP_CREATED', 'MANUAL', 'USER', sa.id]]);

  const again = await call(sa, path, { method: 'POST', body: { userId: u.id } });
  assert.equal(again.status, 409);
  assert.equal(again.body.code, 'MEMBERSHIP_ALREADY_ACTIVE');
  assert.deepEqual((await auditFor(again.requestId)).map((x) => [x.action, x.outcome, x.reasonCode]), [['department.membership_add', 'DENIED', 'MEMBERSHIP_ALREADY_ACTIVE']]);

  const pending = await fx.user('PENDING_PROVISIONING');
  assert.equal((await call(sa, path, { method: 'POST', body: { userId: pending.id } })).body.code, 'NOT_ACTIVE');
  const gone = await fx.user('DEACTIVATED');
  assert.equal((await call(sa, path, { method: 'POST', body: { userId: gone.id } })).body.code, 'USER_NOT_ACTIVE');

  const da = await fx.persona(['DEPARTMENT_ADMIN'], [d.id]);
  assert.equal((await call(da, path, { method: 'POST', body: { userId: (await fx.user()).id } })).status, 403, 'D-5: only a Super Admin adds existing users');

  const inactive = await fx.department();
  await fx.setDepartmentStatus(inactive.id, 'INACTIVE');
  const ri = await call(sa, `/api/v1/departments/${inactive.id}/memberships`, { method: 'POST', body: { userId: u.id } });
  assert.equal(ri.status, 409);
  assert.equal(ri.body.code, 'DEPARTMENT_INACTIVE');
  assert.equal((await call(sa, path, { method: 'POST', body: { userId: '00000000-0000-4000-8000-000000000000' } })).status, 404);
});

test('T-DEPT-E05 end (DA): reason mandatory; that department\'s roles revoked with history; primary cleared; other memberships untouched; D-5a reinstatement restores no role', async () => {
  const d1 = await fx.department(); const d2 = await fx.department();
  const da = await fx.persona(['DEPARTMENT_ADMIN'], [d1.id]);
  const u = await fx.user();
  const m1 = await fx.member(u.id, d1.id); const m2 = await fx.member(u.id, d2.id);
  await fx.grant(u.id, 'INVESTIGATING_OFFICER', d1.id); await fx.grant(u.id, 'POLICE_OFFICER', d1.id);
  const keep = await fx.grant(u.id, 'PROSECUTOR', d2.id);
  await db.user.update({ where: { id: u.id }, data: { primaryDepartmentId: d1.id } });
  const path = `/api/v1/departments/${d1.id}/memberships/${m1}/end`;

  assert.equal((await call(da, path, { method: 'POST', body: {} })).status, 400, 'D-8: reason is mandatory');
  assert.equal((await call(da, path, { method: 'POST', body: { reason: '   ' } })).status, 400);
  const r = await call(da, path, { method: 'POST', body: { reason: 'transferred' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.rolesRevoked, 2);
  assert.equal(r.body.primaryCleared, true);
  assert.equal(r.body.membership.status, 'ENDED');
  assert.equal(r.body.membership.endCause, 'MANUAL');

  const h = await history(m1);
  assert.deepEqual(h.map((x) => [x.eventType, x.cause, x.reason]).sort(), [
    ['MEMBERSHIP_ENDED', 'MANUAL', 'transferred'], ['ROLE_REVOKED', 'MEMBERSHIP_ENDED', 'transferred'], ['ROLE_REVOKED', 'MEMBERSHIP_ENDED', 'transferred'],
  ].sort());
  const after = await db.user.findUniqueOrThrow({ where: { id: u.id }, include: { roleAssignments: { where: { revokedAt: null } } } });
  assert.equal(after.status, 'ACTIVE', 'ending a membership never changes the account status');
  assert.equal(after.primaryDepartmentId, null);
  assert.deepEqual(after.roleAssignments.map((g) => g.id), [keep]);
  assert.equal((await db.departmentMembership.findUniqueOrThrow({ where: { id: m2 } })).status, 'ACTIVE');
  const a = await auditFor(r.requestId);
  assert.deepEqual(a.map((x) => x.action).sort(), ['department.membership_end', 'role.revoke', 'role.revoke']);

  assert.equal((await call(da, path, { method: 'POST', body: { reason: 'again' } })).body.code, 'MEMBERSHIP_NOT_ACTIVE');
  assert.equal((await call(da, `/api/v1/departments/${d2.id}/memberships/${m2}/end`, { method: 'POST', body: { reason: 'x' } })).status, 404, 'DA of d1 cannot act in d2');
  assert.equal((await call(da, `/api/v1/departments/${d1.id}/memberships/${m2}/end`, { method: 'POST', body: { reason: 'x' } })).status, 404, 'membership must belong to the URL department');

  // D-5a: reinstatement reuses the row, restores no role.
  const re = await call(sa, `/api/v1/departments/${d1.id}/memberships`, { method: 'POST', body: { userId: u.id } });
  assert.equal(re.status, 200, JSON.stringify(re.body));
  assert.equal(re.body.id, m1);
  assert.deepEqual(re.body.roles, []);
  assert.equal(re.body.endReason, null);
  assert.equal((await history(m1)).at(-1)!.eventType, 'MEMBERSHIP_REINSTATED');
});

test('T-DEPT-E06 R-11a / rule 3: a DA cannot end another administrator\'s membership, nor their own', async () => {
  const d = await fx.department();
  const da1 = await fx.persona(['DEPARTMENT_ADMIN'], [d.id]);
  const da2 = await fx.persona(['DEPARTMENT_ADMIN'], [d.id]);
  const m2 = (await db.departmentMembership.findFirstOrThrow({ where: { userId: da2.id, departmentId: d.id } })).id;
  const m1 = (await db.departmentMembership.findFirstOrThrow({ where: { userId: da1.id, departmentId: d.id } })).id;
  const r = await call(da1, `/api/v1/departments/${d.id}/memberships/${m2}/end`, { method: 'POST', body: { reason: 'x' } });
  assert.equal(r.status, 403);
  assert.equal(r.body.code, 'TARGET_IS_ADMINISTRATOR');
  assert.deepEqual((await auditFor(r.requestId)).map((x) => [x.action, x.outcome]), [['department.membership_end', 'DENIED']]);
  assert.equal((await call(da1, `/api/v1/departments/${d.id}/memberships/${m1}/end`, { method: 'POST', body: { reason: 'x' } })).status, 403, 'not oneself');
  const bySa = await call(sa, `/api/v1/departments/${d.id}/memberships/${m2}/end`, { method: 'POST', body: { reason: 'restructure' } });
  assert.equal(bySa.status, 200);
});

test('T-DEPT-E07 department deactivation (SA): keeps memberships and grants; DA powers stop there; reactivation restores them; reason required', async () => {
  const d = await fx.department();
  const da = await fx.persona(['DEPARTMENT_ADMIN'], [d.id]);
  const u = await fx.user(); const m = await fx.member(u.id, d.id);
  assert.equal((await call(da, `/api/v1/departments/${d.id}/deactivate`, { method: 'POST', body: { reason: 'x' } })).status, 403);
  assert.equal((await call(sa, `/api/v1/departments/${d.id}/deactivate`, { method: 'POST', body: {} })).status, 400);
  const off = await call(sa, `/api/v1/departments/${d.id}/deactivate`, { method: 'POST', body: { reason: 'merged' } });
  assert.equal(off.status, 200, JSON.stringify(off.body));
  assert.equal(off.body.status, 'INACTIVE');
  assert.equal((await call(sa, `/api/v1/departments/${d.id}/deactivate`, { method: 'POST', body: { reason: 'again' } })).body.code, 'ALREADY_INACTIVE');
  assert.equal((await db.departmentMembership.findUniqueOrThrow({ where: { id: m } })).status, 'ACTIVE', '§6.5: memberships kept');
  assert.equal((await db.userRoleAssignment.count({ where: { userId: da.id, departmentId: d.id, revokedAt: null } })), 1, '§6.5: grants kept');
  assert.equal((await call(da, `/api/v1/departments/${d.id}/memberships/${m}/end`, { method: 'POST', body: { reason: 'x' } })).status, 403, 'D-3: read-only in an INACTIVE department');
  const on = await call(sa, `/api/v1/departments/${d.id}/reactivate`, { method: 'POST', body: { reason: 'split again' } });
  assert.equal(on.status, 200);
  assert.deepEqual((await auditFor(on.requestId)).map((x) => [x.action, x.outcome]), [['department.reactivate', 'SUCCESS']]);
  assert.equal((await call(da, `/api/v1/departments/${d.id}/memberships`)).status, 200, 'DA powers return with the department');
});

test('T-DEPT-E08 D-15: deactivation ends every membership and revokes every grant (history, audit, sessions); reactivation restores nothing', async () => {
  const d1 = await fx.department(); const d2 = await fx.department();
  const u = await fx.persona(['INVESTIGATING_OFFICER'], [d1.id, d2.id]);
  await fx.grant(u.id, 'AUDITOR');
  await fx.setDepartmentStatus(d2.id, 'INACTIVE'); // an INACTIVE department's membership ends too
  await db.user.update({ where: { id: u.id }, data: { primaryDepartmentId: d1.id } });
  assert.equal((await call(u, '/api/v1/me')).status, 200); // records a session

  const users = s.app.get(UserProvisioningService);
  const r = await users.deactivate(u.id, 'left the service', SYSTEM);
  assert.equal(r.user.status, 'DEACTIVATED');
  assert.equal(r.membershipsEnded, 2);
  assert.equal(r.rolesRevoked, 3);
  const after = await db.user.findUniqueOrThrow({ where: { id: u.id } });
  assert.equal(after.primaryDepartmentId, null);
  assert.equal(await db.userRoleAssignment.count({ where: { userId: u.id, revokedAt: null } }), 0);
  assert.equal(await db.departmentMembership.count({ where: { userId: u.id, status: 'ACTIVE' } }), 0);
  const ms = await db.departmentMembership.findMany({ where: { userId: u.id } });
  assert.ok(ms.every((m) => m.endCause === 'USER_DEACTIVATED' && m.endReason === 'left the service'));
  const h = await db.departmentMembershipHistory.findMany({ where: { membershipId: { in: ms.map((m) => m.id) } } });
  assert.deepEqual(h.map((x) => `${x.eventType}/${x.cause}/${x.actorType}`).sort(), [
    'MEMBERSHIP_ENDED/USER_DEACTIVATED/SYSTEM', 'MEMBERSHIP_ENDED/USER_DEACTIVATED/SYSTEM',
    'ROLE_REVOKED/USER_DEACTIVATED/SYSTEM', 'ROLE_REVOKED/USER_DEACTIVATED/SYSTEM',
  ]);
  assert.equal(await db.authSession.count({ where: { userId: u.id, endedAt: null } }), 0);
  const blocked = await call(u, '/api/v1/me');
  assert.equal(blocked.status, 403, 'blocked on the next request (actor-resolver: non-ACTIVE user)');
  assert.equal(blocked.body.code, 'USER_NOT_ACTIVE');

  await users.activate(u.id, 'returned', SYSTEM);
  const back = await call(u, '/api/v1/me');
  assert.equal(back.status, 200);
  assert.deepEqual(back.body.roles, []);
  assert.deepEqual(back.body.memberships, []);
  assert.equal(await db.departmentMembership.count({ where: { userId: u.id, status: 'ACTIVE' } }), 0, 'D-15: nothing restored');
});

test('T-DEPT-E09 last Super Admin: the check runs under the lock; concurrent deactivations of two SAs serialise without deadlock', async () => {
  const a = await fx.persona(['SUPER_ADMIN']); const b = await fx.persona(['SUPER_ADMIN']);
  // With several active SAs, removing one is not the last; the helper sees the committed set.
  await db.$transaction(async (tx) => {
    await takeSuperAdminLock(tx);
    assert.equal(await wouldRemoveLastSuperAdmin(tx, a.id), false);
    const plain = await fx.user();
    assert.equal(await wouldRemoveLastSuperAdmin(tx, plain.id), false, 'not an SA: never the last');
  });
  const users = s.app.get(UserProvisioningService);
  const [ra, rb] = await Promise.all([users.deactivate(a.id, 'x', SYSTEM), users.deactivate(b.id, 'y', SYSTEM)]);
  assert.equal(ra.user.status, 'DEACTIVATED');
  assert.equal(rb.user.status, 'DEACTIVATED');
  assert.equal(await db.userRoleAssignment.count({ where: { userId: { in: [a.id, b.id] }, revokedAt: null } }), 0);
  // The 409 LAST_SUPER_ADMIN path itself needs a database holding exactly one active SA:
  // see T-ROLE-E (M6), which proves it inside a rolled-back transaction.
});
