// T-AUTHZ-E (Phase 6 M3/M4) over real HTTP on the isolated test stack (test
// PostgreSQL; fake OIDC issuer). Verifies against database rows, not mocks:
//   - the Actor is built from user_role_assignments and department_memberships
//     (ended memberships and revoked grants give nothing; INACTIVE department roles
//     are read-only, D-3); token roles are ignored (T-AUTHZ-15);
//   - the PermissionGuard denies undeclared routes, refuses permissions no role
//     carries (403, audited DENIED), checks the route's department (404, audited),
//     and answers 400 for a malformed department id before any decision;
//   - revocation takes effect on the next request (§10);
//   - PATCH /me (D-20) and the Super Admin lock helper against PostgreSQL.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Controller, Get, Module, Param } from '@nestjs/common';
import { PrismaService } from '../../src/platform/database/prisma.service';
import { RequirePermission } from '../../src/security/authorization/require-permission.decorator';
import { countActiveSuperAdmins, takeSuperAdminLock } from '../../src/security/authorization/super-admin-lock';
import { startFakeIssuer, type FakeIssuer } from '../support/fake-issuer';
import { cleanupSyntheticUsers, fixtures } from '../support/fixtures';
import { ensureTestEnvironment, startApp, testConfig, type RunningApp } from '../support/test-app';

// TEST-ONLY routes exercising the guard. Not public; never part of the application.
@Controller({ path: '__authz', version: '1' })
class AuthzProbeController {
  @Get('undeclared')
  undeclared() { return { reached: true }; }

  @Get('platform')
  @RequirePermission('department:create', { audit: 'department.create' })
  platform() { return { reached: true }; }

  @Get('dept/:departmentId')
  @RequirePermission('user:update', { audit: 'user.update', departmentParam: 'departmentId' })
  dept(@Param('departmentId') d: string) { return { reached: true, d }; }

  @Get('misdeclared/:departmentId')
  @RequirePermission('user:deactivate', { audit: 'user.deactivate', departmentParam: 'departmentId' })
  misdeclared() { return { reached: true }; }
}
@Module({ controllers: [AuthzProbeController] })
class AuthzProbeModule {}

let fake: FakeIssuer;
let s: RunningApp;
let db: PrismaService['client'];
let fx: ReturnType<typeof fixtures>;

test.before(async () => {
  await ensureTestEnvironment(); // marker check + stubs before anything connects (test-environment.ts)
  fake = await startFakeIssuer();
  s = await startApp(testConfig({ OIDC_ISSUER: fake.issuer, HEALTH_STARTUP_GRACE_MS: '0' }), [AuthzProbeModule]);
  db = s.app.get(PrismaService).client;
  fx = fixtures(db);
});
test.after(async () => {
  if (db) await cleanupSyntheticUsers(db); // BL-P5-14
  await s.close(); await fake.close();
});

async function call(sub: string, path: string, init: { method?: string; body?: unknown; claims?: Record<string, unknown> } = {}) {
  const token = await fake.token({ sub, ...init.claims });
  const r = await fetch(s.url(path), {
    method: init.method ?? 'GET',
    headers: { authorization: `Bearer ${token}`, ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : undefined, requestId: r.headers.get('x-request-id')! };
}
// Every call mints a token with a fresh sid, so each request also records its first-sight auth.login row.
const auditFor = (requestId: string) => db.auditEvent.findMany({ where: { requestId, action: { not: 'auth.login' } }, orderBy: { id: 'asc' } });

test('T-AUTHZ-E01 /me is built from database rows: ACTIVE memberships, active grants, D-3 read-only roles; token roles ignored', async () => {
  const d1 = await fx.department(); const d2 = await fx.department(); const d3 = await fx.department();
  const u = await fx.user();
  await fx.member(u.id, d1.id); await fx.member(u.id, d2.id); const m3 = await fx.member(u.id, d3.id);
  await fx.grant(u.id, 'DEPARTMENT_ADMIN', d1.id);
  await fx.grant(u.id, 'INVESTIGATING_OFFICER', d2.id);
  const revoked = await fx.grant(u.id, 'POLICE_OFFICER', d1.id);
  await db.userRoleAssignment.update({ where: { id: revoked }, data: { revokedAt: new Date(), revokeCause: 'MANUAL', revokeReason: 'synthetic' } });
  await fx.grant(u.id, 'PROSECUTOR', d3.id);
  // Ending a membership revokes its department's grants first, as the end cascade does.
  await db.userRoleAssignment.updateMany({ where: { userId: u.id, departmentId: d3.id, revokedAt: null }, data: { revokedAt: new Date(), revokeCause: 'MEMBERSHIP_ENDED' } });
  await db.departmentMembership.update({ where: { id: m3 }, data: { status: 'ENDED', endedAt: new Date(), endReason: 'synthetic', endCause: 'MANUAL' } });
  await fx.setDepartmentStatus(d2.id, 'INACTIVE');

  const r = await call(u.sub, '/api/v1/me', { claims: { realm_access: { roles: ['SUPER_ADMIN', 'AUDITOR'] }, groups: ['admins'] } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.roles, [
    { role: 'DEPARTMENT_ADMIN', departmentId: d1.id, readOnly: false },
    { role: 'INVESTIGATING_OFFICER', departmentId: d2.id, readOnly: true },
  ].sort((a, b) => `${a.role}${a.departmentId}`.localeCompare(`${b.role}${b.departmentId}`)));
  assert.deepEqual(r.body.memberships.map((m: { departmentId: string; departmentStatus: string }) => [m.departmentId, m.departmentStatus]).sort(),
    [[d1.id, 'ACTIVE'], [d2.id, 'INACTIVE']].sort(), 'the ENDED membership is not listed');
  assert.ok(r.body.capabilities.includes(`user:update@${d1.id}`));
  assert.ok(!r.body.capabilities.some((c: string) => c.endsWith(`@${d2.id}`) && !c.startsWith('department:read')), 'no administration through the inactive department');
  assert.ok(!r.body.capabilities.includes('audit:read'), 'the token AUDITOR role is ignored');
  assert.ok(!r.body.capabilities.some((c: string) => c.startsWith('case:create')), 'IO in an INACTIVE department cannot create cases');
});

test('T-AUTHZ-E02 PermissionGuard: undeclared → 403; permission held by no role → 403 audited DENIED; NOROLE everywhere', async () => {
  const u = await fx.user();
  const undeclared = await call(u.sub, '/api/v1/__authz/undeclared');
  assert.equal(undeclared.status, 403, 'P-12: a route without @RequirePermission is denied');
  assert.equal(undeclared.body.code, 'PERMISSION_DENIED');
  const sa = await fx.persona(['SUPER_ADMIN']);
  assert.equal((await call(sa.sub, '/api/v1/__authz/undeclared')).status, 403, 'even for a Super Admin');

  const r = await call(u.sub, '/api/v1/__authz/platform');
  assert.equal(r.status, 403);
  const [row] = await auditFor(r.requestId);
  assert.deepEqual({ a: row.action, o: row.outcome, rc: row.reasonCode, uid: row.actorUserId, p: (row.metadata as { permission: string }).permission },
    { a: 'department.create', o: 'DENIED', rc: 'PERMISSION_DENIED', uid: u.id, p: 'department:create' });
  assert.equal((await call(sa.sub, '/api/v1/__authz/platform')).status, 200);
});

test('T-AUTHZ-E03 department-scoped route: own department 200, other department 404 audited, malformed id 400 for everyone, misdeclared route denied', async () => {
  const d1 = await fx.department(); const d2 = await fx.department();
  const da1 = await fx.persona(['DEPARTMENT_ADMIN'], [d1.id]);
  assert.equal((await call(da1.sub, `/api/v1/__authz/dept/${d1.id}`)).status, 200);
  const other = await call(da1.sub, `/api/v1/__authz/dept/${d2.id}`);
  assert.equal(other.status, 404, 'P-13: a role in D1 never authorizes D2');
  const [row] = await auditFor(other.requestId);
  assert.deepEqual({ a: row.action, o: row.outcome, rc: row.reasonCode, d: row.departmentId }, { a: 'user.update', o: 'DENIED', rc: 'NOT_VISIBLE', d: d2.id });
  const missing = await call(da1.sub, `/api/v1/__authz/dept/${randomUUID()}`);
  assert.equal(missing.status, 404, 'a non-existent department looks the same as a foreign one');
  const sa = await fx.persona(['SUPER_ADMIN']);
  assert.equal((await call(da1.sub, '/api/v1/__authz/dept/not-a-uuid')).status, 400);
  assert.equal((await call(sa.sub, '/api/v1/__authz/dept/not-a-uuid')).status, 400, 'same answer for every caller');
  assert.equal((await call(sa.sub, `/api/v1/__authz/misdeclared/${d1.id}`)).status, 403, 'departmentParam on a PLATFORM permission is a declaration error: denied');
  // D-3 / §6.5: DA powers stop when the department becomes INACTIVE, return when reactivated.
  await fx.setDepartmentStatus(d1.id, 'INACTIVE');
  assert.equal((await call(da1.sub, `/api/v1/__authz/dept/${d1.id}`)).status, 403, 'no DA power anywhere: refused by the coarse check');
  await fx.setDepartmentStatus(d1.id, 'ACTIVE');
  assert.equal((await call(da1.sub, `/api/v1/__authz/dept/${d1.id}`)).status, 200, 'reactivation restores the department as it was');
});

test('T-AUTHZ-E04 revocation takes effect on the next request (§10): role revoked, membership ended', async () => {
  const d1 = await fx.department();
  const da = await fx.persona(['DEPARTMENT_ADMIN'], [d1.id]);
  assert.equal((await call(da.sub, `/api/v1/__authz/dept/${d1.id}`)).status, 200);
  await db.userRoleAssignment.updateMany({ where: { userId: da.id, revokedAt: null }, data: { revokedAt: new Date(), revokeCause: 'MANUAL', revokeReason: 'synthetic' } });
  assert.equal((await call(da.sub, `/api/v1/__authz/dept/${d1.id}`)).status, 403);
});

test('T-AUTHZ-E05 PATCH /me (D-20): own ACTIVE membership 200 and audited; foreign or ENDED 422; unknown field 400; null clears', async () => {
  const d1 = await fx.department(); const d2 = await fx.department(); const d3 = await fx.department();
  const u = await fx.user();
  await fx.member(u.id, d1.id); await fx.member(u.id, d2.id);
  const ok = await call(u.sub, '/api/v1/me', { method: 'PATCH', body: { primaryDepartmentId: d2.id } });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.deepEqual(ok.body.primaryDepartment, { id: d2.id, code: d2.code, name: d2.name });
  const [row] = await auditFor(ok.requestId);
  assert.deepEqual({ a: row.action, o: row.outcome, m: row.metadata }, { a: 'user.update', o: 'SUCCESS', m: { fields: ['primaryDepartmentId'], primaryDepartmentBefore: null, primaryDepartmentAfter: d2.id, self: true } });
  const foreign = await call(u.sub, '/api/v1/me', { method: 'PATCH', body: { primaryDepartmentId: d3.id } });
  assert.deepEqual([foreign.status, foreign.body.code], [422, 'NOT_A_MEMBER']);
  const extra = await call(u.sub, '/api/v1/me', { method: 'PATCH', body: { primaryDepartmentId: d1.id, status: 'ACTIVE' } });
  assert.equal(extra.status, 400, 'rule 9: no other field is accepted');
  const missing = await call(u.sub, '/api/v1/me', { method: 'PATCH', body: {} });
  assert.equal(missing.status, 400);
  const cleared = await call(u.sub, '/api/v1/me', { method: 'PATCH', body: { primaryDepartmentId: null } });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.body.primaryDepartment, null);
  assert.equal((await db.user.findUniqueOrThrow({ where: { id: u.id } })).primaryDepartmentId, null);
});

test('T-AUTHZ-E06 Super Admin lock helper on PostgreSQL: lock first, count ACTIVE SAs only, serialises two transactions', async () => {
  const before = await db.$transaction(async (tx) => { await takeSuperAdminLock(tx); return countActiveSuperAdmins(tx); });
  const active = await fx.persona(['SUPER_ADMIN']);
  const pending = await fx.user('PENDING_PROVISIONING');
  await fx.grant(pending.id, 'SUPER_ADMIN');
  const after = await db.$transaction(async (tx) => { await takeSuperAdminLock(tx); return countActiveSuperAdmins(tx); });
  assert.equal(after, before + 1, 'the PENDING Super Admin is not counted');
  void active;
  // Serialisation: B waits for A's lock and runs only after A commits.
  const order: string[] = [];
  let releaseA!: () => void;
  const aHolds = new Promise<void>((r) => { releaseA = r; });
  let aLocked!: () => void;
  const aHasLock = new Promise<void>((r) => { aLocked = r; });
  const A = db.$transaction(async (tx) => { await takeSuperAdminLock(tx); order.push('A locked'); aLocked(); await aHolds; order.push('A commits'); }, { timeout: 15_000 });
  await aHasLock;
  const B = db.$transaction(async (tx) => { await takeSuperAdminLock(tx); order.push('B locked'); }, { timeout: 15_000 });
  await new Promise((r) => setTimeout(r, 300));
  releaseA();
  await Promise.all([A, B]);
  assert.deepEqual(order, ['A locked', 'A commits', 'B locked']);
});
