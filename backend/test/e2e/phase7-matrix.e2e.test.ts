// T-MATRIX-C (Phase 7 M4: the case authorization matrix; M0 readiness §3 RBAC-004/007, Q-02,
// Q-04, D-3; M2 acceptance review §5) over real HTTP on the isolated test stack.
//
// Twelve personas × every case route × four case states, each cell compared on the exact
// HTTP status AND error code, plus:
//   - the listing (CASE-012): the case appears for exactly the personas GET admits;
//   - the response shape per persona (RESTRICTED_VIEWER summary only; DA metadata view; no
//     lead user id for a RESTRICTED_VIEWER, D-M2-2), in the item and in the listing (T-AUTHZ-03);
//   - auditing: every refusal (403, 404 CASE_NOT_FOUND, 409, 422 USER_NOT_ELIGIBLE) leaves
//     exactly one DENIED row naming the route's audit action; allowed probes, 400, 428 and
//     the unaudited 404 CASE_MEMBER_NOT_FOUND leave none;
//   - nothing changes: request bodies are valid but chosen so that an ALLOWED call stops just
//     before writing (PATCH without If-Match → 428; a member or lead who holds no eligible
//     role → 422; an unknown member id → 404; an unchanged case role → 200 without a write;
//     an unknown category → 422; M5: a status change to the current status → 409
//     INVALID_STATUS_TRANSITION; archive or reopen without a reason → 422 REASON_REQUIRED, or
//     the state answer first), so case rows, member rows and history are compared before and after.
//
// States: OPEN (NEW); CLOSED; ARCHIVED (CLOSED + archived); INACTIVE (C-9: the owning
// department is INACTIVE, the case NEW). CLOSED and archived are set up as fixtures, so that
// each state is reached the same way; the lifecycle routes themselves are tested in
// phase7-lifecycle.e2e.test.ts.
//
// T-AUTHZ-07 (case part) and P-11: a member whose eligible role is revoked, or whose account is
// deactivated, is refused on the NEXT request.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../../src/platform/database/prisma.service';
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
async function call(who: FxUser, path: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}): Promise<Res> {
  const token = await fake.token({ sub: who.sub });
  const r = await fetch(s.url(path), {
    method: init.method ?? 'GET',
    headers: { authorization: `Bearer ${token}`, ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}), ...init.headers },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : undefined, requestId: r.headers.get('x-request-id')! };
}
const uniq = () => Math.random().toString(16).slice(2, 10);

// ---------------------------------------------------------------- personas and world

const PERSONAS = ['SA', 'AUD', 'DA', 'DA2', 'LEAD', 'INV', 'CON', 'REV', 'RV', 'GONE', 'IO2', 'PO2'] as const;
type Persona = (typeof PERSONAS)[number];
/*
 *  SA, AUD  platform roles only                     (no case cells: T-AUTHZ-11, 12)
 *  DA       DEPARTMENT_ADMIN of the owning department d1, not a member (§7.1 DA column)
 *  DA2      DEPARTMENT_ADMIN of d2, the department the cross-department members come from
 *  LEAD     INVESTIGATING_OFFICER of d1, created the case: LEAD_INVESTIGATOR
 *  INV      POLICE_OFFICER of d1: INVESTIGATOR via d1
 *  CON      FORENSIC_EXPERT of d2: CONTRIBUTOR via d2 (cross-department)
 *  REV      PROSECUTOR of d2: REVIEWER via d2
 *  RV       COURT_AUTHORITY of d2: RESTRICTED_VIEWER via d2
 *  GONE     FORENSIC_EXPERT of d2 with an open CONTRIBUTOR row, whose role was then revoked
 *           (an ineffective row grants nothing: T-AUTHZ-07/24); no role left at all
 *  IO2      INVESTIGATING_OFFICER of d1, not a member (department membership never shows a case)
 *  PO2      POLICE_OFFICER of d1, not a member
 */
type State = 'OPEN' | 'CLOSED' | 'ARCHIVED' | 'INACTIVE';

async function world(state: State) {
  const d1 = await fx.department();
  const d2 = await fx.department();
  const p = (roles: RoleCode[], depts: string[]) => fx.persona(roles, depts);
  const [DA, DA2, LEAD, INV, CON, REV, RV, GONE, IO2, PO2, probe] = await Promise.all([
    p(['DEPARTMENT_ADMIN'], [d1.id]), p(['DEPARTMENT_ADMIN'], [d2.id]), p(['INVESTIGATING_OFFICER'], [d1.id]),
    p(['POLICE_OFFICER'], [d1.id]), p(['FORENSIC_EXPERT'], [d2.id]), p(['PROSECUTOR'], [d2.id]), p(['COURT_AUTHORITY'], [d2.id]),
    p(['FORENSIC_EXPERT'], [d2.id]), p(['INVESTIGATING_OFFICER'], [d1.id]), p(['POLICE_OFFICER'], [d1.id]),
    fx.user(), // holds no role and no membership: every assignment of it is 422 ROLE_NOT_HELD
  ]);
  const who: Record<Persona, FxUser> = { SA: sa, AUD: aud, DA, DA2, LEAD, INV, CON, REV, RV, GONE, IO2, PO2 };
  const created = await call(LEAD, '/api/v1/cases', { method: 'POST', body: { title: `Matrix case ${uniq()}`, categoryId: otherCategoryId, owningDepartmentId: d1.id } });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const caseId = created.body.id as string;
  const row = (u: FxUser, caseRole: CaseRole, via: string) =>
    db.caseMember.create({ data: { caseId, userId: u.id, caseRole, viaDepartmentId: via, assignedById: LEAD.id }, select: { id: true } });
  await row(INV, 'INVESTIGATOR', d1.id);
  await row(CON, 'CONTRIBUTOR', d2.id);
  await row(REV, 'REVIEWER', d2.id);
  const rvRow = (await row(RV, 'RESTRICTED_VIEWER', d2.id)).id;
  await row(GONE, 'CONTRIBUTOR', d2.id);
  await db.userRoleAssignment.updateMany({ where: { userId: GONE.id, revokedAt: null }, data: { revokedAt: new Date(), revokeReason: 'synthetic', revokeCause: 'MANUAL' } });

  if (state === 'CLOSED' || state === 'ARCHIVED') await db.case.update({ where: { id: caseId }, data: { status: 'CLOSED' } });
  if (state === 'ARCHIVED') await db.case.update({ where: { id: caseId }, data: { isArchived: true, archivedById: DA.id, archiveReason: 'synthetic' } });
  if (state === 'INACTIVE') await fx.setDepartmentStatus(d1.id, 'INACTIVE');
  return { d1, d2, who, caseId, rvRow, probe };
}
type World = Awaited<ReturnType<typeof world>>;

const snapshot = async (caseId: string) => ({
  rowVersion: (await db.case.findUniqueOrThrow({ where: { id: caseId } })).rowVersion,
  members: (await db.caseMember.findMany({ where: { caseId }, orderBy: { id: 'asc' } })).map((m) => [m.id, m.caseRole, m.removedAt?.toISOString() ?? null]),
  events: await db.caseEvent.count({ where: { caseId } }),
  cases: await db.case.count(),
});

// ---------------------------------------------------------------- expected answers

const NF = '404 CASE_NOT_FOUND';
const RF = '403 CASE_ROLE_FORBIDDEN';
const PD = '403 PERMISSION_DENIED';
const DI = '409 DEPARTMENT_INACTIVE';
const RO = '409 CASE_READ_ONLY';
const NE = '422 USER_NOT_ELIGIBLE';
const MNF = '404 CASE_MEMBER_NOT_FOUND';
const NC = '409 CASE_NOT_CLOSED';
const IST = '409 INVALID_STATUS_TRANSITION';
const RR = '422 REASON_REQUIRED'; // not audited (an input problem, like 400)
const AA = '409 CASE_ALREADY_ARCHIVED'; // not audited (a repeat that changes nothing)

/** Expected answer per persona: `rest` for everyone not named. */
const cells = (named: Partial<Record<Persona, string>>, rest: string): Record<Persona, string> =>
  Object.fromEntries(PERSONAS.map((p) => [p, named[p] ?? rest])) as Record<Persona, string>;

/** Answers that are refusals and therefore audited (exactly one DENIED row). */
const AUDITED = new Set([NF, RF, PD, DI, RO, NE, NC, IST]);

interface Route { name: string; m: string; path: (w: World) => string; body?: (w: World) => unknown; headers?: Record<string, string>; audit: string; expect: Record<Persona, string> }

function routes(state: State): Route[] {
  const open = state === 'OPEN';
  const closed = state === 'CLOSED' || state === 'ARCHIVED';
  const inactive = state === 'INACTIVE';
  // Who sees the case: its effective members, and the DA of the owning department while it is ACTIVE (C-9: R-5).
  const seen = { LEAD: '200', INV: '200', CON: '200', REV: '200', RV: '200', ...(inactive ? {} : { DA: '200' }) };
  // Member-only reads (members, history): RESTRICTED_VIEWER summary only (403).
  const memberRead = { ...seen, RV: RF };
  // Mutations by the lead or the DA: OPEN → the probe's answer; CLOSED/archived → 409 state; INACTIVE → lead 409 (U-1), DA invisible.
  const manage = (allowed: string, roleOthers = RF) => ({
    INV: roleOthers, CON: roleOthers, REV: roleOthers, RV: roleOthers,
    LEAD: inactive ? DI : closed ? RO : allowed,
    ...(inactive ? {} : { DA: closed ? RO : allowed }),
  });
  const r: Route[] = [
    { name: 'GET /cases/:id', m: 'GET', path: (w) => `/api/v1/cases/${w.caseId}`, audit: 'case.read', expect: cells(seen, NF) },
    {
      name: 'PATCH /cases/:id (valid body, no If-Match)', m: 'PATCH', path: (w) => `/api/v1/cases/${w.caseId}`, body: () => ({ title: 'Matrix probe title' }), audit: 'case.update',
      expect: cells({
        LEAD: inactive ? DI : closed ? RO : '428 PRECONDITION_REQUIRED', INV: inactive ? DI : closed ? RO : '428 PRECONDITION_REQUIRED',
        CON: RF, REV: RF, RV: RF, ...(inactive ? {} : { DA: RF }),
      }, NF),
    },
    { name: 'GET /cases/:id/history', m: 'GET', path: (w) => `/api/v1/cases/${w.caseId}/history`, audit: 'case.read', expect: cells(memberRead, NF) },
    { name: 'GET /cases/:id/members', m: 'GET', path: (w) => `/api/v1/cases/${w.caseId}/members`, audit: 'case.read', expect: cells(memberRead, NF) },
    {
      name: 'GET /cases/:id/eligible-members', m: 'GET', path: (w) => `/api/v1/cases/${w.caseId}/eligible-members?caseRole=CONTRIBUTOR&q=zz`, audit: 'case.read',
      // A read: no state check (an eligible list on a CLOSED case changes nothing).
      expect: cells({ INV: RF, CON: RF, REV: RF, RV: RF, LEAD: inactive ? DI : '200', ...(inactive ? {} : { DA: '200' }) }, NF),
    },
    {
      name: 'POST /cases/:id/members (target holds no role)', m: 'POST', path: (w) => `/api/v1/cases/${w.caseId}/members`, audit: 'case.member_add',
      body: (w) => ({ userId: w.probe.id, caseRole: 'CONTRIBUTOR', viaDepartmentId: w.d1.id }), expect: cells(manage(NE), NF),
    },
    {
      name: 'PATCH /cases/:id/members/:rv (unchanged role)', m: 'PATCH', path: (w) => `/api/v1/cases/${w.caseId}/members/${w.rvRow}`, audit: 'case.member_role_change',
      body: () => ({ caseRole: 'RESTRICTED_VIEWER' }), expect: cells(manage('200'), NF),
    },
    {
      // Q-32: removal is allowed on CLOSED and archived cases, so the unknown member id answers there too.
      name: 'POST /cases/:id/members/:unknown/remove', m: 'POST', path: (w) => `/api/v1/cases/${w.caseId}/members/${randomUUID()}/remove`, audit: 'case.member_remove',
      body: () => ({ reason: 'matrix probe' }),
      expect: cells({ INV: RF, CON: RF, REV: RF, RV: RF, LEAD: inactive ? DI : MNF, ...(inactive ? {} : { DA: MNF }) }, NF),
    },
    {
      // case.lead:assign is the DA's alone: no case role carries it (the lead included).
      name: 'POST /cases/:id/lead (new lead holds no role)', m: 'POST', path: (w) => `/api/v1/cases/${w.caseId}/lead`, audit: 'case.lead_assign',
      body: (w) => ({ newLeadUserId: w.probe.id, viaDepartmentId: w.d1.id, previousLeadNewRole: 'REMOVE', reason: 'matrix probe' }),
      expect: cells({ LEAD: RF, INV: RF, CON: RF, REV: RF, RV: RF, ...(inactive ? {} : { DA: closed ? RO : NE }) }, NF),
    },
    {
      // M5: the current status as both expected and new status: never a transition.
      name: 'POST /cases/:id/status (to the current status)', m: 'POST', path: (w) => `/api/v1/cases/${w.caseId}/status`, audit: 'case.status_change',
      body: () => (closed ? { expectedStatus: 'CLOSED', newStatus: 'CLOSED', reason: 'matrix probe' } : { expectedStatus: 'NEW', newStatus: 'NEW' }),
      // case:change-status is the LEAD's alone; the DA holds no such permission (403 while it sees the case).
      expect: cells({ LEAD: inactive ? DI : closed ? RO : IST, INV: RF, CON: RF, REV: RF, RV: RF, ...(inactive ? {} : { DA: RF }) }, NF),
    },
    {
      name: 'POST /cases/:id/archive (no reason)', m: 'POST', path: (w) => `/api/v1/cases/${w.caseId}/archive`, audit: 'case.archive', body: () => ({}),
      expect: cells({
        INV: RF, CON: RF, REV: RF, RV: RF,
        LEAD: inactive ? DI : state === 'ARCHIVED' ? AA : closed ? RR : NC,
        ...(inactive ? {} : { DA: state === 'ARCHIVED' ? AA : closed ? RR : NC }),
      }, NF),
    },
    {
      // case:reopen is the DA's alone (Q-04): the lead included, every member gets 403.
      name: 'POST /cases/:id/reopen (no reason)', m: 'POST', path: (w) => `/api/v1/cases/${w.caseId}/reopen`, audit: 'case.reopen', body: () => ({}),
      expect: cells({ LEAD: RF, INV: RF, CON: RF, REV: RF, RV: RF, ...(inactive ? {} : { DA: closed ? RR : NC }) }, NF),
    },
    {
      name: 'POST /cases (unknown category)', m: 'POST', path: () => '/api/v1/cases', audit: 'case.create',
      body: (w) => ({ title: 'Matrix probe case', categoryId: randomUUID(), owningDepartmentId: w.d1.id }),
      // Only an IO of the named department reaches the category check; an IO of an INACTIVE one gets 409 (D-M2-1).
      expect: cells({ LEAD: inactive ? DI : '422 CATEGORY_NOT_FOUND', IO2: inactive ? DI : '422 CATEGORY_NOT_FOUND' }, PD),
    },
    { name: 'GET /cases', m: 'GET', path: () => '/api/v1/cases?archived=any&limit=100', audit: 'case.read', expect: cells({ SA: PD, AUD: PD, GONE: PD }, '200') },
  ];
  if (open) {
    // Reference data: not case-scoped, so checked once.
    r.push(
      { name: 'GET /case-categories', m: 'GET', path: () => '/api/v1/case-categories', audit: '', expect: cells({}, '200') },
      { name: 'POST /case-categories (empty body)', m: 'POST', path: () => '/api/v1/case-categories', body: () => ({}), audit: 'category.create', expect: cells({ SA: '400 VALIDATION_FAILED' }, PD) },
      { name: 'PATCH /case-categories/:OTHER (empty body)', m: 'PATCH', path: () => `/api/v1/case-categories/${otherCategoryId}`, body: () => ({}), audit: 'category.update', expect: cells({ SA: '400 VALIDATION_FAILED' }, PD) },
    );
  }
  return r;
}

/** Personas for whom GET /cases/{id} is 200 in this state: the listing must show the case to exactly them. */
const listedFor = (state: State): Persona[] => ['LEAD', 'INV', 'CON', 'REV', 'RV', ...(state === 'INACTIVE' ? [] : ['DA' as const])];

// ---------------------------------------------------------------- the matrix

const SUMMARY_KEYS = ['category', 'createdAt', 'id', 'isArchived', 'lead', 'owningDepartment', 'priority', 'referenceNumber', 'status', 'title', 'updatedAt'];
const FULL_KEYS = [...SUMMARY_KEYS, 'archiveReason', 'archivedAt', 'closedAt', 'createdBy', 'description', 'documentCount', 'myCaseRole', 'rowVersion', 'statusChangedAt'].sort();
const RESTRICTED_KEYS = [...SUMMARY_KEYS, 'documentCount', 'myCaseRole'].sort();

for (const state of ['OPEN', 'CLOSED', 'ARCHIVED', 'INACTIVE'] as const) {
  test(`T-MATRIX-C ${state}: 12 personas × every case route, exact status and code, audited refusals, nothing written`, async () => {
    const w = await world(state);
    const before = await snapshot(w.caseId);
    const mismatches: string[] = [];
    for (const route of routes(state)) {
      for (const p of PERSONAS) {
        const r = await call(w.who[p], route.path(w), { method: route.m, body: route.body?.(w), headers: route.headers });
        const got = r.status >= 400 ? `${r.status} ${r.body?.code}` : String(r.status);
        const label = `${p.padEnd(4)} ${route.name}`;
        if (got !== route.expect[p]) { mismatches.push(`${label} → ${got}, expected ${route.expect[p]}`); continue; }
        const audit = await db.auditEvent.findMany({ where: { requestId: r.requestId, action: { not: 'auth.login' } } });
        if (AUDITED.has(got)) {
          const ok = audit.length === 1 && audit[0].outcome === 'DENIED' && audit[0].action === route.audit;
          if (!ok) mismatches.push(`${label}: expected one DENIED ${route.audit} row, got ${JSON.stringify(audit.map((a) => [a.action, a.outcome, a.reasonCode]))}`);
        } else if (audit.length) {
          mismatches.push(`${label}: ${got} must not be audited, got ${JSON.stringify(audit.map((a) => [a.action, a.outcome, a.reasonCode]))}`);
        }
        // Response shapes for the item (CASE-006, Q-03, D-M2-2).
        if (route.name === 'GET /cases/:id' && r.status === 200) {
          const keys = Object.keys(r.body).sort();
          const want = p === 'RV' ? RESTRICTED_KEYS : FULL_KEYS;
          if (JSON.stringify(keys) !== JSON.stringify(want)) mismatches.push(`${label}: keys ${keys.join(',')}`);
          if (p === 'RV' && r.body.lead && 'userId' in r.body.lead) mismatches.push(`${label}: lead user id disclosed to a RESTRICTED_VIEWER`);
          if (p !== 'RV' && r.body.lead?.userId !== w.who.LEAD.id) mismatches.push(`${label}: lead user id missing`);
          if (p === 'DA' && r.body.myCaseRole !== null) mismatches.push(`${label}: DA is not a member`);
        }
        // Listing (CASE-012, T-AUTHZ-03): visible exactly to the personas GET admits; same summary shape for all.
        if (route.name === 'GET /cases' && r.status === 200) {
          const mine = (r.body.data as Array<Record<string, any>>).find((c) => c.id === w.caseId);
          const shouldSee = listedFor(state).includes(p);
          if (Boolean(mine) !== shouldSee) mismatches.push(`${label}: case ${mine ? 'listed' : 'missing'}, expected ${shouldSee ? 'listed' : 'absent'}`);
          if (mine) {
            const keys = Object.keys(mine).sort();
            if (JSON.stringify(keys) !== JSON.stringify(SUMMARY_KEYS)) mismatches.push(`${label}: list keys ${keys.join(',')}`);
            if (p === 'RV' && mine.lead && 'userId' in mine.lead) mismatches.push(`${label}: lead user id disclosed in the listing`);
            if (p !== 'RV' && mine.lead?.userId !== w.who.LEAD.id) mismatches.push(`${label}: lead user id missing in the listing`);
          }
        }
      }
    }
    assert.deepEqual(mismatches, [], `${state}: persona × route mismatches:\n${mismatches.join('\n')}`);
    assert.deepEqual(await snapshot(w.caseId), before, 'no case, member or history row changed, and no case was created');
  });
}

// ---------------------------------------------------------------- T-AUTHZ-07 (case part), P-11

test('T-AUTHZ-07 (case part) / P-11 a same-department member whose role is revoked, or whose account is deactivated, is refused on the next request', async () => {
  const w = await world('OPEN');
  const { INV, CON, LEAD } = w.who;
  const etag = `"${(await db.case.findUniqueOrThrow({ where: { id: w.caseId } })).rowVersion}"`;
  // Before: INVESTIGATOR reads and may update (stopped at If-Match: a stale tag → 412).
  assert.equal((await call(INV, `/api/v1/cases/${w.caseId}`)).status, 200);
  assert.equal((await call(INV, `/api/v1/cases/${w.caseId}`, { method: 'PATCH', body: { title: 'x y' }, headers: { 'if-match': '"999"' } })).status, 412);

  // The POLICE_OFFICER grant behind INV's row is revoked; the row stays open but grants nothing (§6.3).
  await db.userRoleAssignment.updateMany({ where: { userId: INV.id, revokedAt: null }, data: { revokedAt: new Date(), revokeReason: 'synthetic', revokeCause: 'MANUAL' } });
  for (const [m, path, body, headers] of [
    ['GET', `/api/v1/cases/${w.caseId}`, undefined, undefined],
    ['GET', `/api/v1/cases/${w.caseId}/history`, undefined, undefined],
    ['PATCH', `/api/v1/cases/${w.caseId}`, { title: 'After revocation' }, { 'if-match': etag }],
  ] as const) {
    const r = await call(INV, path, { method: m, body, headers });
    // No role left at all: the guard already answers (the same 404 as a missing case).
    assert.deepEqual([r.status, r.body?.code], [404, 'CASE_NOT_FOUND'], `${m} ${path}`);
  }
  const members = await call(LEAD, `/api/v1/cases/${w.caseId}/members`);
  assert.equal(members.body.data.find((m: any) => m.user.id === INV.id)?.effective, false, 'the lead sees the row as ineffective');

  // A cross-department member whose account is deactivated: the next request is refused at authentication.
  await deactivateDirectly(db, [CON.id], 'synthetic deactivation');
  const r = await call(CON, `/api/v1/cases/${w.caseId}`);
  assert.deepEqual([r.status, r.body?.code], [403, 'USER_NOT_ACTIVE']);
  assert.equal((await db.case.findUniqueOrThrow({ where: { id: w.caseId } })).title.startsWith('Matrix case'), true, 'the case was not changed');
});
