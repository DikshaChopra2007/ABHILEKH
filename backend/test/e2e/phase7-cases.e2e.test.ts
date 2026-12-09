// T-CASE-E / T-CAT-E (Phase 7 M2) over real HTTP on the isolated test stack (test
// PostgreSQL; fake OIDC issuer). Case creation, retrieval, listing and metadata update,
// and the case-category routes, verified against database rows:
//   - creation (T-CASE-01…04): IO only, in its own ACTIVE department; creator = the only
//     LEAD row; reference format; history and audit in the same transaction; fault
//     injection rolls everything back and leaves no gap in the numbering;
//   - validation and mass assignment (T-CASE-03, T-AUTHZ-16), Unicode in code points;
//   - visibility (T-AUTHZ-02, 03, 11, 12, 23): 404 for non-members, SA, AUDITOR and random
//     ids, identical bodies; DA of the owning department sees metadata; RESTRICTED_VIEWER
//     gets summary fields only; listing = what GET allows, for every persona;
//   - update (T-CASE-05, 13): If-Match 428/412, LEAD/INVESTIGATOR only, CLOSED/archived
//     read-only, C-9 owning department INACTIVE, full text in history, cut copy in audit;
//   - search, filter, sort and paging (T-CASE-10);
//   - categories (T-CAT-E): Super Admin manages, OTHER protected, inactive refused on cases.
// Fixture rows (cases, members) are written directly through the app's Prisma client;
// the code under test writes history and audit.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { CaseCategoriesController, CasesController } from '../../src/modules/cases/cases.controller';
import { REQUIRED_PERMISSION, type PermissionRequirement } from '../../src/security/authorization/require-permission.decorator';
import { PrismaService } from '../../src/platform/database/prisma.service';
import { CasesService } from '../../src/modules/cases/cases.service';
import { AuditService } from '../../src/security/audit/audit.service';
import type { Actor } from '../../src/security/auth/actor';
import type { CaseRole } from '../../src/security/authorization/case-role-matrix';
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

async function call(who: FxUser, path: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}) {
  const token = await fake.token({ sub: who.sub });
  const r = await fetch(s.url(path), {
    method: init.method ?? 'GET',
    headers: { authorization: `Bearer ${token}`, ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}), ...init.headers },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : undefined, etag: r.headers.get('etag'), location: r.headers.get('location'), requestId: r.headers.get('x-request-id')! };
}
const auditFor = (requestId: string) => db.auditEvent.findMany({ where: { requestId, action: { not: 'auth.login' } }, orderBy: { id: 'asc' } });
const eventsOf = (caseId: string) => db.caseEvent.findMany({ where: { caseId }, orderBy: { id: 'asc' } });
const uniq = () => Math.random().toString(16).slice(2, 10);
const REF = (code: string) => new RegExp(`^${code}-\\d{4}-\\d{6,}$`);

/** A department with an IO (who creates cases) and the usual personas around it. */
async function world() {
  const d1 = await fx.department();
  const d2 = await fx.department();
  const io1 = await fx.persona(['INVESTIGATING_OFFICER'], [d1.id]);
  return { d1, d2, io1 };
}

async function createCase(who: FxUser, departmentId: string, extra: Record<string, unknown> = {}) {
  const r = await call(who, '/api/v1/cases', { method: 'POST', body: { title: `Synthetic case ${uniq()}`, categoryId: otherCategoryId, owningDepartmentId: departmentId, ...extra } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body as { id: string; referenceNumber: string; title: string; rowVersion: number };
}

/** Fixture: an active case_members row (G-6 checks eligibility). */
const addMember = (caseId: string, userId: string, caseRole: CaseRole, viaDepartmentId: string, assignedById: string) =>
  db.caseMember.create({ data: { caseId, userId, caseRole, viaDepartmentId, assignedById } });

// ---------------------------------------------------------------- creation

test('T-CASE-01 IO creates a case: 201, NEW, reference, creator is the only (LEAD) member, history and audit', async () => {
  const { d1, io1 } = await world();
  const r = await call(io1, '/api/v1/cases', { method: 'POST', body: { title: '  Synthetic fraud  ', description: 'details', categoryId: otherCategoryId, owningDepartmentId: d1.id, priority: 'HIGH' } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const c = r.body;
  assert.match(c.referenceNumber, REF(d1.code));
  assert.equal(c.status, 'NEW');
  assert.equal(c.title, 'Synthetic fraud', 'trimmed');
  assert.equal(c.priority, 'HIGH');
  assert.equal(c.myCaseRole, 'LEAD_INVESTIGATOR');
  assert.equal(c.lead.userId, io1.id);
  assert.equal(c.createdBy.userId, io1.id);
  assert.equal(c.documentCount, 0);
  assert.deepEqual([c.owningDepartment.id, c.category.code, c.isArchived, c.rowVersion], [d1.id, 'OTHER', false, 1]);
  assert.equal(r.etag, '"1"');
  assert.equal(r.location, `/api/v1/cases/${c.id}`);

  const members = await db.caseMember.findMany({ where: { caseId: c.id } });
  assert.deepEqual(members.map((m) => [m.userId, m.caseRole, m.viaDepartmentId, m.assignedById, m.removedAt]), [[io1.id, 'LEAD_INVESTIGATOR', d1.id, io1.id, null]]);
  const ev = await eventsOf(c.id);
  assert.deepEqual(ev.map((e) => [e.eventType, e.actorUserId, e.requestId]), [['CASE_CREATED', io1.id, r.requestId]]);
  assert.equal((ev[0].details as Record<string, unknown>).description, 'details');
  const a = await auditFor(r.requestId);
  assert.deepEqual(a.map((x) => [x.action, x.outcome, x.caseId, x.departmentId, x.resourceType, x.resourceId]), [['case.create', 'SUCCESS', c.id, d1.id, 'CASE', c.id]]);
  assert.deepEqual(a[0].metadata, { referenceNumber: c.referenceNumber, categoryCode: 'OTHER', priority: 'HIGH' });

  // the default priority, and the next reference in the same department is the next number
  const c2 = await createCase(io1, d1.id);
  assert.equal(c2.referenceNumber.split('-')[1], c.referenceNumber.split('-')[1]);
  assert.equal(Number(c2.referenceNumber.split('-')[2]), Number(c.referenceNumber.split('-')[2]) + 1);
  assert.equal((await db.case.findUniqueOrThrow({ where: { id: c2.id } })).priority, 'MEDIUM');
});

test('T-CASE-01b / T-AUTHZ-16 leadUserId and server-controlled fields → 400; nothing created', async () => {
  const { d1, io1 } = await world();
  const title = `Mass ${uniq()}`;
  for (const extra of [{ leadUserId: io1.id }, { referenceNumber: `${d1.code}-2026-000001` }, { status: 'CLOSED' }, { createdBy: sa.id }, { rowVersion: 7 }, { isArchived: true }, { caseId: randomUUID() }]) {
    const r = await call(io1, '/api/v1/cases', { method: 'POST', body: { title, categoryId: otherCategoryId, owningDepartmentId: d1.id, ...extra } });
    assert.equal(r.status, 400, JSON.stringify(extra));
    assert.equal(r.body.errors[0].code, 'UNKNOWN_FIELD');
  }
  assert.equal(await db.case.count({ where: { title } }), 0);
});

test('T-CASE-02 only an IO of the named ACTIVE department creates: other roles 403, other department 403, INACTIVE 409; all audited', async () => {
  const { d1, d2, io1 } = await world();
  const body = { title: 'Refused', categoryId: otherCategoryId, owningDepartmentId: d1.id };
  for (const roles of [['POLICE_OFFICER'], ['FORENSIC_EXPERT'], ['PROSECUTOR'], ['COURT_AUTHORITY'], ['DEPARTMENT_ADMIN']] as const) {
    const u = await fx.persona([...roles], [d1.id]);
    const r = await call(u, '/api/v1/cases', { method: 'POST', body });
    assert.equal(r.status, 403, roles.join());
    assert.deepEqual((await auditFor(r.requestId)).map((x) => [x.action, x.outcome, x.reasonCode]), [['case.create', 'DENIED', 'PERMISSION_DENIED']]);
  }
  for (const u of [sa, aud]) assert.equal((await call(u, '/api/v1/cases', { method: 'POST', body })).status, 403);
  const other = await call(io1, '/api/v1/cases', { method: 'POST', body: { ...body, owningDepartmentId: d2.id } });
  assert.equal(other.status, 403, 'IO1 cannot create in D2');
  assert.deepEqual((await auditFor(other.requestId)).map((x) => [x.action, x.outcome, x.departmentId]), [['case.create', 'DENIED', d2.id]]);
  assert.equal((await call(io1, '/api/v1/cases', { method: 'POST', body: { ...body, owningDepartmentId: randomUUID() } })).status, 403, 'unknown department: same 403');

  // D-17 / D-M2-1: an IO of an INACTIVE department gets 409 DEPARTMENT_INACTIVE whether or not it is
  // an IO anywhere else.
  const d3 = await fx.department();
  const io3 = await fx.persona(['INVESTIGATING_OFFICER'], [d3.id, d2.id]);
  const io3only = await fx.persona(['INVESTIGATING_OFFICER'], [d3.id]);
  await fx.setDepartmentStatus(d3.id, 'INACTIVE');
  const onlyInactive = await call(io3only, '/api/v1/cases', { method: 'POST', body: { ...body, owningDepartmentId: d3.id } });
  assert.deepEqual([onlyInactive.status, onlyInactive.body.code], [409, 'DEPARTMENT_INACTIVE']);
  assert.deepEqual((await auditFor(onlyInactive.requestId)).map((x) => [x.action, x.outcome, x.reasonCode, x.departmentId]), [['case.create', 'DENIED', 'DEPARTMENT_INACTIVE', d3.id]]);
  // …but still 403 in a department where it holds no IO role (active or not)
  assert.deepEqual([(await call(io3only, '/api/v1/cases', { method: 'POST', body })).status], [403]);
  const inactive = await call(io3, '/api/v1/cases', { method: 'POST', body: { ...body, owningDepartmentId: d3.id } });
  assert.equal(inactive.status, 409);
  assert.equal(inactive.body.code, 'DEPARTMENT_INACTIVE');
  assert.deepEqual((await auditFor(inactive.requestId)).map((x) => [x.action, x.outcome, x.reasonCode]), [['case.create', 'DENIED', 'DEPARTMENT_INACTIVE']]);
  assert.equal(await db.case.count({ where: { owningDepartmentId: { in: [d2.id, d3.id] } } }), 0);

});

test('T-CASE-03 validation in code points; NUL refused; inactive or unknown category 422', async () => {
  const { d1, io1 } = await world();
  const base = { categoryId: otherCategoryId, owningDepartmentId: d1.id };
  const bad = async (body: Record<string, unknown>, field: string, code?: string) => {
    const r = await call(io1, '/api/v1/cases', { method: 'POST', body: { ...base, ...body } });
    assert.equal(r.status, 400, JSON.stringify(body).slice(0, 80));
    assert.ok(r.body.errors.some((e: { field: string; code: string }) => e.field === field && (!code || e.code === code)), JSON.stringify(r.body.errors));
  };
  await bad({}, 'title');
  await bad({ title: '   ' }, 'title');
  await bad({ title: '😀'.repeat(301) }, 'title', 'MAX_LENGTH');
  await bad({ title: 'x', description: '😀'.repeat(10_001) }, 'description', 'MAX_LENGTH');
  await bad({ title: 'a\u0000b' }, 'title');
  await bad({ title: 'x', description: 'a\u0000b' }, 'description');
  await bad({ title: 'x', priority: 'URGENT' }, 'priority');
  await bad({ title: 'x', categoryId: 'nope' }, 'categoryId');

  const full = await createCase(io1, d1.id, { title: '😀'.repeat(300), description: '😀'.repeat(10_000) });
  const row = await db.case.findUniqueOrThrow({ where: { id: full.id } });
  assert.equal(Array.from(row.description!).length, 10_000, 'stored whole');
  assert.equal(Array.from(row.title).length, 300);

  const code = `INACT_${uniq().toUpperCase()}`;
  const cat = await call(sa, '/api/v1/case-categories', { method: 'POST', body: { code, name: `Inactive ${code}` } });
  assert.equal(cat.status, 201);
  assert.equal((await call(sa, `/api/v1/case-categories/${cat.body.id}`, { method: 'PATCH', body: { isActive: false } })).status, 200);
  const inactive = await call(io1, '/api/v1/cases', { method: 'POST', body: { ...base, title: 'x', categoryId: cat.body.id } });
  assert.deepEqual([inactive.status, inactive.body.code], [422, 'CATEGORY_INACTIVE']);
  const unknown = await call(io1, '/api/v1/cases', { method: 'POST', body: { ...base, title: 'x', categoryId: randomUUID() } });
  assert.deepEqual([unknown.status, unknown.body.code], [422, 'CATEGORY_NOT_FOUND']);
});

test('T-CASE-04 a failure after the lead insert (audit write) rolls back everything and leaves no gap in the numbering', async () => {
  const { d1, io1 } = await world();
  const first = await createCase(io1, d1.id);
  const audit = s.app.get(AuditService);
  const original = audit.record;
  audit.record = async function (this: AuditService, tx, event) {
    if (event.action === 'case.create') throw new Error('forced audit failure (test)');
    return original.call(this, tx, event);
  };
  const title = `Rolled back ${uniq()}`;
  let r;
  try {
    r = await call(io1, '/api/v1/cases', { method: 'POST', body: { title, categoryId: otherCategoryId, owningDepartmentId: d1.id } });
  } finally {
    audit.record = original;
  }
  assert.equal(r.status, 500);
  assert.equal(r.body.code, 'INTERNAL_ERROR');
  assert.equal(await db.case.count({ where: { title } }), 0, 'no case');
  assert.equal(await db.caseEvent.count({ where: { requestId: r.requestId } }), 0, 'no history');
  assert.deepEqual(await auditFor(r.requestId), [], 'no audit row');
  const next = await createCase(io1, d1.id);
  assert.equal(Number(next.referenceNumber.split('-')[2]), Number(first.referenceNumber.split('-')[2]) + 1, 'the counter was rolled back too');
});

test('T-CASE-04b concurrent creations in one department get distinct consecutive references', async () => {
  const { d1, io1 } = await world();
  const rs = await Promise.all(Array.from({ length: 6 }, (_, i) => call(io1, '/api/v1/cases', { method: 'POST', body: { title: `Parallel ${i}`, categoryId: otherCategoryId, owningDepartmentId: d1.id } })));
  assert.deepEqual(rs.map((r) => r.status), [201, 201, 201, 201, 201, 201]);
  const n = rs.map((r) => Number(r.body.referenceNumber.split('-')[2])).sort((a, b) => a - b);
  assert.deepEqual(n, [1, 2, 3, 4, 5, 6], 'a new department starts at 1, gap-free');
});

// ---------------------------------------------------------------- visibility

test('T-AUTHZ-02/11/12/23 non-members, SA, AUDITOR, other DA and random ids get the same 404; refusals audited', async () => {
  const { d1, d2, io1 } = await world();
  const c = await createCase(io1, d1.id);
  const io1b = await fx.persona(['INVESTIGATING_OFFICER', 'POLICE_OFFICER', 'FORENSIC_EXPERT', 'PROSECUTOR', 'COURT_AUTHORITY'], [d1.id]);
  const daOther = await fx.persona(['DEPARTMENT_ADMIN'], [d2.id]);
  const random = await call(io1b, `/api/v1/cases/${randomUUID()}`);
  assert.equal(random.status, 404);
  const shape = (b: Record<string, unknown>) => ({ ...b, requestId: undefined });
  for (const [who, reason] of [[io1b, 'NOT_CASE_MEMBER'], [sa, 'PERMISSION_DENIED'], [aud, 'PERMISSION_DENIED'], [daOther, 'NOT_CASE_MEMBER']] as const) {
    const r = await call(who, `/api/v1/cases/${c.id}`);
    assert.equal(r.status, 404, who.username);
    assert.deepEqual(shape(r.body), shape(random.body), 'indistinguishable from a random id');
    assert.equal(r.body.code, 'CASE_NOT_FOUND');
    const a = await auditFor(r.requestId);
    assert.deepEqual(a.map((x) => [x.action, x.outcome, x.reasonCode, x.caseId]), [['case.read', 'DENIED', reason, c.id]]);
    const p = await call(who, `/api/v1/cases/${c.id}`, { method: 'PATCH', body: { title: 'x' }, headers: { 'if-match': '"1"' } });
    assert.deepEqual([p.status, p.body.code], [404, 'CASE_NOT_FOUND'], 'PATCH too');
  }
  const randomAudit = await auditFor(random.requestId);
  assert.deepEqual(randomAudit.map((x) => [x.action, x.outcome, x.reasonCode]), [['case.read', 'DENIED', 'CASE_NOT_FOUND']]);
  assert.equal((await call(io1b, '/api/v1/cases/not-a-uuid')).status, 400);
  assert.equal((await call(sa, '/api/v1/cases/not-a-uuid')).status, 400, 'the same 400 for everyone');
  // D-M2-4: a well-formed UUID of another version is a 404 for everyone, never 400 for some and 404 for others.
  const v7 = '01890a5d-ac96-774b-bcce-b302099a8057';
  for (const who of [io1b, sa, io1]) assert.deepEqual([(await call(who, `/api/v1/cases/${v7}`)).status], [404], who.username);
  assert.equal(await db.case.count({ where: { id: c.id, title: 'x' } }), 0);
});

test('T-CASE-E06 DA of the owning department sees the metadata view; RESTRICTED_VIEWER summary only; cross-department members see the case', async () => {
  const { d1, d2, io1 } = await world();
  const c = await createCase(io1, d1.id, { description: 'secret narrative' });
  const da1 = await fx.persona(['DEPARTMENT_ADMIN'], [d1.id]);
  const r = await call(da1, `/api/v1/cases/${c.id}`);
  assert.equal(r.status, 200);
  assert.equal(r.body.description, 'secret narrative');
  assert.equal(r.body.myCaseRole, null, 'not a member');
  assert.equal(r.etag, '"1"');

  const ca = await fx.persona(['COURT_AUTHORITY'], [d2.id]);
  const fe = await fx.persona(['FORENSIC_EXPERT'], [d2.id]);
  const pr = await fx.persona(['PROSECUTOR'], [d2.id]);
  await addMember(c.id, ca.id, 'RESTRICTED_VIEWER', d2.id, io1.id);
  await addMember(c.id, fe.id, 'CONTRIBUTOR', d2.id, io1.id);
  await addMember(c.id, pr.id, 'REVIEWER', d2.id, io1.id);
  const rv = await call(ca, `/api/v1/cases/${c.id}`);
  assert.equal(rv.status, 200);
  assert.deepEqual(Object.keys(rv.body).sort(), ['category', 'createdAt', 'documentCount', 'id', 'isArchived', 'lead', 'myCaseRole', 'owningDepartment', 'priority', 'referenceNumber', 'status', 'title', 'updatedAt']);
  assert.equal(rv.body.myCaseRole, 'RESTRICTED_VIEWER');
  assert.deepEqual(rv.body.lead, { fullName: (await db.user.findUniqueOrThrow({ where: { id: io1.id } })).fullName }, 'D-M2-2: the lead\'s name, not the user id');
  assert.doesNotMatch(rv.etag ?? '', /^"\d+"$/, 'no version ETag: a RESTRICTED_VIEWER cannot update (Express may add its own weak ETag)');
  for (const [u, role] of [[fe, 'CONTRIBUTOR'], [pr, 'REVIEWER']] as const) {
    const m = await call(u, `/api/v1/cases/${c.id}`);
    assert.deepEqual([m.status, m.body.myCaseRole, m.body.description], [200, role, 'secret narrative']);
  }
  // A removed member sees nothing (the row grants only while open).
  await db.caseMember.updateMany({ where: { caseId: c.id, userId: fe.id, removedAt: null }, data: { removedById: io1.id, removalReason: 'test', endCause: 'REMOVED' } });
  assert.equal((await call(fe, `/api/v1/cases/${c.id}`)).status, 404);
});

test('T-AUTHZ-03 / CASE-012 the listing shows exactly the cases GET allows, for every persona; total counts only those', async () => {
  const { d1, d2, io1 } = await world();
  const io2 = await fx.persona(['INVESTIGATING_OFFICER'], [d2.id]);
  const c1 = await createCase(io1, d1.id);
  const c2 = await createCase(io1, d1.id);
  const c3 = await createCase(io2, d2.id);
  const po1 = await fx.persona(['POLICE_OFFICER'], [d1.id]);
  const fe2 = await fx.persona(['FORENSIC_EXPERT'], [d2.id]);
  const ca2 = await fx.persona(['COURT_AUTHORITY'], [d2.id]);
  const da1 = await fx.persona(['DEPARTMENT_ADMIN'], [d1.id]);
  const da2 = await fx.persona(['DEPARTMENT_ADMIN'], [d2.id]);
  const ioBoth = await fx.persona(['INVESTIGATING_OFFICER'], [d1.id, d2.id]);
  await addMember(c1.id, po1.id, 'INVESTIGATOR', d1.id, io1.id);
  await addMember(c2.id, fe2.id, 'CONTRIBUTOR', d2.id, io1.id);
  await addMember(c1.id, ca2.id, 'RESTRICTED_VIEWER', d2.id, io1.id);
  await addMember(c3.id, ioBoth.id, 'INVESTIGATOR', d2.id, io2.id);
  const all = [c1.id, c2.id, c3.id];
  const expected: Array<[string, FxUser, string[]]> = [
    ['io1', io1, [c1.id, c2.id]], ['io2', io2, [c3.id]], ['po1', po1, [c1.id]], ['fe2', fe2, [c2.id]], ['ca2', ca2, [c1.id]],
    ['da1', da1, [c1.id, c2.id]], ['da2', da2, [c3.id]], ['ioBoth', ioBoth, [c3.id]],
  ];
  for (const [name, who, ids] of expected) {
    const l = await call(who, `/api/v1/cases?archived=any&limit=100&sort=createdAt`);
    assert.equal(l.status, 200, name);
    const listed = (l.body.data as Array<{ id: string }>).map((x) => x.id).filter((id) => all.includes(id));
    assert.deepEqual(listed.sort(), [...ids].sort(), name);
    const viaGet: string[] = [];
    for (const id of all) if ((await call(who, `/api/v1/cases/${id}`)).status === 200) viaGet.push(id);
    assert.deepEqual(viaGet.sort(), [...ids].sort(), `${name}: GET agrees`);
  }
  // The listing's shape: summary fields for everyone; a RESTRICTED_VIEWER never gets the lead's user id (D-M2-2).
  const SUMMARY_KEYS = ['category', 'createdAt', 'id', 'isArchived', 'lead', 'owningDepartment', 'priority', 'referenceNumber', 'status', 'title', 'updatedAt'];
  for (const [who, id, leadKeys] of [[ca2, c1.id, ['fullName']], [da1, c1.id, ['fullName', 'userId']], [fe2, c2.id, ['fullName', 'userId']]] as const) {
    const row = (await call(who, '/api/v1/cases?archived=any&limit=100')).body.data.find((x: { id: string }) => x.id === id);
    assert.deepEqual(Object.keys(row).sort(), SUMMARY_KEYS, who.username);
    assert.deepEqual(Object.keys(row.lead).sort(), leadKeys, `${who.username}: lead`);
  }
  const probe = await call(ca2, `/api/v1/cases?archived=any&leadUserId=${io1.id}`);
  assert.equal(probe.body.data.some((x: { id: string }) => x.id === c1.id), false, 'leadUserId cannot be probed by a RESTRICTED_VIEWER');
  assert.equal((await call(da1, `/api/v1/cases?archived=any&leadUserId=${io1.id}`)).body.data.some((x: { id: string }) => x.id === c1.id), true);
  const l = await call(io2, '/api/v1/cases?archived=any&limit=100');
  assert.equal(l.body.page.total, l.body.data.length, 'total counts only visible rows');
  for (const u of [sa, aud]) {
    const r = await call(u, '/api/v1/cases');
    assert.equal(r.status, 403, 'SA and AUDITOR have no case:read at all');
    assert.deepEqual((await auditFor(r.requestId)).map((x) => [x.action, x.outcome]), [['case.read', 'DENIED']]);
  }
});

// ---------------------------------------------------------------- update

test('T-CASE-05 update: 428 without If-Match, 412 stale, 200 with new ETag; full text in history, cut copy in audit', async () => {
  const { d1, io1 } = await world();
  const c = await createCase(io1, d1.id, { description: 'old' });
  assert.deepEqual([(await call(io1, `/api/v1/cases/${c.id}`, { method: 'PATCH', body: { title: 'New' } })).status], [428]);
  assert.equal((await call(io1, `/api/v1/cases/${c.id}`, { method: 'PATCH', body: { title: 'New' }, headers: { 'if-match': '"9"' } })).status, 412);
  assert.equal((await call(io1, `/api/v1/cases/${c.id}`, { method: 'PATCH', body: {}, headers: { 'if-match': '"1"' } })).status, 400, 'no field');
  assert.equal((await call(io1, `/api/v1/cases/${c.id}`, { method: 'PATCH', body: { title: null }, headers: { 'if-match': '"1"' } })).status, 400, 'title cannot be null');
  for (const f of [{ status: 'CLOSED' }, { owningDepartmentId: randomUUID() }, { referenceNumber: 'X' }, { rowVersion: 5 }, { createdBy: sa.id }]) {
    assert.equal((await call(io1, `/api/v1/cases/${c.id}`, { method: 'PATCH', body: f, headers: { 'if-match': '"1"' } })).status, 400, JSON.stringify(f));
  }
  const desc = '😀'.repeat(10_000);
  const code = `PRI_${uniq().toUpperCase()}`;
  const cat = (await call(sa, '/api/v1/case-categories', { method: 'POST', body: { code, name: `Category ${code}` } })).body;
  const r = await call(io1, `/api/v1/cases/${c.id}`, { method: 'PATCH', body: { title: 'New title', description: desc, priority: 'CRITICAL', categoryId: cat.id }, headers: { 'if-match': '"1"' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.etag, '"2"');
  assert.deepEqual([r.body.title, r.body.priority, r.body.category.code, r.body.rowVersion], ['New title', 'CRITICAL', code, 2]);
  const ev = (await eventsOf(c.id)).filter((e) => e.eventType === 'CASE_UPDATED');
  assert.equal(ev.length, 1);
  const details = ev[0].details as { fields: string[]; before: Record<string, unknown>; after: Record<string, unknown> };
  assert.deepEqual(details.fields, ['title', 'description', 'category', 'priority']);
  assert.equal(details.after.description, desc, 'history keeps the complete text');
  assert.equal(details.before.description, 'old');
  assert.deepEqual((details.after.category as { code: string }).code, code);
  const a = await auditFor(r.requestId);
  assert.deepEqual(a.map((x) => [x.action, x.outcome, x.caseId]), [['case.update', 'SUCCESS', c.id]]);
  const m = a[0].metadata as Record<string, unknown>;
  assert.equal(Array.from(m.descriptionAfter as string).length, 500, 'audit copy cut at 500 code points');
  assert.deepEqual([m.categoryBefore, m.categoryAfter, m.priorityBefore, m.priorityAfter, m.titleBefore], ['OTHER', code, 'MEDIUM', 'CRITICAL', c.title]);
  // The same values again: nothing changes, no new history or audit row, version unchanged.
  const same = await call(io1, `/api/v1/cases/${c.id}`, { method: 'PATCH', body: { title: 'New title' }, headers: { 'if-match': '"2"' } });
  assert.deepEqual([same.status, same.body.rowVersion], [200, 2]);
  assert.deepEqual(await auditFor(same.requestId), []);
  // description: null clears it
  const cleared = await call(io1, `/api/v1/cases/${c.id}`, { method: 'PATCH', body: { description: null }, headers: { 'if-match': '"2"' } });
  assert.deepEqual([cleared.status, cleared.body.description, cleared.body.rowVersion], [200, null, 3]);
});

test('T-CASE-05b only LEAD and INVESTIGATOR update; others 403 audited; concurrent updates: one wins, the other 412', async () => {
  const { d1, d2, io1 } = await world();
  const c = await createCase(io1, d1.id);
  const po = await fx.persona(['POLICE_OFFICER'], [d1.id]);
  const fe = await fx.persona(['FORENSIC_EXPERT'], [d2.id]);
  const ca = await fx.persona(['COURT_AUTHORITY'], [d2.id]);
  const da1 = await fx.persona(['DEPARTMENT_ADMIN'], [d1.id]);
  await addMember(c.id, po.id, 'INVESTIGATOR', d1.id, io1.id);
  await addMember(c.id, fe.id, 'CONTRIBUTOR', d2.id, io1.id);
  await addMember(c.id, ca.id, 'RESTRICTED_VIEWER', d2.id, io1.id);
  const ok = await call(po, `/api/v1/cases/${c.id}`, { method: 'PATCH', body: { priority: 'LOW' }, headers: { 'if-match': '"1"' } });
  assert.deepEqual([ok.status, ok.body.myCaseRole], [200, 'INVESTIGATOR']);
  for (const u of [fe, ca, da1]) {
    const r = await call(u, `/api/v1/cases/${c.id}`, { method: 'PATCH', body: { priority: 'HIGH' }, headers: { 'if-match': '"2"' } });
    assert.deepEqual([r.status, r.body.code], [403, 'CASE_ROLE_FORBIDDEN'], u.username);
    assert.deepEqual((await auditFor(r.requestId)).map((x) => [x.action, x.outcome, x.reasonCode, x.departmentId]), [['case.update', 'DENIED', 'CASE_ROLE_FORBIDDEN', d1.id]]);
  }
  const [x, y] = await Promise.all([
    call(io1, `/api/v1/cases/${c.id}`, { method: 'PATCH', body: { title: 'From lead' }, headers: { 'if-match': '"2"' } }),
    call(po, `/api/v1/cases/${c.id}`, { method: 'PATCH', body: { title: 'From investigator' }, headers: { 'if-match': '"2"' } }),
  ]);
  assert.deepEqual([x.status, y.status].sort(), [200, 412]);
  assert.equal((await db.case.findUniqueOrThrow({ where: { id: c.id } })).rowVersion, 3);
});

test('T-CASE-13 CLOSED or archived → 409 CASE_READ_ONLY; C-9 owning department INACTIVE → reads continue, updates 409, DA view stops', async () => {
  const { d1, d2, io1 } = await world();
  const closed = await createCase(io1, d1.id);
  await db.case.update({ where: { id: closed.id }, data: { status: 'CLOSED' } });
  const archived = await createCase(io1, d1.id);
  await db.case.update({ where: { id: archived.id }, data: { status: 'CLOSED' } });
  await db.case.update({ where: { id: archived.id }, data: { isArchived: true, archivedById: io1.id, archiveReason: 'synthetic' } });
  for (const id of [closed.id, archived.id]) {
    const v = (await db.case.findUniqueOrThrow({ where: { id } })).rowVersion;
    const r = await call(io1, `/api/v1/cases/${id}`, { method: 'PATCH', body: { title: 'x' }, headers: { 'if-match': `"${v}"` } });
    assert.deepEqual([r.status, r.body.code], [409, 'CASE_READ_ONLY']);
    assert.deepEqual((await auditFor(r.requestId)).map((x) => [x.action, x.outcome, x.reasonCode]), [['case.update', 'DENIED', 'CASE_READ_ONLY']]);
    const stale = await call(io1, `/api/v1/cases/${id}`, { method: 'PATCH', body: { title: 'x' } });
    assert.equal(stale.status, 409, '409 comes before 428 (§5 order)');
    assert.equal((await call(io1, `/api/v1/cases/${id}`)).status, 200, 'still readable');
  }
  const l = await call(io1, `/api/v1/cases?archived=true&owningDepartmentId=${d1.id}`);
  assert.deepEqual(l.body.data.map((c: { id: string }) => c.id), [archived.id]);

  const open = await createCase(io1, d1.id);
  const fe = await fx.persona(['FORENSIC_EXPERT'], [d2.id]);
  await addMember(open.id, fe.id, 'CONTRIBUTOR', d2.id, io1.id);
  const da1 = await fx.persona(['DEPARTMENT_ADMIN'], [d1.id]);
  assert.equal((await call(da1, `/api/v1/cases/${open.id}`)).status, 200);
  await fx.setDepartmentStatus(d1.id, 'INACTIVE');
  try {
    assert.equal((await call(io1, `/api/v1/cases/${open.id}`)).status, 200, 'the lead still reads (D-3)');
    assert.equal((await call(fe, `/api/v1/cases/${open.id}`)).status, 200, 'cross-department member still reads');
    assert.equal((await call(da1, `/api/v1/cases/${open.id}`)).status, 404, 'the DA metadata view stops (C-9, R-5)');
    const r = await call(io1, `/api/v1/cases/${open.id}`, { method: 'PATCH', body: { title: 'x' }, headers: { 'if-match': '"1"' } });
    assert.deepEqual([r.status, r.body.code], [409, 'DEPARTMENT_INACTIVE']);
    assert.deepEqual((await auditFor(r.requestId)).map((x) => [x.action, x.outcome, x.reasonCode]), [['case.update', 'DENIED', 'DEPARTMENT_INACTIVE']]);
    const l2 = await call(io1, `/api/v1/cases?owningDepartmentId=${d1.id}&limit=100`);
    assert.ok(l2.body.data.some((c: { id: string }) => c.id === open.id), 'still listed for the lead');
  } finally {
    await fx.setDepartmentStatus(d1.id, 'ACTIVE');
  }
  assert.equal((await call(io1, `/api/v1/cases/${open.id}`, { method: 'PATCH', body: { title: 'after reactivation' }, headers: { 'if-match': '"1"' } })).status, 200);
});

// ---------------------------------------------------------------- search, filter, sort, paging

test('T-CASE-10 search, filters, sort and paging', async () => {
  const { d1, io1 } = await world();
  const po = await fx.persona(['POLICE_OFFICER'], [d1.id]);
  const a = await createCase(io1, d1.id, { title: 'Alpha 50%_off scam', priority: 'LOW' });
  const b = await createCase(io1, d1.id, { title: 'Bravo phishing', priority: 'CRITICAL' });
  const c = await createCase(io1, d1.id, { title: 'Charlie 50 percent', priority: 'HIGH' });
  await addMember(b.id, po.id, 'INVESTIGATOR', d1.id, io1.id);
  await db.case.update({ where: { id: c.id }, data: { status: 'UNDER_INVESTIGATION' } });
  const scope = `owningDepartmentId=${d1.id}&limit=100`;
  const ids = async (qs: string, who: FxUser = io1) => {
    const r = await call(who, `/api/v1/cases?${scope}&${qs}`);
    assert.equal(r.status, 200, `${qs}: ${JSON.stringify(r.body)}`);
    return (r.body.data as Array<{ id: string }>).map((x) => x.id);
  };
  assert.deepEqual(await ids('q=PHISH'), [b.id], 'title substring, case-insensitive');
  assert.deepEqual(await ids(`q=${a.referenceNumber.slice(0, -1).toLowerCase()}`).then((x) => x.includes(a.id)), true, 'reference prefix');
  assert.deepEqual(await ids('q=50%25_'), [a.id], 'LIKE wildcards match literally');
  assert.deepEqual(await ids('status=UNDER_INVESTIGATION'), [c.id]);
  assert.deepEqual((await ids('status=NEW,UNDER_INVESTIGATION&sort=createdAt')).length, 3);
  assert.deepEqual((await ids('status=NEW&status=UNDER_INVESTIGATION&sort=createdAt')).length, 3, 'repeated parameter');
  assert.deepEqual(await ids('priority=CRITICAL,LOW&sort=-priority'), [b.id, a.id], 'enum order LOW < … < CRITICAL');
  assert.deepEqual(await ids('sort=priority'), [a.id, c.id, b.id]);
  assert.deepEqual(await ids('sort=title'), [a.id, b.id, c.id]);
  assert.deepEqual(await ids(`leadUserId=${io1.id}&sort=createdAt`), [a.id, b.id, c.id]);
  assert.deepEqual(await ids('assignedToMe=true', po), [b.id]);
  assert.deepEqual(await ids(`categoryId=${otherCategoryId}&sort=createdAt`), [a.id, b.id, c.id]);
  const today = new Date().toISOString().slice(0, 10);
  assert.equal((await ids(`createdFrom=${today}&createdTo=${today}`)).length, 3, 'a date-only createdTo includes the whole day');
  assert.deepEqual(await ids('createdTo=2000-01-01'), []);
  const p1 = await call(io1, `/api/v1/cases?${scope.replace('limit=100', 'limit=2')}&sort=createdAt`);
  const p2 = await call(io1, `/api/v1/cases?${scope.replace('limit=100', 'limit=2')}&sort=createdAt&offset=2`);
  assert.deepEqual([p1.body.page.total, p1.body.data.length, p2.body.data.length], [3, 2, 1]);
  assert.deepEqual([...p1.body.data, ...p2.body.data].map((x: { id: string }) => x.id), [a.id, b.id, c.id]);
  // Refusals
  const bad = async (qs: string, code: string) => {
    const r = await call(io1, `/api/v1/cases?${qs}`);
    assert.deepEqual([r.status, r.body.code], [400, code], qs);
  };
  await bad('sort=description', 'INVALID_SORT');
  await bad('limit=101', 'VALIDATION_FAILED');
  await bad('status=OPEN', 'VALIDATION_FAILED');
  await bad('archived=maybe', 'VALIDATION_FAILED');
  await bad('createdFrom=2026-12-09&createdTo=2026-12-08', 'INVALID_FILTER');
  await bad('createdFrom=yesterday', 'VALIDATION_FAILED');
  await bad('q=a', 'VALIDATION_FAILED');
  await bad('unknown=1', 'VALIDATION_FAILED');
  // The summary shape
  const one = (await call(io1, `/api/v1/cases?${scope}&q=PHISH`)).body.data[0];
  assert.deepEqual(Object.keys(one).sort(), ['category', 'createdAt', 'id', 'isArchived', 'lead', 'owningDepartment', 'priority', 'referenceNumber', 'status', 'title', 'updatedAt']);
  assert.equal(one.lead.userId, io1.id);
});

// ---------------------------------------------------------------- categories

test('T-CAT-E01 categories: any user lists active ones; SA creates and updates; duplicates 409; others 403 audited', async () => {
  const { d1, io1 } = await world();
  const code = `CAT_${uniq().toUpperCase()}`;
  const created = await call(sa, '/api/v1/case-categories', { method: 'POST', body: { code, name: `Cyber ${code}`, description: 'synthetic', sortOrder: 5 } });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.deepEqual([created.body.isActive, created.body.isSystem, created.body.sortOrder], [true, false, 5]);
  assert.deepEqual((await auditFor(created.requestId)).map((x) => [x.action, x.outcome, x.resourceType, x.resourceId]), [['category.create', 'SUCCESS', 'CASE_CATEGORY', created.body.id]]);
  const dupCode = await call(sa, '/api/v1/case-categories', { method: 'POST', body: { code, name: `Other ${code}` } });
  assert.deepEqual([dupCode.status, dupCode.body.code], [409, 'CATEGORY_CODE_TAKEN']);
  const dupName = await call(sa, '/api/v1/case-categories', { method: 'POST', body: { code: `${code}_2`, name: `CYBER ${code}`.toLowerCase() } });
  assert.deepEqual([dupName.status, dupName.body.code], [409, 'CATEGORY_NAME_TAKEN']);
  assert.equal((await call(sa, '/api/v1/case-categories', { method: 'POST', body: { code: 'lower', name: 'x' } })).status, 400);
  assert.equal((await call(sa, '/api/v1/case-categories', { method: 'POST', body: { code: `${code}_3`, name: 'x', isSystem: true } })).status, 400);

  for (const u of [io1, aud, await fx.persona(['DEPARTMENT_ADMIN'], [d1.id])]) {
    const r = await call(u, '/api/v1/case-categories', { method: 'POST', body: { code: `${code}_4`, name: 'Refused' } });
    assert.equal(r.status, 403);
    assert.deepEqual((await auditFor(r.requestId)).map((x) => [x.action, x.outcome]), [['category.create', 'DENIED']]);
  }

  const list = await call(io1, '/api/v1/case-categories');
  assert.equal(list.status, 200);
  assert.ok(list.body.data.some((c: { code: string }) => c.code === 'OTHER'));
  assert.ok(list.body.data.some((c: { code: string }) => c.code === code));

  const upd = await call(sa, `/api/v1/case-categories/${created.body.id}`, { method: 'PATCH', body: { name: `Renamed ${code}`, isActive: false } });
  assert.deepEqual([upd.status, upd.body.name, upd.body.isActive], [200, `Renamed ${code}`, false]);
  const ua = await auditFor(upd.requestId);
  assert.deepEqual(ua.map((x) => [x.action, x.outcome]), [['category.update', 'SUCCESS']]);
  assert.deepEqual((ua[0].metadata as Record<string, unknown>).fields, ['name', 'isActive']);
  assert.ok(!(await call(io1, '/api/v1/case-categories')).body.data.some((c: { code: string }) => c.code === code), 'inactive hidden');
  assert.ok(!(await call(io1, '/api/v1/case-categories?includeInactive=true')).body.data.some((c: { code: string }) => c.code === code), 'ignored for non-SA');
  assert.ok((await call(sa, '/api/v1/case-categories?includeInactive=true')).body.data.some((c: { code: string }) => c.code === code));
  assert.equal((await call(sa, `/api/v1/case-categories/${created.body.id}`, { method: 'PATCH', body: { code: 'NEW_CODE' } })).status, 400, 'code is immutable');
  assert.equal((await call(sa, `/api/v1/case-categories/${randomUUID()}`, { method: 'PATCH', body: { name: 'x' } })).status, 404);

  // A case keeps a category that becomes inactive.
  const caseOnIt = await createCase(io1, d1.id, { categoryId: (await call(sa, '/api/v1/case-categories', { method: 'POST', body: { code: `${code}_K`, name: `Kept ${code}` } })).body.id });
  const kept = await db.case.findUniqueOrThrow({ where: { id: caseOnIt.id }, include: { category: true } });
  await call(sa, `/api/v1/case-categories/${kept.categoryId}`, { method: 'PATCH', body: { isActive: false } });
  assert.equal((await call(io1, `/api/v1/cases/${caseOnIt.id}`)).body.category.code, `${code}_K`);
  const retitle = await call(io1, `/api/v1/cases/${caseOnIt.id}`, { method: 'PATCH', body: { title: 'still fine' }, headers: { 'if-match': '"1"' } });
  assert.equal(retitle.status, 200, 'editing other fields of a case on an inactive category works');
});

test('T-CAT-E02 OTHER can never be deactivated: 409 SYSTEM_CATEGORY_PROTECTED, audited DENIED, unchanged', async () => {
  const r = await call(sa, `/api/v1/case-categories/${otherCategoryId}`, { method: 'PATCH', body: { isActive: false } });
  assert.deepEqual([r.status, r.body.code], [409, 'SYSTEM_CATEGORY_PROTECTED']);
  assert.deepEqual((await auditFor(r.requestId)).map((x) => [x.action, x.outcome, x.reasonCode]), [['category.update', 'DENIED', 'SYSTEM_CATEGORY_PROTECTED']]);
  const other = await db.caseCategory.findUniqueOrThrow({ where: { id: otherCategoryId } });
  assert.deepEqual([other.isActive, other.isSystem, other.code], [true, true, 'OTHER']);
});

// ---------------------------------------------------------------- route declarations

test('T-AUTHZ-20 (Phase 7) every case route declares its permission and audit action; routes naming a case pass caseParam', () => {
  const seen: Record<string, PermissionRequirement> = {};
  for (const ctrl of [CasesController, CaseCategoriesController]) {
    const base = String(Reflect.getMetadata(PATH_METADATA, ctrl));
    for (const name of Object.getOwnPropertyNames(ctrl.prototype)) {
      const h = (ctrl.prototype as unknown as Record<string, object>)[name];
      const m = Reflect.getMetadata(METHOD_METADATA, h) as RequestMethod | undefined;
      if (name === 'constructor' || m === undefined) continue;
      const route = `${RequestMethod[m]} /${base}/${String(Reflect.getMetadata(PATH_METADATA, h) ?? '')}`.replace(/\/+/g, '/').replace(/\/$/, '');
      seen[route] = Reflect.getMetadata(REQUIRED_PERMISSION, h) as PermissionRequirement;
    }
  }
  const expected: Record<string, [string, string | undefined, string | undefined]> = {
    'GET /cases': ['case:read', 'case.read', undefined],
    'POST /cases': ['case:create', 'case.create', undefined],
    'GET /cases/:caseId': ['case:read', 'case.read', 'caseId'],
    'PATCH /cases/:caseId': ['case:update', 'case.update', 'caseId'],
    'GET /case-categories': ['reference:read', undefined, undefined],
    'POST /case-categories': ['category:manage', 'category.create', undefined],
    'PATCH /case-categories/:categoryId': ['category:manage', 'category.update', undefined],
    // Phase 7 M3 (details in phase7-members T-CASE-M00)
    'GET /cases/:caseId/history': ['case.history:read', 'case.read', 'caseId'],
    'GET /cases/:caseId/members': ['case.member:read', 'case.read', 'caseId'],
    'GET /cases/:caseId/eligible-members': ['case.member:manage', 'case.read', 'caseId'],
    'POST /cases/:caseId/members': ['case.member:manage', 'case.member_add', 'caseId'],
    'PATCH /cases/:caseId/members/:memberId': ['case.member:manage', 'case.member_role_change', 'caseId'],
    'POST /cases/:caseId/members/:memberId/remove': ['case.member:manage', 'case.member_remove', 'caseId'],
    'POST /cases/:caseId/lead': ['case.lead:assign', 'case.lead_assign', 'caseId'],
    // Phase 7 M5 (lifecycle; details in phase7-lifecycle)
    'POST /cases/:caseId/status': ['case:change-status', 'case.status_change', 'caseId'],
    'POST /cases/:caseId/archive': ['case:archive', 'case.archive', 'caseId'],
    'POST /cases/:caseId/reopen': ['case:reopen', 'case.reopen', 'caseId'],
  };
  assert.deepEqual(Object.keys(seen).sort(), Object.keys(expected).sort());
  for (const [r, [p, a, c]] of Object.entries(expected)) assert.deepEqual([seen[r].permission, seen[r].audit, seen[r].caseParam], [p, a, c], r);
});

// ---------------------------------------------------------------- create re-check under lock

test('T-CASE-02b a stale Actor (IO role revoked after the request began) is refused under lock: 403, audited, nothing created', async () => {
  const { d1, io1 } = await world();
  // The Actor as the request built it, while the IO grant was active.
  const stale = {
    userId: io1.id, keycloakSubject: io1.sub, username: io1.username, sessionId: 'stale-test', memberships: new Map(), primaryDepartmentId: null,
    platformRoles: new Set<never>(), departmentRoles: new Map([[d1.id, new Set(['INVESTIGATING_OFFICER' as const])]]), readOnlyDepartmentRoles: new Map(),
  } as unknown as Actor;
  // …then the grant is revoked before the service takes its locks.
  await db.userRoleAssignment.updateMany({ where: { userId: io1.id, departmentId: d1.id, revokedAt: null }, data: { revokedAt: new Date(), revokeReason: 'synthetic race', revokeCause: 'MANUAL' } });
  const title = `Stale actor ${uniq()}`;
  const before = new Date();
  await assert.rejects(
    s.app.get(CasesService).create(stale, { title, categoryId: otherCategoryId, owningDepartmentId: d1.id }),
    (e: { httpStatus?: number; code?: string }) => e.httpStatus === 403 && e.code === 'PERMISSION_DENIED',
  );
  assert.equal(await db.case.count({ where: { title } }), 0, 'no case (G-4 never had to refuse)');
  const denied = await db.auditEvent.findMany({ where: { action: 'case.create', outcome: 'DENIED', departmentId: d1.id, occurredAt: { gte: new Date(before.getTime() - 5000) } } });
  assert.equal(denied.length, 1);
  assert.equal(denied[0].reasonCode, 'PERMISSION_DENIED');
});

// FU-M4-1 (M4 follow-up; user decision 2026-12-09: Option A, keep P-11). P-11 says: "No
// authorization data cached across requests; revocation takes effect on the next request."
// So a request whose authorization was established while the account was ACTIVE completes
// even if the account is deactivated before the case change runs; the NEXT request is refused.
// Deterministic over real HTTP: the test wraps CasesService.update in the running app so the
// deactivation commits after authentication, the guard and the Actor (all built while ACTIVE),
// and before the update transaction starts. No application code is changed.
test('FU-M4-1 / P-11 account deactivated while PATCH /cases/{id} is in flight: that request completes with correct history and audit; the next request is refused', async () => {
  const { d1, io1 } = await world();
  const c = await createCase(io1, d1.id);
  assert.equal((await call(io1, `/api/v1/cases/${c.id}`)).status, 200, 'before: the LEAD reads the case');

  const service = s.app.get(CasesService);
  const original = service.update;
  let calls = 0;
  let actorAtCall: Actor | undefined;
  service.update = async function (this: CasesService, ...args: Parameters<CasesService['update']>) {
    calls += 1;
    actorAtCall = args[0];
    // Authorization is established: the Actor was resolved for an ACTIVE user and the guard passed.
    assert.equal((await db.user.findUniqueOrThrow({ where: { id: io1.id } })).status, 'ACTIVE', 'authorized while ACTIVE');
    // The account is deactivated (D-15 effects: grants revoked, memberships and sessions ended)
    // and committed before the in-flight operation takes its locks.
    await deactivateDirectly(db, [io1.id], 'synthetic FU-M4-1 race');
    assert.equal((await db.user.findUniqueOrThrow({ where: { id: io1.id } })).status, 'DEACTIVATED', 'deactivation committed first');
    return original.apply(this, args);
  };
  let r: Awaited<ReturnType<typeof call>>;
  try {
    r = await call(io1, `/api/v1/cases/${c.id}`, { method: 'PATCH', body: { title: 'Updated in flight' }, headers: { 'if-match': '"1"' } });
  } finally {
    service.update = original;
  }
  assert.equal(calls, 1);
  assert.equal(actorAtCall?.userId, io1.id, 'the Actor built at the start of the request');

  // 1. The already-authorized operation completes (P-11: no re-check inside the request).
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual([r.body.title, r.body.rowVersion, r.etag], ['Updated in flight', 2, '"2"']);
  const row = await db.case.findUniqueOrThrow({ where: { id: c.id } });
  assert.deepEqual([row.title, row.rowVersion, row.status], ['Updated in flight', 2, 'NEW']);
  const lead = await db.caseMember.findMany({ where: { caseId: c.id, removedAt: null } });
  assert.deepEqual(lead.map((m) => [m.userId, m.caseRole]), [[io1.id, 'LEAD_INVESTIGATOR']], 'deactivation keeps the lead row (D-15)');

  // 2. History: one CASE_UPDATED event, attributed to the user and to this request.
  const ev = (await eventsOf(c.id)).filter((e) => e.eventType !== 'CASE_CREATED');
  assert.deepEqual(ev.map((e) => [e.eventType, e.actorUserId, e.requestId]), [['CASE_UPDATED', io1.id, r.requestId]]);
  assert.deepEqual(ev[0].details, { fields: ['title'], before: { title: c.title }, after: { title: 'Updated in flight' } });

  // 3. Audit: exactly one SUCCESS row for this request, attributed to the user; no DENIED row.
  const a = await auditFor(r.requestId);
  assert.deepEqual(a.map((x) => [x.action, x.outcome, x.actorUserId, x.caseId, x.departmentId, x.resourceType, x.resourceId]),
    [['case.update', 'SUCCESS', io1.id, c.id, d1.id, 'CASE', c.id]]);
  assert.deepEqual(a[0].metadata, { fields: ['title'], titleBefore: c.title, titleAfter: 'Updated in flight' });

  // 4. The next request is refused at authentication (P-11), audited once, and changes nothing.
  const next = await call(io1, `/api/v1/cases/${c.id}`, { method: 'PATCH', body: { title: 'After deactivation' }, headers: { 'if-match': '"2"' } });
  assert.deepEqual([next.status, next.body?.code], [403, 'USER_NOT_ACTIVE']);
  const na = await auditFor(next.requestId);
  assert.deepEqual(na.map((x) => [x.action, x.outcome, x.reasonCode]), [['auth.access_denied', 'DENIED', 'USER_NOT_ACTIVE']]);
  const read = await call(io1, `/api/v1/cases/${c.id}`);
  assert.deepEqual([read.status, read.body?.code], [403, 'USER_NOT_ACTIVE'], 'reads are refused too');
  const after = await db.case.findUniqueOrThrow({ where: { id: c.id } });
  assert.deepEqual([after.title, after.rowVersion], ['Updated in flight', 2], 'the refused request changed nothing');
  assert.equal((await eventsOf(c.id)).length, 2, 'no history from the refused requests');
  assert.equal(await db.auditEvent.count({ where: { caseId: c.id, action: 'case.update' } }), 1, 'no further case.update row');
});
