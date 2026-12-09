// T-CASE-06, T-CASE-11, T-CASE-14 and the lifecycle part of CASE-007/014/016 (Phase 7 M5;
// Q-04; AUTHORIZATION_DESIGN §7.2, §8; M1 design §4.1, §5, §7; API_DESIGN §7) over real HTTP
// on the isolated test stack (test PostgreSQL; fake OIDC issuer):
//   - status (LEAD only): every Q-04 transition succeeds; every other pair is 409
//     INVALID_STATUS_TRANSITION (audited); leaving CLOSED only through reopen (CASE_READ_ONLY);
//     expectedStatus guard (409 STATUS_CHANGED_CONCURRENTLY, audited: user decision 2026-12-09); reason required to
//     close (422 REASON_REQUIRED, not audited); concurrent changes → exactly one succeeds;
//   - archive (LEAD or the owning DA, only from CLOSED): 409 CASE_NOT_CLOSED (audited), 409
//     CASE_ALREADY_ARCHIVED (not audited), reason required; an archived case stays readable and
//     read-only, nothing is deleted;
//   - reopen (the owning DA only, reason required): from CLOSED or archived → UNDER_INVESTIGATION,
//     archive fields cleared; the lead → 403; another department's DA → 404;
//   - each success: one case_events row (STATUS_CHANGED / CASE_ARCHIVED / CASE_REOPENED) with the
//     complete reason and one SUCCESS audit row with the allow-listed keys (reason cut at 500
//     code points in the audit copy only); each refusal: one DENIED row or none, as stated, and
//     no business rows.
// The persona × route × state cells of these routes are in phase7-matrix (T-MATRIX-C).
import test from 'node:test';
import assert from 'node:assert/strict';
import { PrismaService } from '../../src/platform/database/prisma.service';
import type { RoleCode } from '../../src/security/authorization/roles';
import { STATUS_TRANSITIONS } from '../../src/modules/cases/cases.service';
import { CASE_STATUSES, type CaseStatusValue } from '../../src/modules/cases/cases.dto';
import { startFakeIssuer, type FakeIssuer } from '../support/fake-issuer';
import { cleanupSyntheticUsers, fixtures, type FxUser } from '../support/fixtures';
import { ensureTestEnvironment, startApp, testConfig, type RunningApp } from '../support/test-app';

let fake: FakeIssuer;
let s: RunningApp;
let db: PrismaService['client'];
let fx: ReturnType<typeof fixtures>;
let otherCategoryId: string;

test.before(async () => {
  await ensureTestEnvironment();
  fake = await startFakeIssuer();
  s = await startApp(testConfig({ OIDC_ISSUER: fake.issuer, HEALTH_STARTUP_GRACE_MS: '0' }));
  db = s.app.get(PrismaService).client;
  fx = fixtures(db);
  otherCategoryId = (await db.caseCategory.findUniqueOrThrow({ where: { code: 'OTHER' } })).id;
});
test.after(async () => {
  if (db) await cleanupSyntheticUsers(db); // BL-P5-14
  await s.close(); await fake.close();
});

type Res = { status: number; body: any; requestId: string; etag: string | null };
async function call(who: FxUser, path: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}): Promise<Res> {
  const token = await fake.token({ sub: who.sub });
  const r = await fetch(s.url(path), {
    method: init.method ?? 'GET',
    headers: { authorization: `Bearer ${token}`, ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}), ...init.headers },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : undefined, requestId: r.headers.get('x-request-id')!, etag: r.headers.get('etag') };
}
const uniq = () => Math.random().toString(16).slice(2, 10);
const auditFor = (requestId: string) => db.auditEvent.findMany({ where: { requestId, action: { not: 'auth.login' } }, orderBy: { id: 'asc' } });
const eventsFor = (requestId: string) => db.caseEvent.findMany({ where: { requestId }, orderBy: { id: 'asc' } });
const row = (caseId: string) => db.case.findUniqueOrThrow({ where: { id: caseId } });
const code = (r: Res) => [r.status, r.body?.code];

/** d1 owns the case; lead (IO) created it; da administers d1; inv is an INVESTIGATOR; da2 administers d2. */
async function world() {
  const d1 = await fx.department();
  const d2 = await fx.department();
  const p = (roles: RoleCode[], depts: string[]) => fx.persona(roles, depts);
  const [lead, da, inv, da2, po] = await Promise.all([
    p(['INVESTIGATING_OFFICER'], [d1.id]), p(['DEPARTMENT_ADMIN'], [d1.id]), p(['POLICE_OFFICER'], [d1.id]),
    p(['DEPARTMENT_ADMIN'], [d2.id]), p(['POLICE_OFFICER'], [d1.id]),
  ]);
  const created = await call(lead, '/api/v1/cases', { method: 'POST', body: { title: `Lifecycle case ${uniq()}`, categoryId: otherCategoryId, owningDepartmentId: d1.id } });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const caseId = created.body.id as string;
  await db.caseMember.create({ data: { caseId, userId: inv.id, caseRole: 'INVESTIGATOR', viaDepartmentId: d1.id, assignedById: lead.id } });
  return { d1, d2, lead, da, inv, da2, po, caseId };
}
type World = Awaited<ReturnType<typeof world>>;

const status = (who: FxUser, caseId: string, body: Record<string, unknown>) => call(who, `/api/v1/cases/${caseId}/status`, { method: 'POST', body });
const archive = (who: FxUser, caseId: string, body: Record<string, unknown> = { reason: 'synthetic archive' }) => call(who, `/api/v1/cases/${caseId}/archive`, { method: 'POST', body });
const reopen = (who: FxUser, caseId: string, body: Record<string, unknown> = { reason: 'synthetic reopen' }) => call(who, `/api/v1/cases/${caseId}/reopen`, { method: 'POST', body });

/** Moves the case along `path` (each step a valid transition), asserting each success. */
async function walk(w: World, path: CaseStatusValue[]): Promise<void> {
  for (let i = 1; i < path.length; i++) {
    const r = await status(w.lead, w.caseId, { expectedStatus: path[i - 1], newStatus: path[i], ...(path[i] === 'CLOSED' ? { reason: 'synthetic close' } : {}) });
    assert.equal(r.status, 200, `${path[i - 1]} → ${path[i]}: ${JSON.stringify(r.body)}`);
  }
}

/** Exactly one DENIED audit row with this action and reason; no history row; the case unchanged. */
async function assertDenied(r: Res, action: string, reasonCode: string, caseId: string, rowVersion: number) {
  const a = await auditFor(r.requestId);
  assert.deepEqual(a.map((x) => [x.action, x.outcome, x.reasonCode]), [[action, 'DENIED', reasonCode]], JSON.stringify(r.body));
  assert.equal((await eventsFor(r.requestId)).length, 0, 'no history row for a refusal');
  assert.equal((await row(caseId)).rowVersion, rowVersion, 'the case is unchanged');
}
/** No audit row and no history row at all; the case unchanged. */
async function assertQuiet(r: Res, caseId: string, rowVersion: number) {
  assert.deepEqual(await auditFor(r.requestId), [], `not audited: ${JSON.stringify(r.body)}`);
  assert.equal((await eventsFor(r.requestId)).length, 0);
  assert.equal((await row(caseId)).rowVersion, rowVersion, 'the case is unchanged');
}

// ---------------------------------------------------------------- status (T-CASE-06)

test('T-CASE-06a every Q-04 transition: 200 CaseDto + ETag, row_version +1, one STATUS_CHANGED event and one SUCCESS audit row', async () => {
  // The open-state graph in one walk (7 edges), then closing from each open status (4 edges).
  const w = await world();
  const path: CaseStatusValue[] = ['NEW', 'UNDER_INVESTIGATION', 'UNDER_REVIEW', 'PENDING', 'UNDER_REVIEW', 'UNDER_INVESTIGATION', 'PENDING', 'UNDER_INVESTIGATION'];
  const seen = new Set<string>();
  for (let i = 1; i < path.length; i++) {
    const before = await row(w.caseId);
    const r = await status(w.lead, w.caseId, { expectedStatus: path[i - 1], newStatus: path[i] });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.status, path[i]);
    assert.equal(r.body.rowVersion, before.rowVersion + 1);
    assert.equal(r.etag, `"${before.rowVersion + 1}"`);
    assert.equal(r.body.myCaseRole, 'LEAD_INVESTIGATOR');
    const after = await row(w.caseId);
    assert.ok(after.statusChangedAt > before.statusChangedAt, 'status_changed_at set by the database');
    assert.equal(after.closedAt, null);
    const ev = await eventsFor(r.requestId);
    assert.deepEqual(ev.map((e) => [e.eventType, e.caseId, e.actorUserId]), [['STATUS_CHANGED', w.caseId, w.lead.id]]);
    assert.deepEqual(ev[0].details, { statusBefore: path[i - 1], statusAfter: path[i] });
    const a = await auditFor(r.requestId);
    assert.deepEqual(a.map((x) => [x.action, x.outcome, x.caseId, x.departmentId, x.resourceType, x.resourceId]), [['case.status_change', 'SUCCESS', w.caseId, w.d1.id, 'CASE', w.caseId]]);
    assert.deepEqual(a[0].metadata, { statusBefore: path[i - 1], statusAfter: path[i] });
    seen.add(`${path[i - 1]}>${path[i]}`);
  }
  for (const from of ['NEW', 'UNDER_INVESTIGATION', 'UNDER_REVIEW', 'PENDING'] as const) {
    const c = await world();
    await walk(c, from === 'NEW' ? ['NEW'] : from === 'UNDER_INVESTIGATION' ? ['NEW', from] : ['NEW', 'UNDER_INVESTIGATION', from]);
    const r = await status(c.lead, c.caseId, { expectedStatus: from, newStatus: 'CLOSED', reason: '  Investigation complete  ' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.status, 'CLOSED');
    assert.ok(r.body.closedAt, 'closed_at set by the database');
    assert.equal(r.body.isArchived, false);
    const ev = await eventsFor(r.requestId);
    assert.deepEqual(ev[0].details, { statusBefore: from, statusAfter: 'CLOSED', reason: 'Investigation complete' }, 'reason trimmed');
    assert.deepEqual((await auditFor(r.requestId))[0].metadata, { statusBefore: from, statusAfter: 'CLOSED', reason: 'Investigation complete' });
    seen.add(`${from}>CLOSED`);
  }
  const all = Object.entries(STATUS_TRANSITIONS).flatMap(([f, ts]) => ts.map((t) => `${f}>${t}`));
  assert.deepEqual([...seen].sort(), all.sort(), 'every approved transition exercised');
  assert.equal(all.length, 11);
});

test('T-CASE-06b every other status pair is refused: 409 INVALID_STATUS_TRANSITION (audited, with the pair) or, from CLOSED, 409 CASE_READ_ONLY', async () => {
  const w = await world();
  const reach: Record<CaseStatusValue, CaseStatusValue[]> = {
    NEW: ['NEW'], UNDER_INVESTIGATION: ['NEW', 'UNDER_INVESTIGATION'], UNDER_REVIEW: ['UNDER_INVESTIGATION', 'UNDER_REVIEW'],
    PENDING: ['UNDER_REVIEW', 'PENDING'], CLOSED: ['PENDING', 'CLOSED'],
  };
  let refused = 0;
  for (const from of CASE_STATUSES) {
    await walk(w, reach[from]);
    for (const to of CASE_STATUSES) {
      if (STATUS_TRANSITIONS[from].includes(to)) continue;
      const v = (await row(w.caseId)).rowVersion;
      const r = await status(w.lead, w.caseId, { expectedStatus: from, newStatus: to, reason: 'synthetic' });
      if (from === 'CLOSED') {
        assert.deepEqual(code(r), [409, 'CASE_READ_ONLY'], `CLOSED → ${to}`);
        await assertDenied(r, 'case.status_change', 'CASE_READ_ONLY', w.caseId, v);
      } else {
        assert.deepEqual(code(r), [409, 'INVALID_STATUS_TRANSITION'], `${from} → ${to}`);
        await assertDenied(r, 'case.status_change', 'INVALID_STATUS_TRANSITION', w.caseId, v);
        assert.deepEqual((await auditFor(r.requestId))[0].metadata, { permission: 'case:change-status', statusBefore: from, statusAfter: to });
      }
      refused++;
    }
  }
  assert.equal(refused, 25 - 11, 'the whole 5 × 5 grid minus the approved transitions');
});

test('T-CASE-06c expectedStatus, reason and body rules: 409 STATUS_CHANGED_CONCURRENTLY (audited), 422 REASON_REQUIRED (not audited); 400 for bad bodies', async () => {
  const w = await world();
  const v = (await row(w.caseId)).rowVersion;
  // A stale view, even with a transition that would be valid from it.
  const stale = await status(w.lead, w.caseId, { expectedStatus: 'UNDER_INVESTIGATION', newStatus: 'UNDER_REVIEW' });
  assert.deepEqual(code(stale), [409, 'STATUS_CHANGED_CONCURRENTLY']);
  await assertDenied(stale, 'case.status_change', 'STATUS_CHANGED_CONCURRENTLY', w.caseId, v);
  // The row names the actual status and the requested one (the allow-listed keys only).
  assert.deepEqual((await auditFor(stale.requestId))[0].metadata, { permission: 'case:change-status', statusBefore: 'NEW', statusAfter: 'UNDER_REVIEW' });
  // Closing needs a reason: missing, null, empty or blank.
  for (const reason of [undefined, null, '', '   \t ']) {
    const r = await status(w.lead, w.caseId, { expectedStatus: 'NEW', newStatus: 'CLOSED', ...(reason !== undefined ? { reason } : {}) });
    assert.deepEqual(code(r), [422, 'REASON_REQUIRED'], JSON.stringify(reason));
    await assertQuiet(r, w.caseId, v);
  }
  // Other transitions do not need one.
  const ok = await status(w.lead, w.caseId, { expectedStatus: 'NEW', newStatus: 'UNDER_INVESTIGATION' });
  assert.equal(ok.status, 200);
  assert.deepEqual((await eventsFor(ok.requestId))[0].details, { statusBefore: 'NEW', statusAfter: 'UNDER_INVESTIGATION' });
  // Body validation answers before the policy for anyone past the guard (400, not audited).
  const v2 = (await row(w.caseId)).rowVersion;
  const bad: Array<Record<string, unknown>> = [
    { newStatus: 'UNDER_REVIEW' },
    { expectedStatus: 'UNDER_INVESTIGATION' },
    { expectedStatus: 'UNDER_INVESTIGATION', newStatus: 'ARCHIVED' },
    { expectedStatus: 'under_investigation', newStatus: 'UNDER_REVIEW' },
    { expectedStatus: 'UNDER_INVESTIGATION', newStatus: 'UNDER_REVIEW', reason: 'x'.repeat(1001) },
    { expectedStatus: 'UNDER_INVESTIGATION', newStatus: 'UNDER_REVIEW', reason: 'a\u0000b' },
    { expectedStatus: 'UNDER_INVESTIGATION', newStatus: 'UNDER_REVIEW', reason: 7 },
    // Mass assignment (T-AUTHZ-16): server-controlled fields can't ride along.
    { expectedStatus: 'UNDER_INVESTIGATION', newStatus: 'UNDER_REVIEW', isArchived: true },
    { expectedStatus: 'UNDER_INVESTIGATION', newStatus: 'UNDER_REVIEW', closedAt: '2026-01-01T00:00:00Z' },
  ];
  for (const b of bad) {
    const r = await status(w.lead, w.caseId, b);
    assert.deepEqual(code(r), [400, 'VALIDATION_FAILED'], JSON.stringify(b));
    await assertQuiet(r, w.caseId, v2);
  }
  // 1,000 code points (4-byte characters) are accepted: the event keeps it whole, the audit cuts it at 500.
  const long = '\u{1D11E}'.repeat(1000);
  const closed = await status(w.lead, w.caseId, { expectedStatus: 'UNDER_INVESTIGATION', newStatus: 'CLOSED', reason: long });
  assert.equal(closed.status, 200, JSON.stringify(closed.body));
  assert.equal((await eventsFor(closed.requestId))[0].details && ((await eventsFor(closed.requestId))[0].details as any).reason, long);
  assert.equal([...((await auditFor(closed.requestId))[0].metadata as any).reason].length, 500);
});

test('T-CASE-06d concurrent status changes: the row lock serializes them, exactly one succeeds; the rest get STATUS_CHANGED_CONCURRENTLY, or CASE_READ_ONLY once the winner closed the case', async () => {
  // Which request wins is up to the scheduler. Both outcomes are checked: open targets only (the
  // losers see a changed status), then with a CLOSED target among them (if it wins, the case is
  // read-only, and that state check comes before the expectedStatus check, M1 design §5 step 6).
  for (const targets of [
    ['UNDER_REVIEW', 'PENDING', 'UNDER_REVIEW', 'PENDING', 'UNDER_REVIEW'],
    ['UNDER_REVIEW', 'PENDING', 'CLOSED', 'UNDER_REVIEW', 'PENDING'],
  ] as CaseStatusValue[][]) {
    const w = await world();
    await walk(w, ['NEW', 'UNDER_INVESTIGATION']);
    const rs = await Promise.all(targets.map((t) => status(w.lead, w.caseId, { expectedStatus: 'UNDER_INVESTIGATION', newStatus: t, reason: 'race' })));
    const ok = rs.filter((r) => r.status === 200);
    assert.equal(ok.length, 1, JSON.stringify(rs.map(code)));
    const loserCode = ok[0].body.status === 'CLOSED' ? 'CASE_READ_ONLY' : 'STATUS_CHANGED_CONCURRENTLY';
    for (const r of rs.filter((x) => x.status !== 200)) {
      assert.deepEqual(code(r), [409, loserCode], `winner ${ok[0].body.status}`);
      // Both loser answers are audited: one DENIED row each, under the attempted action.
      assert.deepEqual((await auditFor(r.requestId)).map((a) => [a.action, a.outcome, a.reasonCode]), [['case.status_change', 'DENIED', loserCode]]);
    }
    assert.equal(await db.caseEvent.count({ where: { caseId: w.caseId, eventType: 'STATUS_CHANGED', requestId: { in: rs.map((r) => r.requestId) } } }), 1);
    assert.equal((await row(w.caseId)).status, ok[0].body.status);
  }
});

test('T-CASE-06e only the LEAD changes the status: INVESTIGATOR and the DA → 403 CASE_ROLE_FORBIDDEN, non-member → 404, all audited', async () => {
  const w = await world();
  const v = (await row(w.caseId)).rowVersion;
  const body = { expectedStatus: 'NEW', newStatus: 'UNDER_INVESTIGATION' };
  for (const who of [w.inv, w.da]) {
    const r = await status(who, w.caseId, body);
    assert.deepEqual(code(r), [403, 'CASE_ROLE_FORBIDDEN']);
    await assertDenied(r, 'case.status_change', 'CASE_ROLE_FORBIDDEN', w.caseId, v);
  }
  for (const who of [w.po, w.da2]) {
    const r = await status(who, w.caseId, body);
    assert.deepEqual(code(r), [404, 'CASE_NOT_FOUND']);
    await assertDenied(r, 'case.status_change', 'NOT_CASE_MEMBER', w.caseId, v);
  }
});

// ---------------------------------------------------------------- archive (T-CASE-11)

test('T-CASE-11a archive only from CLOSED (LEAD): CASE_NOT_CLOSED audited, REASON_REQUIRED, then 200 with the archive fields, event and audit; a repeat → CASE_ALREADY_ARCHIVED, not audited', async () => {
  const w = await world();
  let v = (await row(w.caseId)).rowVersion;
  const open = await archive(w.lead, w.caseId);
  assert.deepEqual(code(open), [409, 'CASE_NOT_CLOSED']);
  await assertDenied(open, 'case.archive', 'CASE_NOT_CLOSED', w.caseId, v);

  await walk(w, ['NEW', 'CLOSED']);
  v = (await row(w.caseId)).rowVersion;
  for (const body of [{}, { reason: '' }, { reason: '   ' }, { reason: null }]) {
    const r = await archive(w.lead, w.caseId, body);
    assert.deepEqual(code(r), [422, 'REASON_REQUIRED'], JSON.stringify(body));
    await assertQuiet(r, w.caseId, v);
  }
  const r = await archive(w.lead, w.caseId, { reason: ' Retention period reached ' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.etag, `"${v + 1}"`);
  assert.deepEqual([r.body.status, r.body.isArchived, r.body.archiveReason], ['CLOSED', true, 'Retention period reached']);
  assert.ok(r.body.archivedAt, 'archived_at set by the database');
  const c = await row(w.caseId);
  assert.deepEqual([c.archivedById, c.rowVersion], [w.lead.id, v + 1]);
  const ev = await eventsFor(r.requestId);
  assert.deepEqual(ev.map((e) => [e.eventType, e.details]), [['CASE_ARCHIVED', { reason: 'Retention period reached' }]]);
  const a = await auditFor(r.requestId);
  assert.deepEqual(a.map((x) => [x.action, x.outcome, x.departmentId]), [['case.archive', 'SUCCESS', w.d1.id]]);
  assert.deepEqual(a[0].metadata, { reason: 'Retention period reached' });

  const again = await archive(w.da, w.caseId);
  assert.deepEqual(code(again), [409, 'CASE_ALREADY_ARCHIVED']);
  await assertQuiet(again, w.caseId, v + 1);
});

test('T-CASE-11b the owning DA archives; INVESTIGATOR → 403, other DA → 404; an archived case stays readable, read-only and listed only with archived=true', async () => {
  const w = await world();
  await walk(w, ['NEW', 'CLOSED']);
  const v = (await row(w.caseId)).rowVersion;
  const inv = await archive(w.inv, w.caseId);
  assert.deepEqual(code(inv), [403, 'CASE_ROLE_FORBIDDEN']);
  await assertDenied(inv, 'case.archive', 'CASE_ROLE_FORBIDDEN', w.caseId, v);
  const other = await archive(w.da2, w.caseId);
  assert.deepEqual(code(other), [404, 'CASE_NOT_FOUND']);
  await assertDenied(other, 'case.archive', 'NOT_CASE_MEMBER', w.caseId, v);

  const r = await archive(w.da, w.caseId, { reason: 'DA archive' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.myCaseRole, null, 'the DA metadata view');
  assert.equal((await row(w.caseId)).archivedById, w.da.id);

  // Read-only (Q-04, CASE-007): metadata, status and member additions refused; reads continue.
  const etag = `"${v + 1}"`;
  assert.deepEqual(code(await call(w.lead, `/api/v1/cases/${w.caseId}`, { method: 'PATCH', body: { title: 'After archive' }, headers: { 'if-match': etag } })), [409, 'CASE_READ_ONLY']);
  assert.deepEqual(code(await status(w.lead, w.caseId, { expectedStatus: 'CLOSED', newStatus: 'UNDER_INVESTIGATION' })), [409, 'CASE_READ_ONLY']);
  assert.deepEqual(code(await call(w.lead, `/api/v1/cases/${w.caseId}/members`, { method: 'POST', body: { userId: w.po.id, caseRole: 'INVESTIGATOR', viaDepartmentId: w.d1.id } })), [409, 'CASE_READ_ONLY']);
  for (const who of [w.lead, w.inv, w.da]) assert.equal((await call(who, `/api/v1/cases/${w.caseId}`)).status, 200);
  assert.equal((await call(w.inv, `/api/v1/cases/${w.caseId}/history`)).status, 200);
  // CASE-016: archived is a flag, nothing is deleted; listing hides it by default (API_DESIGN §7).
  assert.equal(await db.case.count({ where: { id: w.caseId } }), 1);
  const ids = async (q: string) => ((await call(w.lead, `/api/v1/cases?limit=100${q}`)).body.data as Array<{ id: string }>).map((x) => x.id);
  assert.equal((await ids('')).includes(w.caseId), false);
  assert.equal((await ids('&archived=true')).includes(w.caseId), true);
  assert.equal((await ids('&archived=any')).includes(w.caseId), true);
});

test('T-CASE-11c concurrent archive requests: exactly one succeeds, the others get CASE_ALREADY_ARCHIVED', async () => {
  const w = await world();
  await walk(w, ['NEW', 'CLOSED']);
  const rs = await Promise.all([archive(w.lead, w.caseId), archive(w.da, w.caseId), archive(w.lead, w.caseId)]);
  assert.deepEqual(rs.map((r) => r.status).sort(), [200, 409, 409], JSON.stringify(rs.map(code)));
  for (const r of rs.filter((x) => x.status === 409)) assert.equal(r.body.code, 'CASE_ALREADY_ARCHIVED');
  assert.equal(await db.caseEvent.count({ where: { caseId: w.caseId, eventType: 'CASE_ARCHIVED' } }), 1);
});

// ---------------------------------------------------------------- reopen (T-CASE-14)

test('T-CASE-14 reopen: other DA → 404, LEAD → 403, DA without reason → 422 REASON_REQUIRED; with reason → UNDER_INVESTIGATION, archive cleared, event and audit', async () => {
  const w = await world();
  await walk(w, ['NEW', 'CLOSED']);
  const archived = await archive(w.lead, w.caseId, { reason: 'synthetic archive' });
  assert.equal(archived.status, 200);
  const v = (await row(w.caseId)).rowVersion;

  const other = await reopen(w.da2, w.caseId);
  assert.deepEqual(code(other), [404, 'CASE_NOT_FOUND']);
  await assertDenied(other, 'case.reopen', 'NOT_CASE_MEMBER', w.caseId, v);
  for (const who of [w.lead, w.inv]) {
    const r = await reopen(who, w.caseId);
    assert.deepEqual(code(r), [403, 'CASE_ROLE_FORBIDDEN']);
    await assertDenied(r, 'case.reopen', 'CASE_ROLE_FORBIDDEN', w.caseId, v);
  }
  for (const body of [{}, { reason: '' }, { reason: ' \n ' }]) {
    const r = await reopen(w.da, w.caseId, body);
    assert.deepEqual(code(r), [422, 'REASON_REQUIRED'], JSON.stringify(body));
    await assertQuiet(r, w.caseId, v);
  }

  const r = await reopen(w.da, w.caseId, { reason: 'New evidence received' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual([r.body.status, r.body.isArchived, r.body.archivedAt, r.body.archiveReason, r.body.closedAt], ['UNDER_INVESTIGATION', false, null, null, null]);
  assert.equal(r.etag, `"${v + 1}"`);
  const c = await row(w.caseId);
  assert.deepEqual([c.archivedById, c.rowVersion], [null, v + 1]);
  const ev = await eventsFor(r.requestId);
  assert.deepEqual(ev.map((e) => [e.eventType, e.actorUserId, e.details]), [['CASE_REOPENED', w.da.id, { reason: 'New evidence received', wasArchived: true, statusAfter: 'UNDER_INVESTIGATION' }]]);
  const a = await auditFor(r.requestId);
  assert.deepEqual(a.map((x) => [x.action, x.outcome, x.departmentId]), [['case.reopen', 'SUCCESS', w.d1.id]]);
  assert.deepEqual(a[0].metadata, { reason: 'New evidence received', wasArchived: true });

  // Open again: the lead edits and changes status; reopening an open case → 409 CASE_NOT_CLOSED (audited).
  assert.equal((await call(w.lead, `/api/v1/cases/${w.caseId}`, { method: 'PATCH', body: { title: 'Reopened title' }, headers: { 'if-match': `"${v + 1}"` } })).status, 200);
  const v2 = (await row(w.caseId)).rowVersion;
  const notClosed = await reopen(w.da, w.caseId);
  assert.deepEqual(code(notClosed), [409, 'CASE_NOT_CLOSED']);
  await assertDenied(notClosed, 'case.reopen', 'CASE_NOT_CLOSED', w.caseId, v2);
  assert.equal((await status(w.lead, w.caseId, { expectedStatus: 'UNDER_INVESTIGATION', newStatus: 'UNDER_REVIEW' })).status, 200);
});

test('T-CASE-14b reopen of a CLOSED (not archived) case records wasArchived false; concurrent reopens → one 200, the rest CASE_NOT_CLOSED', async () => {
  const w = await world();
  await walk(w, ['NEW', 'UNDER_INVESTIGATION', 'CLOSED']);
  const rs = await Promise.all([reopen(w.da, w.caseId), reopen(w.da, w.caseId), reopen(w.da, w.caseId)]);
  assert.deepEqual(rs.map((r) => r.status).sort(), [200, 409, 409], JSON.stringify(rs.map(code)));
  for (const r of rs.filter((x) => x.status === 409)) assert.equal(r.body.code, 'CASE_NOT_CLOSED');
  const ok = rs.find((x) => x.status === 200)!;
  assert.deepEqual((await auditFor(ok.requestId))[0].metadata, { reason: 'synthetic reopen', wasArchived: false });
  assert.equal(await db.caseEvent.count({ where: { caseId: w.caseId, eventType: 'CASE_REOPENED' } }), 1);
});

// ---------------------------------------------------------------- C-9 and history

test('C-9 owning department INACTIVE: status and archive → 409 DEPARTMENT_INACTIVE for the lead; reopen and archive by the DA → 404 (its view stops)', async () => {
  const w = await world();
  await walk(w, ['NEW', 'CLOSED']);
  await fx.setDepartmentStatus(w.d1.id, 'INACTIVE');
  try {
    const v = (await row(w.caseId)).rowVersion;
    const a = await archive(w.lead, w.caseId);
    assert.deepEqual(code(a), [409, 'DEPARTMENT_INACTIVE']);
    await assertDenied(a, 'case.archive', 'DEPARTMENT_INACTIVE', w.caseId, v);
    for (const [r, action] of [[await reopen(w.da, w.caseId), 'case.reopen'], [await archive(w.da, w.caseId), 'case.archive']] as const) {
      assert.deepEqual(code(r), [404, 'CASE_NOT_FOUND']);
      await assertDenied(r, action, 'NOT_CASE_MEMBER', w.caseId, v);
    }
    assert.equal((await call(w.lead, `/api/v1/cases/${w.caseId}`)).status, 200, 'members keep reading (D-3)');
  } finally {
    await fx.setDepartmentStatus(w.d1.id, 'ACTIVE');
  }
  assert.equal((await reopen(w.da, w.caseId)).status, 200, 'after reactivation the DA reopens again');
});

test('CASE-014 history lists the lifecycle events newest first, filterable by type; members and the DA read it', async () => {
  const w = await world();
  await walk(w, ['NEW', 'UNDER_INVESTIGATION', 'CLOSED']);
  assert.equal((await archive(w.lead, w.caseId)).status, 200);
  assert.equal((await reopen(w.da, w.caseId)).status, 200);
  const h = await call(w.inv, `/api/v1/cases/${w.caseId}/history?limit=10`);
  assert.equal(h.status, 200, JSON.stringify(h.body));
  const types = (h.body.data as Array<{ eventType: string }>).map((e) => e.eventType);
  assert.deepEqual(types.slice(0, 4), ['CASE_REOPENED', 'CASE_ARCHIVED', 'STATUS_CHANGED', 'STATUS_CHANGED']);
  const f = await call(w.da, `/api/v1/cases/${w.caseId}/history?eventType=CASE_ARCHIVED,CASE_REOPENED`);
  assert.deepEqual((f.body.data as Array<{ eventType: string }>).map((e) => e.eventType), ['CASE_REOPENED', 'CASE_ARCHIVED']);
});
