// T-CASE-07…09, T-CASE-13 (membership part), T-AUTHZ-08 (case part), 22, 24 and history
// (Phase 7 M3) over real HTTP on the isolated test stack (test PostgreSQL; fake OIDC issuer):
//   - members: list (effective flag, includeRemoved), add, change role/responsibility
//     (old row closed ROLE_CHANGED, new row inserted), remove (reason; never the lead);
//   - eligibility (§6.3, Q-02): the approved pairings only, reason codes, inactive user,
//     INACTIVE via-department (D-3 → 409);
//   - lead swap (M1 design §4.2): atomic, exactly one open lead, previous lead INVESTIGATOR
//     or REMOVE, new lead already a member;
//   - state (Q-04, Q-32) and C-9: add / change / swap 409 CASE_READ_ONLY on CLOSED and
//     archived cases, remove 204; owning department INACTIVE → 409 / 404;
//   - rule 1 (SELF_MODIFICATION_FORBIDDEN), unaudited repeat conflicts, concurrency;
//   - history: newest first, filters, HMAC-signed cursors (tampering → 400);
//   - every change: one case_events row and one SUCCESS audit row with the allow-listed
//     keys; every refusal: one DENIED row and no business rows.
// Fixture rows are written directly through the app's Prisma client; the code under test
// writes history and audit.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { CasesController } from '../../src/modules/cases/cases.controller';
import { REQUIRED_PERMISSION, type PermissionRequirement } from '../../src/security/authorization/require-permission.decorator';
import { PrismaService } from '../../src/platform/database/prisma.service';
import { AuditService } from '../../src/security/audit/audit.service';
import type { CaseRole } from '../../src/security/authorization/case-role-matrix';
import type { RoleCode } from '../../src/security/authorization/roles';
import { startFakeIssuer, type FakeIssuer } from '../support/fake-issuer';
import { cleanupSyntheticUsers, deactivateDirectly, fixtures, type FxUser } from '../support/fixtures';
import { ensureTestEnvironment, startApp, testConfig, type RunningApp } from '../support/test-app';

let fake: FakeIssuer;
let s: RunningApp;
let db: PrismaService['client'];
let fx: ReturnType<typeof fixtures>;
let sa: FxUser;
let aud: FxUser;
let otherCategoryId: string;

test.before(async () => {
  await ensureTestEnvironment();
  fake = await startFakeIssuer();
  s = await startApp(testConfig({ OIDC_ISSUER: fake.issuer, HEALTH_STARTUP_GRACE_MS: '0' }));
  db = s.app.get(PrismaService).client;
  fx = fixtures(db);
  sa = await fx.persona(['SUPER_ADMIN']);
  aud = await fx.persona(['AUDITOR']);
  otherCategoryId = (await db.caseCategory.findUniqueOrThrow({ where: { code: 'OTHER' } })).id;
});
test.after(async () => {
  if (db) await cleanupSyntheticUsers(db); // BL-P5-14
  await s.close(); await fake.close();
});

type Res = { status: number; body: any; requestId: string };
async function call(who: FxUser, path: string, init: { method?: string; body?: unknown } = {}): Promise<Res> {
  const token = await fake.token({ sub: who.sub });
  const r = await fetch(s.url(path), {
    method: init.method ?? 'GET',
    headers: { authorization: `Bearer ${token}`, ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : undefined, requestId: r.headers.get('x-request-id')! };
}
const auditFor = (requestId: string) => db.auditEvent.findMany({ where: { requestId, action: { not: 'auth.login' } }, orderBy: { id: 'asc' } });
const eventsOf = (caseId: string) => db.caseEvent.findMany({ where: { caseId }, orderBy: { id: 'asc' } });
const openRows = (caseId: string) => db.caseMember.findMany({ where: { caseId, removedAt: null }, orderBy: { assignedAt: 'asc' } });
const uniq = () => Math.random().toString(16).slice(2, 10);

/** Exactly one DENIED audit row for the request, with this action, reason and permission; no history row. */
async function assertDenied(r: Res, action: string, reasonCode: string, permission: string) {
  const a = await auditFor(r.requestId);
  assert.deepEqual(a.map((x) => [x.action, x.outcome, x.reasonCode]), [[action, 'DENIED', reasonCode]], JSON.stringify(r.body));
  assert.equal((a[0].metadata as Record<string, unknown>).permission, permission);
  assert.equal(await db.caseEvent.count({ where: { requestId: r.requestId } }), 0, 'no history row for a refusal');
}

/**
 * Two ACTIVE departments and the usual personas: d1 owns the case; io1 creates it (lead).
 * da1 administers d1; po1, ioB are d1 officers; fe2, pr2, ca2, io2 are in d2.
 */
async function team() {
  const d1 = await fx.department();
  const d2 = await fx.department();
  const p = (roles: RoleCode[], depts: string[]) => fx.persona(roles, depts);
  const [io1, da1, po1, ioB, ioC, fe2, pr2, ca2, io2, out] = await Promise.all([
    p(['INVESTIGATING_OFFICER'], [d1.id]), p(['DEPARTMENT_ADMIN'], [d1.id]), p(['POLICE_OFFICER'], [d1.id]),
    p(['INVESTIGATING_OFFICER'], [d1.id]), p(['INVESTIGATING_OFFICER'], [d1.id]),
    p(['FORENSIC_EXPERT'], [d2.id]), p(['PROSECUTOR'], [d2.id]), p(['COURT_AUTHORITY'], [d2.id]), p(['INVESTIGATING_OFFICER'], [d2.id]),
    p(['POLICE_OFFICER'], [d1.id]), // same department, never a member
  ]);
  const created = await call(io1, '/api/v1/cases', { method: 'POST', body: { title: `Synthetic case ${uniq()}`, categoryId: otherCategoryId, owningDepartmentId: d1.id } });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  return { d1, d2, io1, da1, po1, ioB, ioC, fe2, pr2, ca2, io2, out, caseId: created.body.id as string };
}
type Team = Awaited<ReturnType<typeof team>>;

const add = (who: FxUser, caseId: string, userId: string, caseRole: string, viaDepartmentId: string, extra: Record<string, unknown> = {}) =>
  call(who, `/api/v1/cases/${caseId}/members`, { method: 'POST', body: { userId, caseRole, viaDepartmentId, ...extra } });
const remove = (who: FxUser, caseId: string, memberId: string, reason = 'synthetic removal') =>
  call(who, `/api/v1/cases/${caseId}/members/${memberId}/remove`, { method: 'POST', body: { reason } });
const swap = (who: FxUser, caseId: string, body: Record<string, unknown>) => call(who, `/api/v1/cases/${caseId}/lead`, { method: 'POST', body });

/** Fixture: an active case_members row (G-6 checks eligibility). */
const addRow = (caseId: string, userId: string, caseRole: CaseRole, viaDepartmentId: string, assignedById: string) =>
  db.caseMember.create({ data: { caseId, userId, caseRole, viaDepartmentId, assignedById } });

async function closeCase(t: Team, archived = false) {
  await db.case.update({ where: { id: t.caseId }, data: { status: 'CLOSED' } });
  if (archived) await db.case.update({ where: { id: t.caseId }, data: { isArchived: true, archivedById: t.da1.id, archiveReason: 'synthetic' } });
}

// ---------------------------------------------------------------- routes

test('T-CASE-M00 every M3 route declares its case permission, caseParam and audit action', () => {
  const expected: Record<string, [RequestMethod, string, string, string]> = {
    history: [RequestMethod.GET, ':caseId/history', 'case.history:read', 'case.read'],
    listMembers: [RequestMethod.GET, ':caseId/members', 'case.member:read', 'case.read'],
    eligibleMembers: [RequestMethod.GET, ':caseId/eligible-members', 'case.member:manage', 'case.read'],
    addMember: [RequestMethod.POST, ':caseId/members', 'case.member:manage', 'case.member_add'],
    changeMember: [RequestMethod.PATCH, ':caseId/members/:memberId', 'case.member:manage', 'case.member_role_change'],
    removeMember: [RequestMethod.POST, ':caseId/members/:memberId/remove', 'case.member:manage', 'case.member_remove'],
    assignLead: [RequestMethod.POST, ':caseId/lead', 'case.lead:assign', 'case.lead_assign'],
  };
  for (const [name, [method, path, permission, audit]] of Object.entries(expected)) {
    const h = (CasesController.prototype as unknown as Record<string, object>)[name];
    assert.equal(Reflect.getMetadata(METHOD_METADATA, h), method, name);
    assert.equal(Reflect.getMetadata(PATH_METADATA, h), path, name);
    const req = Reflect.getMetadata(REQUIRED_PERMISSION, h) as PermissionRequirement;
    assert.deepEqual([req.permission, req.caseParam, req.audit], [permission, 'caseId', audit], name);
  }
});

// ---------------------------------------------------------------- add and list

test('T-CASE-07a / T-AUTHZ-22 the lead assigns the approved pairings; rows, history and audit; members list', async () => {
  const t = await team();
  const cases: Array<[FxUser, CaseRole, string]> = [
    [t.po1, 'INVESTIGATOR', t.d1.id], [t.fe2, 'CONTRIBUTOR', t.d2.id], [t.pr2, 'REVIEWER', t.d2.id], [t.ca2, 'RESTRICTED_VIEWER', t.d2.id],
  ];
  for (const [u, role, via] of cases) {
    const r = await add(t.io1, t.caseId, u.id, role, via, role === 'INVESTIGATOR' ? { responsibility: '  Witness statements  ' } : {});
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.deepEqual([r.body.user.id, r.body.caseRole, r.body.viaDepartment.id, r.body.assignedBy.userId, r.body.effective, r.body.removedAt], [u.id, role, via, t.io1.id, true, null]);
    assert.equal(r.body.user.email, undefined, 'never an e-mail address');
    if (role === 'INVESTIGATOR') assert.equal(r.body.responsibility, 'Witness statements');
    const ev = await db.caseEvent.findMany({ where: { requestId: r.requestId } });
    assert.deepEqual(ev.map((e) => [e.eventType, e.actorUserId, e.relatedUserId]), [['MEMBER_ADDED', t.io1.id, u.id]]);
    const a = await auditFor(r.requestId);
    assert.deepEqual(a.map((x) => [x.action, x.outcome, x.caseId, x.departmentId]), [['case.member_add', 'SUCCESS', t.caseId, t.d1.id]]);
    assert.deepEqual(a[0].metadata, { memberId: r.body.id, userId: u.id, caseRole: role, viaDepartmentId: via, crossDepartment: via !== t.d1.id });
  }
  const list = await call(t.po1, `/api/v1/cases/${t.caseId}/members`); // an INVESTIGATOR reads members
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.data.map((m: any) => [m.user.id, m.caseRole, m.effective]), [
    [t.io1.id, 'LEAD_INVESTIGATOR', true], [t.po1.id, 'INVESTIGATOR', true], [t.fe2.id, 'CONTRIBUTOR', true],
    [t.pr2.id, 'REVIEWER', true], [t.ca2.id, 'RESTRICTED_VIEWER', true],
  ]);
  // the new members now see the case; the DA of d1 manages; a same-department non-member does not
  for (const u of [t.po1, t.fe2, t.pr2, t.ca2, t.da1]) assert.equal((await call(u, `/api/v1/cases/${t.caseId}`)).status, 200);
  assert.equal((await call(t.out, `/api/v1/cases/${t.caseId}/members`)).status, 404);
  // RESTRICTED_VIEWER: no members (403), audited as case.read DENIED
  const rv = await call(t.ca2, `/api/v1/cases/${t.caseId}/members`);
  assert.deepEqual([rv.status, rv.body.code], [403, 'CASE_ROLE_FORBIDDEN']);
  await assertDenied(rv, 'case.read', 'CASE_ROLE_FORBIDDEN', 'case.member:read');
  // a CONTRIBUTOR may not manage
  const contrib = await add(t.fe2, t.caseId, t.out.id, 'INVESTIGATOR', t.d1.id);
  assert.deepEqual([contrib.status, contrib.body.code], [403, 'CASE_ROLE_FORBIDDEN']);
  await assertDenied(contrib, 'case.member_add', 'CASE_ROLE_FORBIDDEN', 'case.member:manage');
  // the DA of the owning department adds too
  const byDa = await add(t.da1, t.caseId, t.ioB.id, 'INVESTIGATOR', t.d1.id);
  assert.equal(byDa.status, 201, JSON.stringify(byDa.body));
});

test('T-AUTHZ-22 ineligible pairings → 422 USER_NOT_ELIGIBLE with the reason, audited; LEAD role → 400; nothing written', async () => {
  const t = await team();
  const gone = await fx.persona(['POLICE_OFFICER'], [t.d1.id]);
  await deactivateDirectly(db, [gone.id], 'synthetic');
  const cases: Array<[string, string, string, string]> = [
    [t.io2.id, 'INVESTIGATOR', t.d2.id, 'CROSS_DEPARTMENT_NOT_ALLOWED'], // IO2 (D2) as INVESTIGATOR on C1
    [t.fe2.id, 'REVIEWER', t.d2.id, 'ROLE_NOT_HELD'],
    [t.pr2.id, 'CONTRIBUTOR', t.d2.id, 'ROLE_NOT_HELD'],
    [t.ca2.id, 'CONTRIBUTOR', t.d2.id, 'ROLE_NOT_HELD'],
    [t.po1.id, 'CONTRIBUTOR', t.d2.id, 'ROLE_NOT_HELD'], // no membership in the via-department
    [gone.id, 'INVESTIGATOR', t.d1.id, 'INACTIVE_USER'],
    [randomUUID(), 'INVESTIGATOR', t.d1.id, 'ROLE_NOT_HELD'], // unknown user: no probing
    [t.po1.id, 'INVESTIGATOR', randomUUID(), 'ROLE_NOT_HELD'], // unknown department
  ];
  for (const [userId, role, via, reason] of cases) {
    const r = await add(t.io1, t.caseId, userId, role, via);
    assert.deepEqual([r.status, r.body.code, r.body.errors?.[0]?.code], [422, 'USER_NOT_ELIGIBLE', reason], `${role} ${reason}`);
    await assertDenied(r, 'case.member_add', reason, 'case.member:manage');
  }
  const lead = await add(t.io1, t.caseId, t.ioB.id, 'LEAD_INVESTIGATOR', t.d1.id);
  assert.equal(lead.status, 400);
  const extra = await add(t.io1, t.caseId, t.po1.id, 'INVESTIGATOR', t.d1.id, { assignedBy: t.da1.id });
  assert.equal(extra.status, 400, 'mass assignment refused');
  assert.equal((await openRows(t.caseId)).length, 1, 'only the lead');
});

test('T-CASE-08 / rule 1: concurrent add of the same user → one 201, one 409 (unaudited); self-add 403; repeat 409', async () => {
  const t = await team();
  const both = await Promise.all([add(t.io1, t.caseId, t.po1.id, 'INVESTIGATOR', t.d1.id), add(t.da1, t.caseId, t.po1.id, 'CONTRIBUTOR', t.d1.id)]);
  assert.deepEqual(both.map((r) => r.status).sort(), [201, 409]);
  const loser = both.find((r) => r.status === 409)!;
  assert.equal(loser.body.code, 'CASE_MEMBER_ALREADY_ACTIVE');
  assert.deepEqual(await auditFor(loser.requestId), [], 'repeat conflict: unaudited');
  assert.equal((await openRows(t.caseId)).filter((m) => m.userId === t.po1.id).length, 1);

  const self = await add(t.da1, t.caseId, t.da1.id, 'INVESTIGATOR', t.d1.id);
  assert.deepEqual([self.status, self.body.code], [403, 'SELF_MODIFICATION_FORBIDDEN']);
  await assertDenied(self, 'case.member_add', 'SELF_MODIFICATION_FORBIDDEN', 'case.member:manage');
});

// ---------------------------------------------------------------- change role

test('T-CASE-07b change role: old row closed ROLE_CHANGED, new row inserted; responsibility; no-op; refusals', async () => {
  const t = await team();
  const added = await add(t.io1, t.caseId, t.po1.id, 'INVESTIGATOR', t.d1.id);
  const path = (id: string) => `/api/v1/cases/${t.caseId}/members/${id}`;
  const r = await call(t.io1, path(added.body.id), { method: 'PATCH', body: { caseRole: 'CONTRIBUTOR', responsibility: 'Exhibits' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.notEqual(r.body.id, added.body.id);
  assert.deepEqual([r.body.caseRole, r.body.responsibility, r.body.effective], ['CONTRIBUTOR', 'Exhibits', true]);
  const old = await db.caseMember.findUniqueOrThrow({ where: { id: added.body.id } });
  assert.deepEqual([old.endCause, old.removedById, old.removalReason, old.removedAt !== null], ['ROLE_CHANGED', t.io1.id, null, true]);
  const ev = await db.caseEvent.findMany({ where: { requestId: r.requestId } });
  assert.deepEqual(ev.map((e) => e.eventType), ['MEMBER_ROLE_CHANGED']);
  const a = await auditFor(r.requestId);
  assert.deepEqual(a[0].metadata, { memberIdBefore: added.body.id, memberIdAfter: r.body.id, userId: t.po1.id, caseRoleBefore: 'INVESTIGATOR', caseRoleAfter: 'CONTRIBUTOR', responsibilityChanged: true });

  // responsibility only (null clears), then the same values again: no write
  const resp = await call(t.io1, path(r.body.id), { method: 'PATCH', body: { responsibility: null } });
  assert.deepEqual([resp.status, resp.body.caseRole, resp.body.responsibility], [200, 'CONTRIBUTOR', null]);
  const same = await call(t.io1, path(resp.body.id), { method: 'PATCH', body: { caseRole: 'CONTRIBUTOR' } });
  assert.deepEqual([same.status, same.body.id], [200, resp.body.id]);
  assert.deepEqual(await auditFor(same.requestId), []);
  assert.equal(await db.caseEvent.count({ where: { requestId: same.requestId } }), 0);

  // refusals
  const closedRow = await call(t.io1, path(added.body.id), { method: 'PATCH', body: { caseRole: 'INVESTIGATOR' } });
  assert.deepEqual([closedRow.status, closedRow.body.code], [404, 'CASE_MEMBER_NOT_FOUND']);
  const other = await team();
  const foreign = await call(t.io1, path((await openRows(other.caseId))[0].id), { method: 'PATCH', body: { caseRole: 'INVESTIGATOR' } });
  assert.deepEqual([foreign.status, foreign.body.code], [404, 'CASE_MEMBER_NOT_FOUND'], 'a row of another case');
  const ineligible = await call(t.io1, path(resp.body.id), { method: 'PATCH', body: { caseRole: 'REVIEWER' } });
  assert.deepEqual([ineligible.status, ineligible.body.code, ineligible.body.errors[0].code], [422, 'USER_NOT_ELIGIBLE', 'ROLE_NOT_HELD']);
  await assertDenied(ineligible, 'case.member_role_change', 'ROLE_NOT_HELD', 'case.member:manage');
  const leadRow = (await openRows(t.caseId)).find((m) => m.caseRole === 'LEAD_INVESTIGATOR')!;
  const ownRole = await call(t.io1, path(leadRow.id), { method: 'PATCH', body: { caseRole: 'INVESTIGATOR' } });
  assert.deepEqual([ownRole.status, ownRole.body.code], [403, 'SELF_MODIFICATION_FORBIDDEN'], 'a lead cannot change their own case role');
  await assertDenied(ownRole, 'case.member_role_change', 'SELF_MODIFICATION_FORBIDDEN', 'case.member:manage');
  const daOnLead = await call(t.da1, path(leadRow.id), { method: 'PATCH', body: { responsibility: 'x' } });
  assert.deepEqual([daOnLead.status, daOnLead.body.code], [409, 'CANNOT_REMOVE_LEAD'], 'the lead changes only through POST /lead');
  const toLead = await call(t.io1, path(resp.body.id), { method: 'PATCH', body: { caseRole: 'LEAD_INVESTIGATOR' } });
  assert.equal(toLead.status, 400);
  const empty = await call(t.io1, path(resp.body.id), { method: 'PATCH', body: {} });
  assert.deepEqual([empty.status, empty.body.errors[0].code], [400, 'NO_FIELDS']);
  const byMember = await call(t.po1, path(leadRow.id), { method: 'PATCH', body: { responsibility: 'x' } });
  assert.deepEqual([byMember.status, byMember.body.code], [403, 'CASE_ROLE_FORBIDDEN']);
  const badId = await call(t.io1, `/api/v1/cases/${t.caseId}/members/not-a-uuid`, { method: 'PATCH', body: { responsibility: 'x' } });
  assert.equal(badId.status, 400);
});

// ---------------------------------------------------------------- remove

test('T-CASE-07c remove: 204, row closed REMOVED with the reason, access gone; never the lead; repeat 404', async () => {
  const t = await team();
  const added = await add(t.io1, t.caseId, t.fe2.id, 'CONTRIBUTOR', t.d2.id);
  assert.equal((await call(t.fe2, `/api/v1/cases/${t.caseId}`)).status, 200);
  const r = await remove(t.io1, t.caseId, added.body.id, '  No longer needed  ');
  assert.equal(r.status, 204, JSON.stringify(r.body));
  const row = await db.caseMember.findUniqueOrThrow({ where: { id: added.body.id } });
  assert.deepEqual([row.endCause, row.removedById, row.removalReason], ['REMOVED', t.io1.id, 'No longer needed']);
  assert.deepEqual((await db.caseEvent.findMany({ where: { requestId: r.requestId } })).map((e) => [e.eventType, e.relatedUserId]), [['MEMBER_REMOVED', t.fe2.id]]);
  assert.deepEqual((await auditFor(r.requestId))[0].metadata, { memberId: added.body.id, userId: t.fe2.id, caseRole: 'CONTRIBUTOR', reason: 'No longer needed' });
  assert.equal((await call(t.fe2, `/api/v1/cases/${t.caseId}`)).status, 404, 'access ends with the row');

  const again = await remove(t.io1, t.caseId, added.body.id);
  assert.deepEqual([again.status, again.body.code], [404, 'CASE_MEMBER_NOT_FOUND']);
  const leadRow = (await openRows(t.caseId))[0];
  const lead = await remove(t.da1, t.caseId, leadRow.id);
  assert.deepEqual([lead.status, lead.body.code], [409, 'CANNOT_REMOVE_LEAD']);
  await assertDenied(lead, 'case.member_remove', 'CANNOT_REMOVE_LEAD', 'case.member:manage');
  const noReason = await call(t.io1, `/api/v1/cases/${t.caseId}/members/${leadRow.id}/remove`, { method: 'POST', body: { reason: '   ' } });
  assert.equal(noReason.status, 400);

  const listAll = await call(t.io1, `/api/v1/cases/${t.caseId}/members?includeRemoved=true`);
  assert.deepEqual(listAll.body.data.map((m: any) => [m.caseRole, m.effective, m.endCause]), [['LEAD_INVESTIGATOR', true, null], ['CONTRIBUTOR', false, 'REMOVED']]);
  assert.equal((await call(t.io1, `/api/v1/cases/${t.caseId}/members`)).body.data.length, 1);
});

// ---------------------------------------------------------------- lead swap

test('T-CASE-07d lead swap (DA): atomic, exactly one open lead; previous lead INVESTIGATOR or REMOVE; audit', async () => {
  const t = await team();
  const r = await swap(t.da1, t.caseId, { newLeadUserId: t.ioB.id, viaDepartmentId: t.d1.id, previousLeadNewRole: 'INVESTIGATOR', reason: 'Transfer' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual([r.body.lead.user.id, r.body.lead.caseRole, r.body.previousLead.user.id, r.body.previousLead.caseRole], [t.ioB.id, 'LEAD_INVESTIGATOR', t.io1.id, 'INVESTIGATOR']);
  let open = await openRows(t.caseId);
  assert.deepEqual(open.filter((m) => m.caseRole === 'LEAD_INVESTIGATOR').map((m) => m.userId), [t.ioB.id]);
  const closedLead = await db.caseMember.findFirstOrThrow({ where: { caseId: t.caseId, userId: t.io1.id, caseRole: 'LEAD_INVESTIGATOR' } });
  assert.deepEqual([closedLead.endCause, closedLead.removalReason], ['LEAD_CHANGED', 'Transfer']);
  assert.deepEqual((await db.caseEvent.findMany({ where: { requestId: r.requestId } })).map((e) => [e.eventType, e.relatedUserId]), [['LEAD_CHANGED', t.ioB.id]]);
  const a = await auditFor(r.requestId);
  assert.deepEqual(a.map((x) => [x.action, x.outcome]), [['case.lead_assign', 'SUCCESS']]);
  assert.deepEqual(a[0].metadata, { previousLeadUserId: t.io1.id, newLeadUserId: t.ioB.id, previousLeadOutcome: 'INVESTIGATOR', viaDepartmentId: t.d1.id, reason: 'Transfer' });
  const me = await call(t.io1, `/api/v1/cases/${t.caseId}`);
  assert.equal(me.body.myCaseRole, 'INVESTIGATOR');

  // the new lead is already a member (INVESTIGATOR ioC): that row closes too; previous lead removed
  await add(t.ioB, t.caseId, t.ioC.id, 'INVESTIGATOR', t.d1.id);
  const r2 = await swap(t.da1, t.caseId, { newLeadUserId: t.ioC.id, viaDepartmentId: t.d1.id, previousLeadNewRole: 'REMOVE', reason: 'Rotation' });
  assert.equal(r2.status, 200, JSON.stringify(r2.body));
  assert.equal(r2.body.previousLead, null);
  open = await openRows(t.caseId);
  assert.deepEqual(open.map((m) => [m.userId, m.caseRole]).sort(), [[t.io1.id, 'INVESTIGATOR'], [t.ioC.id, 'LEAD_INVESTIGATOR']].sort());
  const ioCOld = await db.caseMember.findFirstOrThrow({ where: { caseId: t.caseId, userId: t.ioC.id, caseRole: 'INVESTIGATOR' } });
  assert.equal(ioCOld.endCause, 'LEAD_CHANGED');
  assert.equal((await call(t.ioB, `/api/v1/cases/${t.caseId}`)).status, 404, 'removed previous lead');
  assert.equal(((await auditFor(r2.requestId))[0].metadata as Record<string, unknown>).previousLeadOutcome, 'REMOVED');
});

test('T-CASE-07e lead swap refusals: lead (not DA) 403; ineligible 422; cross-department 422; same lead 409; self 403; old lead no longer eligible', async () => {
  const t = await team();
  const byLead = await swap(t.io1, t.caseId, { newLeadUserId: t.ioB.id, viaDepartmentId: t.d1.id, previousLeadNewRole: 'REMOVE', reason: 'x' });
  assert.deepEqual([byLead.status, byLead.body.code], [403, 'CASE_ROLE_FORBIDDEN']);
  await assertDenied(byLead, 'case.lead_assign', 'CASE_ROLE_FORBIDDEN', 'case.lead:assign');
  const po = await swap(t.da1, t.caseId, { newLeadUserId: t.po1.id, viaDepartmentId: t.d1.id, previousLeadNewRole: 'REMOVE', reason: 'x' });
  assert.deepEqual([po.status, po.body.errors?.[0]?.code], [422, 'ROLE_NOT_HELD']);
  const cross = await swap(t.da1, t.caseId, { newLeadUserId: t.io2.id, viaDepartmentId: t.d2.id, previousLeadNewRole: 'REMOVE', reason: 'x' });
  assert.deepEqual([cross.status, cross.body.errors?.[0]?.code], [422, 'CROSS_DEPARTMENT_NOT_ALLOWED']);
  const same = await swap(t.da1, t.caseId, { newLeadUserId: t.io1.id, viaDepartmentId: t.d1.id, previousLeadNewRole: 'REMOVE', reason: 'x' });
  assert.deepEqual([same.status, same.body.code], [409, 'CASE_MEMBER_ALREADY_ACTIVE']);
  const noReason = await swap(t.da1, t.caseId, { newLeadUserId: t.ioB.id, viaDepartmentId: t.d1.id, previousLeadNewRole: 'REMOVE' });
  assert.equal(noReason.status, 400);
  const daIo = await fx.persona(['DEPARTMENT_ADMIN', 'INVESTIGATING_OFFICER'], [t.d1.id]);
  const self = await swap(daIo, t.caseId, { newLeadUserId: daIo.id, viaDepartmentId: t.d1.id, previousLeadNewRole: 'REMOVE', reason: 'x' });
  assert.deepEqual([self.status, self.body.code], [403, 'SELF_MODIFICATION_FORBIDDEN']);
  // the old lead lost the IO role: INVESTIGATOR → 422 (the DA can choose REMOVE)
  await db.userRoleAssignment.updateMany({ where: { userId: t.io1.id, revokedAt: null }, data: { revokedAt: new Date(), revokeReason: 'synthetic', revokeCause: 'MANUAL' } });
  const keep = await swap(t.da1, t.caseId, { newLeadUserId: t.ioB.id, viaDepartmentId: t.d1.id, previousLeadNewRole: 'INVESTIGATOR', reason: 'x' });
  assert.deepEqual([keep.status, keep.body.errors?.[0]?.field, keep.body.errors?.[0]?.code], [422, 'previousLeadNewRole', 'ROLE_NOT_HELD']);
  assert.deepEqual((await openRows(t.caseId)).map((m) => m.userId), [t.io1.id], 'nothing changed');
  const ok = await swap(t.da1, t.caseId, { newLeadUserId: t.ioB.id, viaDepartmentId: t.d1.id, previousLeadNewRole: 'REMOVE', reason: 'x' });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
});

// ---------------------------------------------------------------- state and C-9

test('T-CASE-13 (members) CLOSED and archived: add, change, swap → 409 CASE_READ_ONLY (audited); remove → 204 (Q-32)', async () => {
  for (const archived of [false, true]) {
    const t = await team();
    const inv = await add(t.io1, t.caseId, t.po1.id, 'INVESTIGATOR', t.d1.id);
    const fe = await add(t.io1, t.caseId, t.fe2.id, 'CONTRIBUTOR', t.d2.id);
    await closeCase(t, archived);
    const a = await add(t.io1, t.caseId, t.pr2.id, 'REVIEWER', t.d2.id);
    assert.deepEqual([a.status, a.body.code], [409, 'CASE_READ_ONLY']);
    await assertDenied(a, 'case.member_add', 'CASE_READ_ONLY', 'case.member:manage');
    const c = await call(t.io1, `/api/v1/cases/${t.caseId}/members/${inv.body.id}`, { method: 'PATCH', body: { caseRole: 'CONTRIBUTOR' } });
    assert.deepEqual([c.status, c.body.code], [409, 'CASE_READ_ONLY']);
    const l = await swap(t.da1, t.caseId, { newLeadUserId: t.ioB.id, viaDepartmentId: t.d1.id, previousLeadNewRole: 'REMOVE', reason: 'x' });
    assert.deepEqual([l.status, l.body.code], [409, 'CASE_READ_ONLY']);
    const r = await remove(t.io1, t.caseId, fe.body.id);
    assert.equal(r.status, 204, `remove on ${archived ? 'archived' : 'CLOSED'}`);
    assert.deepEqual((await auditFor(r.requestId)).map((x) => [x.action, x.outcome]), [['case.member_remove', 'SUCCESS']]);
    // members still read
    assert.equal((await call(t.po1, `/api/v1/cases/${t.caseId}/members`)).status, 200);
    assert.equal((await call(t.po1, `/api/v1/cases/${t.caseId}/history`)).status, 200);
  }
});

test('C-9 / T-AUTHZ-08 (case part) owning department INACTIVE: lead reads, changes → 409; DA → 404; INACTIVE via-department → 409', async () => {
  const t = await team();
  const fe = await add(t.io1, t.caseId, t.fe2.id, 'CONTRIBUTOR', t.d2.id);
  // an INACTIVE via-department refuses new assignments through it (D-3)
  const fe3dept = await fx.department();
  const fe3 = await fx.persona(['FORENSIC_EXPERT'], [fe3dept.id]);
  await fx.setDepartmentStatus(fe3dept.id, 'INACTIVE');
  const via = await add(t.io1, t.caseId, fe3.id, 'CONTRIBUTOR', fe3dept.id);
  assert.deepEqual([via.status, via.body.code], [409, 'DEPARTMENT_INACTIVE']);
  await assertDenied(via, 'case.member_add', 'DEPARTMENT_INACTIVE', 'case.member:manage');

  await fx.setDepartmentStatus(t.d1.id, 'INACTIVE');
  try {
    assert.equal((await call(t.io1, `/api/v1/cases/${t.caseId}/members`)).status, 200, 'D-3: reads stay');
    assert.equal((await call(t.io1, `/api/v1/cases/${t.caseId}/history`)).status, 200);
    const r = await remove(t.io1, t.caseId, fe.body.id);
    assert.deepEqual([r.status, r.body.code], [409, 'DEPARTMENT_INACTIVE']);
    const a = await add(t.io1, t.caseId, t.pr2.id, 'REVIEWER', t.d2.id);
    assert.deepEqual([a.status, a.body.code], [409, 'DEPARTMENT_INACTIVE']);
    const byDa = await add(t.da1, t.caseId, t.pr2.id, 'REVIEWER', t.d2.id);
    assert.deepEqual([byDa.status, byDa.body.code], [404, 'CASE_NOT_FOUND'], "the DA's view stops");
    const lead = await swap(t.da1, t.caseId, { newLeadUserId: t.ioB.id, viaDepartmentId: t.d1.id, previousLeadNewRole: 'REMOVE', reason: 'x' });
    assert.equal(lead.status, 404);
    assert.equal((await openRows(t.caseId)).length, 2, 'nothing changed');
  } finally {
    await fx.setDepartmentStatus(t.d1.id, 'ACTIVE');
  }
});

test('T-AUTHZ-24 a cross-department member whose role is revoked: next request 404; the lead sees effective=false', async () => {
  const t = await team();
  await add(t.io1, t.caseId, t.fe2.id, 'CONTRIBUTOR', t.d2.id);
  assert.equal((await call(t.fe2, `/api/v1/cases/${t.caseId}/members`)).status, 200);
  await db.userRoleAssignment.updateMany({ where: { userId: t.fe2.id, revokedAt: null }, data: { revokedAt: new Date(), revokeReason: 'synthetic', revokeCause: 'MANUAL' } });
  for (const p of ['', '/members', '/history']) assert.equal((await call(t.fe2, `/api/v1/cases/${t.caseId}${p}`)).status, 404, p);
  const list = await call(t.io1, `/api/v1/cases/${t.caseId}/members`);
  assert.deepEqual(list.body.data.map((m: any) => [m.user.id, m.effective]), [[t.io1.id, true], [t.fe2.id, false]]);
});

test('T-AUTHZ-11/12/23 (M3 routes) SA, AUDITOR, a non-member and a random case → the same 404, audited', async () => {
  const t = await team();
  const leadRow = (await openRows(t.caseId))[0];
  const routes: Array<[string, string, unknown?]> = [
    ['GET', `/api/v1/cases/${t.caseId}/members`], ['GET', `/api/v1/cases/${t.caseId}/eligible-members?caseRole=REVIEWER&q=synthetic`],
    ['GET', `/api/v1/cases/${t.caseId}/history`],
    ['POST', `/api/v1/cases/${t.caseId}/members`, { userId: t.po1.id, caseRole: 'INVESTIGATOR', viaDepartmentId: t.d1.id }],
    ['PATCH', `/api/v1/cases/${t.caseId}/members/${leadRow.id}`, { responsibility: 'x' }],
    ['POST', `/api/v1/cases/${t.caseId}/members/${leadRow.id}/remove`, { reason: 'x' }],
    ['POST', `/api/v1/cases/${t.caseId}/lead`, { newLeadUserId: t.ioB.id, viaDepartmentId: t.d1.id, previousLeadNewRole: 'REMOVE', reason: 'x' }],
  ];
  for (const who of [sa, aud, t.out]) {
    for (const [method, path, body] of routes) {
      const r = await call(who, path, { method, body });
      assert.deepEqual([r.status, r.body.code], [404, 'CASE_NOT_FOUND'], `${method} ${path}`);
      const a = await auditFor(r.requestId);
      assert.deepEqual(a.map((x) => x.outcome), ['DENIED'], `${method} ${path}`);
    }
  }
  const random = await call(t.io1, `/api/v1/cases/${randomUUID()}/members`);
  assert.deepEqual([random.status, random.body.code], [404, 'CASE_NOT_FOUND']);
  assert.equal((await openRows(t.caseId)).length, 1);
});

// ---------------------------------------------------------------- eligible members

test('eligible-members: approved pairings only, owning department first, caller excluded, current role shown; members cannot search', async () => {
  const t = await team();
  await add(t.io1, t.caseId, t.po1.id, 'INVESTIGATOR', t.d1.id);
  // Other tests' users exist too, so each user is looked up by username (q).
  const find = async (caseRole: string, u: FxUser) => {
    const r = await call(t.io1, `/api/v1/cases/${t.caseId}/eligible-members?caseRole=${caseRole}&q=${encodeURIComponent(u.username)}`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.page.total, r.body.data.length);
    return r.body.data as any[];
  };
  const pr = await find('REVIEWER', t.pr2);
  assert.deepEqual(pr.map((x) => [x.user.id, x.viaDepartment.id, x.currentCaseRole]), [[t.pr2.id, t.d2.id, null]]);
  assert.equal(pr[0].user.email, undefined, 'never an e-mail address');
  for (const u of [t.fe2, t.ca2, t.po1, t.io2]) assert.deepEqual(await find('REVIEWER', u), [], u.username);
  assert.deepEqual((await find('INVESTIGATOR', t.ioB)).map((x) => [x.user.id, x.currentCaseRole]), [[t.ioB.id, null]]);
  assert.deepEqual((await find('INVESTIGATOR', t.po1)).map((x) => [x.user.id, x.currentCaseRole]), [[t.po1.id, 'INVESTIGATOR']]);
  assert.deepEqual(await find('INVESTIGATOR', t.io2), [], 'INVESTIGATOR is same-department only');
  assert.deepEqual(await find('LEAD_INVESTIGATOR', t.io2), []);
  assert.deepEqual(await find('INVESTIGATOR', t.io1), [], 'the caller is excluded');
  assert.deepEqual((await find('CONTRIBUTOR', t.fe2)).map((x) => x.viaDepartment.id), [t.d2.id], 'FE: any department');
  assert.equal((await call(t.io1, `/api/v1/cases/${t.caseId}/eligible-members?q=synthetic`)).status, 400, 'caseRole is required');
  const byMember = await call(t.po1, `/api/v1/cases/${t.caseId}/eligible-members?caseRole=REVIEWER&q=synthetic`);
  assert.deepEqual([byMember.status, byMember.body.code], [403, 'CASE_ROLE_FORBIDDEN']);
  await assertDenied(byMember, 'case.read', 'CASE_ROLE_FORBIDDEN', 'case.member:manage');
  assert.equal((await call(t.da1, `/api/v1/cases/${t.caseId}/eligible-members?caseRole=CONTRIBUTOR&q=${encodeURIComponent(t.fe2.username)}`)).status, 200);
});

// ---------------------------------------------------------------- history

test('history: newest first; eventType and time filters; signed cursor walks every row once; tampering → 400; RESTRICTED_VIEWER 403', async () => {
  const t = await team();
  const m = await add(t.io1, t.caseId, t.po1.id, 'INVESTIGATOR', t.d1.id);
  await call(t.io1, `/api/v1/cases/${t.caseId}/members/${m.body.id}`, { method: 'PATCH', body: { caseRole: 'CONTRIBUTOR' } });
  await add(t.io1, t.caseId, t.ca2.id, 'RESTRICTED_VIEWER', t.d2.id);
  await add(t.io1, t.caseId, t.fe2.id, 'CONTRIBUTOR', t.d2.id);
  const all = await call(t.io1, `/api/v1/cases/${t.caseId}/history`);
  assert.equal(all.status, 200, JSON.stringify(all.body));
  assert.deepEqual(all.body.data.map((e: any) => e.eventType), ['MEMBER_ADDED', 'MEMBER_ADDED', 'MEMBER_ROLE_CHANGED', 'MEMBER_ADDED', 'CASE_CREATED']);
  assert.equal(all.body.page.nextCursor, null);
  const first = all.body.data[4];
  assert.deepEqual([first.actor.userId, first.relatedDocumentId, typeof first.id], [t.io1.id, null, 'string']);
  assert.equal(first.details.leadUserId, t.io1.id);

  const filtered = await call(t.io1, `/api/v1/cases/${t.caseId}/history?eventType=MEMBER_ROLE_CHANGED,CASE_CREATED`);
  assert.deepEqual(filtered.body.data.map((e: any) => e.eventType), ['MEMBER_ROLE_CHANGED', 'CASE_CREATED']);
  const future = await call(t.io1, `/api/v1/cases/${t.caseId}/history?from=2999-01-01`);
  assert.deepEqual(future.body.data, []);
  const badRange = await call(t.io1, `/api/v1/cases/${t.caseId}/history?from=2026-12-09&to=2026-12-01`);
  assert.deepEqual([badRange.status, badRange.body.code], [400, 'INVALID_FILTER']);
  assert.equal((await call(t.io1, `/api/v1/cases/${t.caseId}/history?eventType=NOPE`)).status, 400);

  // limit=2: walk with the cursor; every row once, in the same order
  const seen: string[] = [];
  let cursor: string | null = null;
  do {
    const r: Res = await call(t.io1, `/api/v1/cases/${t.caseId}/history?limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    seen.push(...r.body.data.map((e: any) => e.id));
    cursor = r.body.page.nextCursor;
  } while (cursor);
  assert.deepEqual(seen, all.body.data.map((e: any) => e.id));

  const page1 = await call(t.io1, `/api/v1/cases/${t.caseId}/history?limit=2`);
  const c = page1.body.page.nextCursor as string;
  const [body, sig] = c.split('.');
  const forged = `${Buffer.from(JSON.stringify({ id: '999999999' })).toString('base64url')}.${sig}`;
  for (const bad of [forged, `${body}.${sig.slice(0, -2)}AA`, 'garbage', `${body}`]) {
    const r = await call(t.io1, `/api/v1/cases/${t.caseId}/history?cursor=${encodeURIComponent(bad)}`);
    assert.deepEqual([r.status, r.body.code], [400, 'INVALID_CURSOR'], bad);
  }
  const other = await team();
  const elsewhere = await call(other.io1, `/api/v1/cases/${other.caseId}/history?cursor=${encodeURIComponent(c)}`);
  assert.deepEqual([elsewhere.status, elsewhere.body.code], [400, 'INVALID_CURSOR'], 'a cursor is bound to its case');

  const rv = await call(t.ca2, `/api/v1/cases/${t.caseId}/history`);
  assert.deepEqual([rv.status, rv.body.code], [403, 'CASE_ROLE_FORBIDDEN']);
  await assertDenied(rv, 'case.read', 'CASE_ROLE_FORBIDDEN', 'case.history:read');
  for (const u of [t.fe2, t.da1]) assert.equal((await call(u, `/api/v1/cases/${t.caseId}/history`)).status, 200);
  assert.deepEqual(await auditFor(all.requestId), [], 'successful reads are not audited');
});

// ---------------------------------------------------------------- transactions

test('T-CASE-09 an audit failure rolls back the member change and its history (no row, no event)', async () => {
  const t = await team();
  const audit = s.app.get(AuditService);
  const original = audit.record;
  audit.record = async function (this: AuditService, tx, event) {
    if (event.action === 'case.member_add' || event.action === 'case.lead_assign') throw new Error('forced audit failure (test)');
    return original.call(this, tx, event);
  };
  let r: Res; let l: Res;
  try {
    r = await add(t.io1, t.caseId, t.po1.id, 'INVESTIGATOR', t.d1.id);
    l = await swap(t.da1, t.caseId, { newLeadUserId: t.ioB.id, viaDepartmentId: t.d1.id, previousLeadNewRole: 'INVESTIGATOR', reason: 'x' });
  } finally {
    audit.record = original;
  }
  for (const x of [r, l]) {
    assert.equal(x.status, 500);
    assert.equal(await db.caseEvent.count({ where: { requestId: x.requestId } }), 0);
  }
  const open = await openRows(t.caseId);
  assert.deepEqual(open.map((m) => [m.userId, m.caseRole]), [[t.io1.id, 'LEAD_INVESTIGATOR']], 'nothing written');
  assert.equal(await db.caseMember.count({ where: { caseId: t.caseId } }), 1, 'no closed rows either');
  assert.deepEqual((await eventsOf(t.caseId)).map((e) => e.eventType), ['CASE_CREATED']);
});

// ---------------------------------------------------------------- security remediation F-1 / F-3 (2026-12-08)

/** The three spellings of one UUID: as stored, UPPER, and alternating mIxEd case. */
const SPELLINGS = (id: string): Array<[string, string]> => [
  ['lower', id.toLowerCase()],
  ['upper', id.toUpperCase()],
  ['mixed', [...id].map((ch, i) => (i % 2 ? ch.toUpperCase() : ch.toLowerCase())).join('')],
];

test('T-CASE-SEC01 rule 1 in any letter case: self-add, self-lead, own-row change and removal → 403 audited; nothing written', async () => {
  const t = await team();
  const daIo = await fx.persona(['DEPARTMENT_ADMIN', 'INVESTIGATING_OFFICER'], [t.d1.id]);
  for (const [label, me] of SPELLINGS(daIo.id)) {
    const selfAdd = await add(daIo, t.caseId, me, 'INVESTIGATOR', t.d1.id);
    assert.deepEqual([selfAdd.status, selfAdd.body.code], [403, 'SELF_MODIFICATION_FORBIDDEN'], `self-add ${label}`);
    await assertDenied(selfAdd, 'case.member_add', 'SELF_MODIFICATION_FORBIDDEN', 'case.member:manage');
    const selfLead = await swap(daIo, t.caseId, { newLeadUserId: me, viaDepartmentId: t.d1.id, previousLeadNewRole: 'INVESTIGATOR', reason: 'x' });
    assert.deepEqual([selfLead.status, selfLead.body.code], [403, 'SELF_MODIFICATION_FORBIDDEN'], `self-lead ${label}`);
    await assertDenied(selfLead, 'case.lead_assign', 'SELF_MODIFICATION_FORBIDDEN', 'case.lead:assign');
  }
  assert.deepEqual((await openRows(t.caseId)).map((m) => [m.userId, m.caseRole]), [[t.io1.id, 'LEAD_INVESTIGATOR']], 'nothing written');
  assert.deepEqual((await eventsOf(t.caseId)).map((e) => e.eventType), ['CASE_CREATED'], 'no history');

  // the same person as a member (added by the lead): own row in any spelling of the member AND case ids
  const added = await add(t.io1, t.caseId, daIo.id, 'INVESTIGATOR', t.d1.id);
  assert.equal(added.status, 201);
  for (const [label, mid] of SPELLINGS(added.body.id)) {
    const [, cid] = SPELLINGS(t.caseId).find(([l]) => l === label)!;
    const change = await call(daIo, `/api/v1/cases/${cid}/members/${mid}`, { method: 'PATCH', body: { responsibility: 'mine' } });
    assert.deepEqual([change.status, change.body.code], [403, 'SELF_MODIFICATION_FORBIDDEN'], `own change ${label}`);
    await assertDenied(change, 'case.member_role_change', 'SELF_MODIFICATION_FORBIDDEN', 'case.member:manage');
    const rm = await remove(daIo, cid, mid);
    assert.deepEqual([rm.status, rm.body.code], [403, 'SELF_MODIFICATION_FORBIDDEN'], `own removal ${label}`);
    await assertDenied(rm, 'case.member_remove', 'SELF_MODIFICATION_FORBIDDEN', 'case.member:manage');
  }
  // a DA who is the lead cannot hand the lead to someone else either (they would change their own row)
  const own = await call(daIo, '/api/v1/cases', { method: 'POST', body: { title: `Synthetic ${uniq()}`, categoryId: otherCategoryId, owningDepartmentId: t.d1.id } });
  assert.equal(own.status, 201);
  const handOff = await swap(daIo, own.body.id, { newLeadUserId: t.ioB.id.toUpperCase(), viaDepartmentId: t.d1.id, previousLeadNewRole: 'REMOVE', reason: 'x' });
  assert.deepEqual([handOff.status, handOff.body.code], [403, 'SELF_MODIFICATION_FORBIDDEN']);
  const rows = await openRows(t.caseId);
  assert.deepEqual(rows.find((m) => m.userId === daIo.id)?.caseRole, 'INVESTIGATOR', 'own row unchanged');
  assert.equal(rows.length, 2);
});

test('T-CASE-SEC02 other users in any case work as before (stored canonical); repeats detected; F-3: current lead in any case → 409, no 500', async () => {
  const t = await team();
  // add another user with an upper-case user id, department id and case id
  const up = await add(t.io1, t.caseId.toUpperCase(), t.po1.id.toUpperCase(), 'INVESTIGATOR', t.d1.id.toUpperCase());
  assert.equal(up.status, 201, JSON.stringify(up.body));
  assert.deepEqual([up.body.user.id, up.body.viaDepartment.id], [t.po1.id, t.d1.id], 'canonical ids in the response');
  const row = await db.caseMember.findUniqueOrThrow({ where: { id: up.body.id } });
  assert.deepEqual([row.userId, row.viaDepartmentId, row.caseId], [t.po1.id, t.d1.id, t.caseId]);
  const a = await auditFor(up.requestId);
  assert.deepEqual(a[0].metadata, { memberId: up.body.id, userId: t.po1.id, caseRole: 'INVESTIGATOR', viaDepartmentId: t.d1.id, crossDepartment: false }, 'audit holds canonical ids');
  for (const [label, id] of SPELLINGS(t.po1.id)) {
    const again = await add(t.io1, t.caseId, id, 'CONTRIBUTOR', t.d1.id);
    assert.deepEqual([again.status, again.body.code], [409, 'CASE_MEMBER_ALREADY_ACTIVE'], `repeat ${label}`);
  }
  const inel = await add(t.io1, t.caseId, t.fe2.id.toUpperCase(), 'REVIEWER', t.d2.id.toUpperCase());
  assert.deepEqual([inel.status, inel.body.code, inel.body.errors[0].code], [422, 'USER_NOT_ELIGIBLE', 'ROLE_NOT_HELD']);

  // F-3: the current lead named as new lead, in every spelling → the designed 409, nothing written
  for (const [label, lead] of SPELLINGS(t.io1.id)) {
    const r = await swap(t.da1, t.caseId, { newLeadUserId: lead, viaDepartmentId: t.d1.id, previousLeadNewRole: 'REMOVE', reason: 'x' });
    assert.deepEqual([r.status, r.body.code], [409, 'CASE_MEMBER_ALREADY_ACTIVE'], `same lead ${label}`);
    assert.deepEqual(await auditFor(r.requestId), [], 'repeat conflict: unaudited (as in lowercase)');
    assert.equal(await db.caseEvent.count({ where: { requestId: r.requestId } }), 0);
  }
  assert.deepEqual((await openRows(t.caseId)).filter((m) => m.caseRole === 'LEAD_INVESTIGATOR').map((m) => m.userId), [t.io1.id]);
  const badLead = await swap(t.da1, t.caseId, { newLeadUserId: t.po1.id.toUpperCase(), viaDepartmentId: t.d1.id, previousLeadNewRole: 'REMOVE', reason: 'x' });
  assert.deepEqual([badLead.status, badLead.body.errors?.[0]?.code], [422, 'ROLE_NOT_HELD'], 'ineligible new lead');

  // a legitimate swap with mixed-case ids, raced against another DA's swap: exactly one lead
  const [, mixedB] = SPELLINGS(t.ioB.id)[2];
  const [, mixedC] = SPELLINGS(t.ioC.id)[2];
  const da2 = await fx.persona(['DEPARTMENT_ADMIN'], [t.d1.id]);
  const both = await Promise.all([
    swap(t.da1, t.caseId, { newLeadUserId: mixedB, viaDepartmentId: t.d1.id.toUpperCase(), previousLeadNewRole: 'INVESTIGATOR', reason: 'a' }),
    swap(da2, t.caseId, { newLeadUserId: mixedC, viaDepartmentId: t.d1.id, previousLeadNewRole: 'INVESTIGATOR', reason: 'b' }),
  ]);
  assert.deepEqual(both.map((r) => r.status), [200, 200], JSON.stringify(both.map((r) => r.body)));
  const leads = (await openRows(t.caseId)).filter((m) => m.caseRole === 'LEAD_INVESTIGATOR');
  assert.equal(leads.length, 1, 'exactly one open lead');
  assert.ok([t.ioB.id, t.ioC.id].includes(leads[0].userId));
  assert.ok(both.every((r) => r.body.lead.user.id === r.body.lead.user.id.toLowerCase()), 'canonical ids in the responses');
});

// ---------------------------------------------------------------- remediation F-4 (permanent tests for the audit probes) and F-6

/** F-6: the DENIED row of a refused add / lead swap names the intended target (canonical ids) besides the permission. */
async function assertTarget(r: Res, expected: Record<string, string>) {
  const a = await auditFor(r.requestId);
  assert.equal(a.length, 1, JSON.stringify(r.body));
  assert.deepEqual(a[0].metadata, expected);
}

test('T-CASE-F4a (probe P6) SA, AUDITOR and DA-only users are never eligible: every case role and the lead → 422 ROLE_NOT_HELD, audited naming the target', async () => {
  const t = await team();
  const daOnly = await fx.persona(['DEPARTMENT_ADMIN'], [t.d1.id]);
  const targets: Array<[string, FxUser]> = [['SUPER_ADMIN', sa], ['AUDITOR', aud], ['DA-only', daOnly]];
  for (const [label, u] of targets) {
    for (const role of ['INVESTIGATOR', 'CONTRIBUTOR', 'REVIEWER', 'RESTRICTED_VIEWER']) {
      const r = await add(t.io1, t.caseId, u.id, role, t.d1.id);
      assert.deepEqual([r.status, r.body.code, r.body.errors?.[0]?.code, r.body.errors?.[0]?.field], [422, 'USER_NOT_ELIGIBLE', 'ROLE_NOT_HELD', 'userId'], `${label} as ${role}`);
      await assertDenied(r, 'case.member_add', 'ROLE_NOT_HELD', 'case.member:manage');
      await assertTarget(r, { userId: u.id, viaDepartmentId: t.d1.id, permission: 'case.member:manage' });
    }
    const l = await swap(t.da1, t.caseId, { newLeadUserId: u.id, viaDepartmentId: t.d1.id, previousLeadNewRole: 'INVESTIGATOR', reason: 'synthetic' });
    assert.deepEqual([l.status, l.body.code, l.body.errors?.[0]?.code, l.body.errors?.[0]?.field], [422, 'USER_NOT_ELIGIBLE', 'ROLE_NOT_HELD', 'newLeadUserId'], `${label} as lead`);
    await assertDenied(l, 'case.lead_assign', 'ROLE_NOT_HELD', 'case.lead:assign');
    await assertTarget(l, { newLeadUserId: u.id, viaDepartmentId: t.d1.id, permission: 'case.lead:assign' });
  }
  assert.deepEqual((await openRows(t.caseId)).map((m) => [m.userId, m.caseRole]), [[t.io1.id, 'LEAD_INVESTIGATOR']], 'nothing written; lead unchanged');
  assert.deepEqual((await eventsOf(t.caseId)).map((e) => e.eventType), ['CASE_CREATED'], 'no history');
});

test('T-CASE-F4b (probe P7) one user in two departments is judged per via-department', async () => {
  const t = await team();
  // PO in d1 (the owning department) and FE in d2
  const mm = await fx.persona(['POLICE_OFFICER'], [t.d1.id]);
  await fx.member(mm.id, t.d2.id);
  await fx.grant(mm.id, 'FORENSIC_EXPERT', t.d2.id);

  const invViaD2 = await add(t.io1, t.caseId, mm.id, 'INVESTIGATOR', t.d2.id);
  assert.deepEqual([invViaD2.status, invViaD2.body.errors?.[0]?.code], [422, 'ROLE_NOT_HELD'], 'PO is held in d1, not d2');
  await assertDenied(invViaD2, 'case.member_add', 'ROLE_NOT_HELD', 'case.member:manage');
  const revViaD1 = await add(t.io1, t.caseId, mm.id, 'REVIEWER', t.d1.id);
  assert.deepEqual([revViaD1.status, revViaD1.body.errors?.[0]?.code], [422, 'ROLE_NOT_HELD'], 'neither role qualifies for REVIEWER');

  const fe = await add(t.io1, t.caseId, mm.id, 'CONTRIBUTOR', t.d2.id);
  assert.equal(fe.status, 201, JSON.stringify(fe.body));
  assert.deepEqual([fe.body.viaDepartment.id, fe.body.effective], [t.d2.id, true]);
  assert.equal(((await auditFor(fe.requestId))[0].metadata as Record<string, unknown>).crossDepartment, true);
  // the row qualifies through d2 only: INVESTIGATOR through d2 is refused, although mm holds PO in d1
  const toInv = await call(t.io1, `/api/v1/cases/${t.caseId}/members/${fe.body.id}`, { method: 'PATCH', body: { caseRole: 'INVESTIGATOR' } });
  assert.deepEqual([toInv.status, toInv.body.errors?.[0]?.code, toInv.body.errors?.[0]?.field], [422, 'ROLE_NOT_HELD', 'caseRole']);
  await assertDenied(toInv, 'case.member_role_change', 'ROLE_NOT_HELD', 'case.member:manage');
  assert.equal((await db.caseMember.findUniqueOrThrow({ where: { id: fe.body.id } })).removedAt, null, 'row unchanged');

  // revoking FE in d2 makes that row ineffective; the d1 role is untouched
  await db.userRoleAssignment.updateMany({ where: { userId: mm.id, departmentId: t.d2.id, revokedAt: null }, data: { revokedAt: new Date(), revokeReason: 'synthetic', revokeCause: 'MANUAL' } });
  let list = await call(t.io1, `/api/v1/cases/${t.caseId}/members`);
  assert.deepEqual(list.body.data.filter((m: any) => m.user.id === mm.id).map((m: any) => [m.viaDepartment.id, m.effective]), [[t.d2.id, false]]);
  assert.equal((await remove(t.io1, t.caseId, fe.body.id)).status, 204);
  const inv = await add(t.io1, t.caseId, mm.id, 'INVESTIGATOR', t.d1.id);
  assert.equal(inv.status, 201, JSON.stringify(inv.body));
  assert.equal(((await auditFor(inv.requestId))[0].metadata as Record<string, unknown>).crossDepartment, false);
  list = await call(t.io1, `/api/v1/cases/${t.caseId}/members`);
  assert.deepEqual(list.body.data.filter((m: any) => m.user.id === mm.id).map((m: any) => [m.caseRole, m.viaDepartment.id, m.effective]), [['INVESTIGATOR', t.d1.id, true]]);
});

test('T-CASE-F4c (probe P9) concurrent removal of the same member → one 204, one 404 (unaudited); closed once', async () => {
  const t = await team();
  const added = await add(t.io1, t.caseId, t.fe2.id, 'CONTRIBUTOR', t.d2.id);
  assert.equal(added.status, 201);
  const both = await Promise.all([remove(t.io1, t.caseId, added.body.id, 'by the lead'), remove(t.da1, t.caseId, added.body.id, 'by the DA')]);
  assert.deepEqual(both.map((r) => r.status).sort(), [204, 404]);
  const winner = both.find((r) => r.status === 204)!;
  const loser = both.find((r) => r.status === 404)!;
  assert.equal(loser.body.code, 'CASE_MEMBER_NOT_FOUND');
  assert.deepEqual(await auditFor(loser.requestId), [], 'the loser is an unknown-row 404: unaudited');
  assert.deepEqual((await auditFor(winner.requestId)).map((a) => [a.action, a.outcome]), [['case.member_remove', 'SUCCESS']]);
  const row = await db.caseMember.findUniqueOrThrow({ where: { id: added.body.id } });
  assert.equal(row.endCause, 'REMOVED');
  assert.equal(row.removedById, winner === both[0] ? t.io1.id : t.da1.id, 'closed by the winner');
  assert.equal((await eventsOf(t.caseId)).filter((e) => e.eventType === 'MEMBER_REMOVED').length, 1, 'one history row');
  assert.deepEqual((await openRows(t.caseId)).map((m) => m.caseRole), ['LEAD_INVESTIGATOR']);
});

test('T-CASE-F4d (probe P10) CLOSED case whose owning department is INACTIVE: removal → 409 DEPARTMENT_INACTIVE (C-9 before Q-32), audited; allowed again once ACTIVE', async () => {
  const t = await team();
  const added = await add(t.io1, t.caseId, t.fe2.id, 'CONTRIBUTOR', t.d2.id);
  assert.equal(added.status, 201);
  await closeCase(t);
  await fx.setDepartmentStatus(t.d1.id, 'INACTIVE');
  try {
    const r = await remove(t.io1, t.caseId, added.body.id);
    assert.deepEqual([r.status, r.body.code], [409, 'DEPARTMENT_INACTIVE']);
    await assertDenied(r, 'case.member_remove', 'DEPARTMENT_INACTIVE', 'case.member:manage');
    const byDa = await remove(t.da1, t.caseId, added.body.id);
    assert.deepEqual([byDa.status, byDa.body.code], [404, 'CASE_NOT_FOUND'], "the DA's view stops (D-3)");
    assert.equal((await db.caseMember.findUniqueOrThrow({ where: { id: added.body.id } })).removedAt, null, 'row still open');
  } finally {
    await fx.setDepartmentStatus(t.d1.id, 'ACTIVE');
  }
  const ok = await remove(t.io1, t.caseId, added.body.id);
  assert.equal(ok.status, 204, 'Q-32: removal on a CLOSED case is permitted');
});

test('T-CASE-F6 refused adds and lead swaps record the intended target (canonical ids) on the DENIED row; successes unchanged', async () => {
  const t = await team();
  const up = (id: string) => id.toUpperCase();
  // policy refusal: not a case member (hidden case)
  const hidden = await add(t.out, t.caseId, t.po1.id, 'INVESTIGATOR', t.d1.id);
  assert.deepEqual([hidden.status, hidden.body.code], [404, 'CASE_NOT_FOUND']);
  await assertTarget(hidden, { userId: t.po1.id, viaDepartmentId: t.d1.id, permission: 'case.member:manage' });
  // case-role refusal: a non-lead member
  await add(t.io1, t.caseId, t.ioB.id, 'INVESTIGATOR', t.d1.id);
  const notLead = await add(t.ioB, t.caseId, t.po1.id, 'INVESTIGATOR', t.d1.id);
  assert.equal(notLead.status, 403);
  await assertTarget(notLead, { userId: t.po1.id, viaDepartmentId: t.d1.id, permission: 'case.member:manage' });
  // rule 1 with upper-case ids: the row names the canonical (lowercase) target
  const self = await add(t.da1, t.caseId, up(t.da1.id), 'INVESTIGATOR', up(t.d1.id));
  assert.deepEqual([self.status, self.body.code], [403, 'SELF_MODIFICATION_FORBIDDEN']);
  await assertTarget(self, { userId: t.da1.id, viaDepartmentId: t.d1.id, permission: 'case.member:manage' });
  // ineligible (cross-department), upper-case
  const cross = await add(t.io1, t.caseId, up(t.io2.id), 'INVESTIGATOR', up(t.d2.id));
  assert.deepEqual([cross.status, cross.body.errors?.[0]?.code], [422, 'CROSS_DEPARTMENT_NOT_ALLOWED']);
  await assertTarget(cross, { userId: t.io2.id, viaDepartmentId: t.d2.id, permission: 'case.member:manage' });
  // lead swap refusals: by the lead (not a DA: case-policy 403), self, cross-department
  const byLead = await swap(t.io1, t.caseId, { newLeadUserId: t.ioC.id, viaDepartmentId: t.d1.id, previousLeadNewRole: 'INVESTIGATOR', reason: 'x' });
  assert.deepEqual([byLead.status, byLead.body.code], [403, 'CASE_ROLE_FORBIDDEN']);
  await assertTarget(byLead, { newLeadUserId: t.ioC.id, viaDepartmentId: t.d1.id, permission: 'case.lead:assign' });
  const swapSelf = await swap(t.da1, t.caseId, { newLeadUserId: up(t.da1.id), viaDepartmentId: t.d1.id, previousLeadNewRole: 'INVESTIGATOR', reason: 'x' });
  assert.deepEqual([swapSelf.status, swapSelf.body.code], [403, 'SELF_MODIFICATION_FORBIDDEN']);
  await assertTarget(swapSelf, { newLeadUserId: t.da1.id, viaDepartmentId: t.d1.id, permission: 'case.lead:assign' });
  const swapCross = await swap(t.da1, t.caseId, { newLeadUserId: t.io2.id, viaDepartmentId: up(t.d2.id), previousLeadNewRole: 'INVESTIGATOR', reason: 'x' });
  assert.deepEqual([swapCross.status, swapCross.body.errors?.[0]?.code], [422, 'CROSS_DEPARTMENT_NOT_ALLOWED']);
  await assertTarget(swapCross, { newLeadUserId: t.io2.id, viaDepartmentId: t.d2.id, permission: 'case.lead:assign' });
  // read-only state
  await closeCase(t);
  const ro = await add(t.io1, t.caseId, t.po1.id, 'INVESTIGATOR', t.d1.id);
  assert.deepEqual([ro.status, ro.body.code], [409, 'CASE_READ_ONLY']);
  await assertTarget(ro, { userId: t.po1.id, viaDepartmentId: t.d1.id, permission: 'case.member:manage' });
  // unaudited repeats stay unaudited; the lead and members are unchanged
  assert.deepEqual((await openRows(t.caseId)).map((m) => [m.userId, m.caseRole]), [[t.io1.id, 'LEAD_INVESTIGATOR'], [t.ioB.id, 'INVESTIGATOR']]);
});

// ---------------------------------------------------------------- remediation F-5 (eligible-members: a search, never a directory)

test('T-CASE-F5a eligible-members: q is required and trimmed (2–100, no NUL); limit ≤ 20; no sort; validation before any answer', async () => {
  const t = await team();
  const url = (qs: string) => `/api/v1/cases/${t.caseId}/eligible-members?caseRole=CONTRIBUTOR${qs}`;
  const bad: Array<[string, string]> = [
    ['', 'q missing'], ['&q=', 'q empty'], ['&q=%20%20%20', 'q whitespace only'], ['&q=%09%0A', 'q tabs and newlines only'],
    ['&q=a', 'q one character'], ['&q=%20a%20%20', 'q one character after trimming'], [`&q=${'a'.repeat(101)}`, 'q over 100'],
    ['&q=ab%00cd', 'q with NUL'], ['&q=ab&q=cd', 'q repeated'],
    ['&q=synthetic&limit=21', 'limit over 20'], ['&q=synthetic&limit=100', 'limit 100 (the generic cap) is too large here'],
    ['&q=synthetic&limit=0', 'limit 0'], ['&q=synthetic&offset=10001', 'offset over 10 000'], ['&q=synthetic&sort=fullName', 'sort is not offered'],
  ];
  for (const [qs, label] of bad) {
    const r = await call(t.io1, url(qs));
    assert.deepEqual([r.status, r.body.code], [400, 'VALIDATION_FAILED'], label);
    assert.deepEqual(await auditFor(r.requestId), [], `${label}: a validation error writes no audit row`);
  }
  // validation comes first for every caller: a non-member learns nothing more from a bad query than a member
  const outsider = await call(t.out, url('&q=%20'));
  assert.equal(outsider.status, 400);
  const ok20 = await call(t.io1, url(`&q=${encodeURIComponent(t.fe2.username)}&limit=20`));
  assert.deepEqual([ok20.status, ok20.body.page.limit], [200, 20]);
  const def = await call(t.io1, url(`&q=${encodeURIComponent('  ' + t.fe2.username + '  ')}`));
  assert.deepEqual([def.status, def.body.page.limit, def.body.data.map((x: any) => x.user.id)], [200, 20, [t.fe2.id]], 'q is trimmed; default limit 20');
  // LIKE wildcards are literal: "%%" and "__" match nothing (not everything)
  for (const w of ['%%', '__']) {
    const r = await call(t.io1, url(`&q=${encodeURIComponent(w)}`));
    assert.deepEqual([r.status, r.body.page.total], [200, 0], `wildcard ${w}`);
  }
});

test('T-CASE-F5b eligible-members returns only eligible (user, via-department) pairings, with no other memberships, roles or directory data; paging and search', async () => {
  const t = await team();
  const tag = `zf5${uniq()}`;
  const tagged = async (u: FxUser, n: number) => { await db.user.update({ where: { id: u.id }, data: { designation: `${tag} ${n}` } }); return u; };
  const d3 = await fx.department();
  // eligible for CONTRIBUTOR: three FEs (two departments) and one PO of the owning department
  const feA = await tagged(await fx.persona(['FORENSIC_EXPERT'], [t.d2.id]), 1);
  const feB = await tagged(await fx.persona(['FORENSIC_EXPERT'], [t.d2.id]), 2);
  const feC = await tagged(await fx.persona(['FORENSIC_EXPERT'], [d3.id]), 3);
  const poD1 = await tagged(await fx.persona(['POLICE_OFFICER'], [t.d1.id]), 4);
  // an IO of the owning department who also belongs to d3 as FE: an INVESTIGATOR through d1, a CONTRIBUTOR through d3
  const mixed = await tagged(await fx.persona(['INVESTIGATING_OFFICER'], [t.d1.id]), 5);
  await fx.member(mixed.id, d3.id);
  await fx.grant(mixed.id, 'FORENSIC_EXPERT', d3.id);
  // never eligible, although they carry the tag
  const gone = await tagged(await fx.persona(['FORENSIC_EXPERT'], [t.d2.id]), 6);
  await deactivateDirectly(db, [gone.id], 'synthetic');
  const revoked = await tagged(await fx.persona(['FORENSIC_EXPERT'], [t.d2.id]), 7);
  await db.userRoleAssignment.updateMany({ where: { userId: revoked.id, revokedAt: null }, data: { revokedAt: new Date(), revokeReason: 'synthetic', revokeCause: 'MANUAL' } });
  const saT = await tagged(await fx.persona(['SUPER_ADMIN']), 8);
  const audT = await tagged(await fx.persona(['AUDITOR']), 9);
  const daT = await tagged(await fx.persona(['DEPARTMENT_ADMIN'], [t.d2.id]), 10);
  const prT = await tagged(await fx.persona(['PROSECUTOR'], [t.d2.id]), 11);
  const ioD2 = await tagged(await fx.persona(['INVESTIGATING_OFFICER'], [t.d2.id]), 12);
  const d4 = await fx.department();
  const inactiveDept = await tagged(await fx.persona(['FORENSIC_EXPERT'], [d4.id]), 13);
  await fx.setDepartmentStatus(d4.id, 'INACTIVE');

  const search = async (who: FxUser, caseRole: string, extra = '') => {
    const r = await call(who, `/api/v1/cases/${t.caseId}/eligible-members?caseRole=${caseRole}&q=${tag}${extra}`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r;
  };
  const pairs = (r: Res) => r.body.data.map((x: any) => [x.user.id, x.viaDepartment.id]);

  // CONTRIBUTOR: PO of the owning department first, then the FEs of any department (each through its FE department)
  const contrib = await search(t.io1, 'CONTRIBUTOR');
  assert.equal(contrib.body.page.total, 5);
  assert.deepEqual(new Set(pairs(contrib).map((p: string[]) => p.join('/'))), new Set([
    [poD1.id, t.d1.id], [feA.id, t.d2.id], [feB.id, t.d2.id], [feC.id, d3.id], [mixed.id, d3.id],
  ].map((p) => p.join('/'))));
  assert.deepEqual(pairs(contrib)[0], [poD1.id, t.d1.id], 'owning department first');
  // INVESTIGATOR: same department only; `mixed` appears once, through d1, with nothing about d3
  const inv = await search(t.da1, 'INVESTIGATOR');
  assert.deepEqual(pairs(inv).sort(), [[mixed.id, t.d1.id], [poD1.id, t.d1.id]].sort());
  const mixedRow = JSON.stringify(inv.body.data.find((x: any) => x.user.id === mixed.id));
  assert.ok(!mixedRow.includes(d3.id) && !mixedRow.includes(d3.code), 'no unrelated membership of the user');
  assert.ok(!JSON.stringify(inv.body).includes(ioD2.id), 'an IO of another department is not an INVESTIGATOR candidate');
  // REVIEWER and RESTRICTED_VIEWER: only the matching role
  assert.deepEqual(pairs(await search(t.io1, 'REVIEWER')), [[prT.id, t.d2.id]]);
  assert.deepEqual(pairs(await search(t.io1, 'RESTRICTED_VIEWER')), []);
  // the ineligible never appear, for any role
  for (const role of ['INVESTIGATOR', 'CONTRIBUTOR', 'REVIEWER', 'RESTRICTED_VIEWER', 'LEAD_INVESTIGATOR']) {
    const body = JSON.stringify((await search(t.io1, role)).body);
    for (const u of [gone, revoked, saT, audT, daT, inactiveDept]) assert.ok(!body.includes(u.id), `${role}: ${u.username} must not appear`);
  }
  // response shape: exactly these fields; never e-mail, roles, other memberships, status or Keycloak data
  for (const row of contrib.body.data) {
    assert.deepEqual(Object.keys(row).sort(), ['currentCaseRole', 'user', 'viaDepartment']);
    assert.deepEqual(Object.keys(row.user).sort(), ['designation', 'fullName', 'id', 'username']);
    assert.deepEqual(Object.keys(row.viaDepartment).sort(), ['code', 'id', 'name']);
  }
  assert.deepEqual(Object.keys(contrib.body.page).sort(), ['limit', 'offset', 'total']);
  // paging: limit 2 over the 5 CONTRIBUTOR rows, the same total, every row once
  const seen: string[] = [];
  for (const offset of [0, 2, 4]) {
    const r = await search(t.io1, 'CONTRIBUTOR', `&limit=2&offset=${offset}`);
    assert.deepEqual([r.body.page.limit, r.body.page.offset, r.body.page.total], [2, offset, 5]);
    seen.push(...pairs(r).map((p: string[]) => p.join('/')));
  }
  assert.equal(seen.length, 5);
  assert.equal(new Set(seen).size, 5, 'no row twice');
  assert.deepEqual((await search(t.io1, 'CONTRIBUTOR', '&offset=5')).body.data, []);
  // search fields: username, full name, designation; case-insensitive
  const byUser = await call(t.io1, `/api/v1/cases/${t.caseId}/eligible-members?caseRole=CONTRIBUTOR&q=${encodeURIComponent(feA.username.toUpperCase())}`);
  assert.deepEqual(pairs(byUser), [[feA.id, t.d2.id]]);
  const full = (await db.user.findUniqueOrThrow({ where: { id: feB.id } })).fullName;
  assert.deepEqual(pairs(await call(t.io1, `/api/v1/cases/${t.caseId}/eligible-members?caseRole=CONTRIBUTOR&q=${encodeURIComponent(full)}`)), [[feB.id, t.d2.id]]);
  // the current case role is shown once assigned
  await add(t.io1, t.caseId, feA.id, 'CONTRIBUTOR', t.d2.id);
  assert.equal((await search(t.io1, 'CONTRIBUTOR')).body.data.find((x: any) => x.user.id === feA.id).currentCaseRole, 'CONTRIBUTOR');
});

test('T-CASE-F5c eligible-members authorization and IDOR: lead and owning DA only; everyone else 404 or 403 (audited); no data in refusals', async () => {
  const t = await team();
  const q = `&q=${encodeURIComponent(t.fe2.username)}`;
  const url = (caseId: string) => `/api/v1/cases/${caseId}/eligible-members?caseRole=CONTRIBUTOR${q}`;
  assert.equal((await call(t.io1, url(t.caseId))).status, 200, 'the lead');
  assert.equal((await call(t.da1, url(t.caseId))).status, 200, 'the DA of the owning department');
  await add(t.io1, t.caseId, t.po1.id, 'INVESTIGATOR', t.d1.id);
  await add(t.io1, t.caseId, t.pr2.id, 'REVIEWER', t.d2.id);
  await add(t.io1, t.caseId, t.ca2.id, 'RESTRICTED_VIEWER', t.d2.id);
  for (const [label, who] of [['INVESTIGATOR', t.po1], ['REVIEWER', t.pr2], ['RESTRICTED_VIEWER', t.ca2]] as const) {
    const r = await call(who, url(t.caseId));
    assert.deepEqual([r.status, r.body.code], [403, 'CASE_ROLE_FORBIDDEN'], label);
    assert.equal(r.body.data, undefined, `${label}: no data`);
    await assertDenied(r, 'case.read', 'CASE_ROLE_FORBIDDEN', 'case.member:manage');
  }
  const otherDa = await fx.persona(['DEPARTMENT_ADMIN'], [t.d2.id]);
  for (const [label, who] of [['SA', sa], ['AUDITOR', aud], ['non-member of the department', t.out], ['DA of another department', otherDa], ['IO of another department', t.io2]] as const) {
    const r = await call(who, url(t.caseId));
    assert.deepEqual([r.status, r.body.code, r.body.data], [404, 'CASE_NOT_FOUND', undefined], label);
    assert.deepEqual((await auditFor(r.requestId)).map((a) => [a.action, a.outcome]), [['case.read', 'DENIED']], label);
  }
  const random = await call(t.io1, url(randomUUID()));
  assert.deepEqual([random.status, random.body.code], [404, 'CASE_NOT_FOUND']);
  // another case of the same lead does not widen this one: the lead of case 2 cannot search case 1
  const other = await call(t.io2, '/api/v1/cases', { method: 'POST', body: { title: `Synthetic case ${uniq()}`, categoryId: otherCategoryId, owningDepartmentId: t.d2.id } });
  assert.equal(other.status, 201);
  assert.equal((await call(t.io2, url(other.body.id))).status, 200);
  assert.equal((await call(t.io2, url(t.caseId))).status, 404);
  // upper-case case id: the same answers (canonical)
  assert.equal((await call(t.io1, url(t.caseId.toUpperCase()))).status, 200);
  assert.equal((await call(t.io2, url(t.caseId.toUpperCase()))).status, 404);
});
