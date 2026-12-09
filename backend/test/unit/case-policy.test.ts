// T-CASE-U (Phase 7 M2): CasePolicy, pure code.
//   - caseAccess / decideCase: visibility, the §7.1 permissions, D-3 read-only, U-1, the DA view;
//   - visibleCasesWhere (the listing predicate) agrees with caseAccess(...).visible for every
//     generated subject × owning department × membership row (CASE-012: list = what GET allows);
//   - the Phase 7 audit catalogue (M1 design §7.1) and case.read DENIED-only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { caseAccess, decideCase, restrictedCasesWhere, visibleCasesWhere } from '../../src/modules/cases/case-policy';
import { couldHold } from '../../src/security/authorization/permission-matrix';
import { DENIED_ONLY_ACTIONS, sanitizeMetadata } from '../../src/security/audit/audit.service';
import { CASE_ROLE_MATRIX, CASE_ROLES, DA_NON_MEMBER_CASE_PERMISSIONS, type CaseRole } from '../../src/security/authorization/case-role-matrix';
import type { RoleCode } from '../../src/security/authorization/roles';
import type { AuthorizationSubject } from '../../src/security/authorization/subject';

const D1 = 'd1'; const D2 = 'd2'; const D3 = 'd3';

function subject(spec: { platform?: RoleCode[]; dept?: Record<string, RoleCode[]>; readOnly?: Record<string, RoleCode[]> }): AuthorizationSubject {
  const map = (o: Record<string, RoleCode[]> = {}) => new Map(Object.entries(o).map(([k, v]) => [k, new Set(v)]));
  return { userId: 'actor', platformRoles: new Set(spec.platform ?? []), departmentRoles: map(spec.dept), readOnlyDepartmentRoles: map(spec.readOnly) };
}
const row = (caseRole: CaseRole, viaDepartmentId: string) => ({ caseRole, viaDepartmentId });
const kind = (d: ReturnType<typeof decideCase>) => (d.kind === 'ALLOW' ? 'ALLOW' : `${d.kind}:${d.reason}`);

test('T-CASE-U01 department membership alone never makes a case visible; SA and AUDITOR see nothing', () => {
  for (const s of [
    subject({ dept: { [D1]: ['INVESTIGATING_OFFICER', 'POLICE_OFFICER', 'FORENSIC_EXPERT', 'PROSECUTOR', 'COURT_AUTHORITY'] } }),
    subject({ platform: ['SUPER_ADMIN'] }), subject({ platform: ['AUDITOR'] }), subject({}),
  ]) {
    const a = caseAccess(s, { owningDepartmentId: D1, membership: null });
    assert.equal(a.visible, false);
    assert.equal(kind(decideCase(a, 'case:read')), 'NOT_VISIBLE:CASE_NOT_FOUND');
  }
});

test('T-CASE-U02 an eligible member holds exactly its §7.1 role permissions', () => {
  const s = subject({ dept: { [D1]: ['INVESTIGATING_OFFICER', 'POLICE_OFFICER'], [D2]: ['FORENSIC_EXPERT', 'PROSECUTOR', 'COURT_AUTHORITY'] } });
  const cases: Array<[CaseRole, string]> = [['LEAD_INVESTIGATOR', D1], ['INVESTIGATOR', D1], ['CONTRIBUTOR', D1], ['CONTRIBUTOR', D2], ['REVIEWER', D2], ['RESTRICTED_VIEWER', D2]];
  for (const [r, via] of cases) {
    const a = caseAccess(s, { owningDepartmentId: D1, membership: row(r, via) });
    assert.equal(a.eligibility, 'FULL', r);
    assert.deepEqual([...a.permissions].sort(), [...CASE_ROLE_MATRIX[r]].sort(), r);
    assert.equal(a.myCaseRole, r);
    assert.equal(a.restricted, r === 'RESTRICTED_VIEWER');
  }
  const lead = caseAccess(s, { owningDepartmentId: D1, membership: row('LEAD_INVESTIGATOR', D1) });
  assert.equal(kind(decideCase(lead, 'case:update')), 'ALLOW');
  const contributor = caseAccess(s, { owningDepartmentId: D1, membership: row('CONTRIBUTOR', D2) });
  assert.equal(kind(decideCase(contributor, 'case:update')), 'FORBIDDEN:CASE_ROLE_FORBIDDEN');
});

test('T-CASE-U03 a row the actor no longer qualifies for grants nothing (role revoked, wrong pairing)', () => {
  // INVESTIGATOR through D2 for a D1 case: a same-department-only pairing (§6.3).
  const s = subject({ dept: { [D2]: ['INVESTIGATING_OFFICER'] } });
  assert.equal(caseAccess(s, { owningDepartmentId: D1, membership: row('INVESTIGATOR', D2) }).visible, false);
  // The IO role was revoked: the stored row stays, but grants nothing.
  const revoked = subject({ dept: { [D1]: ['POLICE_OFFICER'] } });
  const a = caseAccess(revoked, { owningDepartmentId: D1, membership: row('LEAD_INVESTIGATOR', D1) });
  assert.deepEqual([a.visible, a.eligibility, a.myCaseRole], [false, 'NONE', null]);
});

test('T-CASE-U04 D-3 / U-1: via-department INACTIVE keeps reads; a mutation the role would allow → 409 DEPARTMENT_INACTIVE', () => {
  const s = subject({ readOnly: { [D1]: ['INVESTIGATING_OFFICER'] } });
  const a = caseAccess(s, { owningDepartmentId: D1, membership: row('LEAD_INVESTIGATOR', D1) });
  assert.equal(a.eligibility, 'READ_ONLY');
  assert.equal(kind(decideCase(a, 'case:read')), 'ALLOW');
  assert.equal(kind(decideCase(a, 'case.history:read')), 'ALLOW');
  assert.equal(kind(decideCase(a, 'case:update')), 'CONFLICT:DEPARTMENT_INACTIVE');
  assert.equal(kind(decideCase(a, 'case:reopen')), 'FORBIDDEN:CASE_ROLE_FORBIDDEN', 'never allowed to a LEAD: still 403');
});

test('T-CASE-U05 DA of the ACTIVE owning department: §7.1 metadata column only; no case:update; not via another department', () => {
  const da = subject({ dept: { [D1]: ['DEPARTMENT_ADMIN'] } });
  const a = caseAccess(da, { owningDepartmentId: D1, membership: null });
  assert.equal(a.visible, true);
  assert.equal(a.daView, true);
  assert.equal(a.restricted, false);
  assert.deepEqual([...a.permissions].sort(), [...DA_NON_MEMBER_CASE_PERMISSIONS].sort());
  assert.equal(kind(decideCase(a, 'case:update')), 'FORBIDDEN:CASE_ROLE_FORBIDDEN');
  assert.equal(caseAccess(da, { owningDepartmentId: D2, membership: null }).visible, false, 'another department');
  // C-9 / R-5: once the owning department is INACTIVE the DA's view stops (roles move to read-only).
  assert.equal(caseAccess(subject({ readOnly: { [D1]: ['DEPARTMENT_ADMIN'] } }), { owningDepartmentId: D1, membership: null }).visible, false);
});

test('T-CASE-U06 RESTRICTED_VIEWER is restricted unless another source gives more', () => {
  const ca = subject({ dept: { [D2]: ['COURT_AUTHORITY'] } });
  const a = caseAccess(ca, { owningDepartmentId: D1, membership: row('RESTRICTED_VIEWER', D2) });
  assert.equal(a.restricted, true);
  assert.equal(kind(decideCase(a, 'case.history:read')), 'FORBIDDEN:CASE_ROLE_FORBIDDEN');
  assert.equal(kind(decideCase(a, 'case.member:read')), 'FORBIDDEN:CASE_ROLE_FORBIDDEN');
  const caAndDa = subject({ dept: { [D2]: ['COURT_AUTHORITY'], [D1]: ['DEPARTMENT_ADMIN'] } });
  assert.equal(caseAccess(caAndDa, { owningDepartmentId: D1, membership: row('RESTRICTED_VIEWER', D2) }).restricted, false);
});

// ---- the listing predicate equals caseAccess(...).visible

type Where = Record<string, unknown>;
interface FakeCase { owningDepartmentId: string; members: Array<{ userId: string; removedAt: null | Date; viaDepartmentId: string; caseRole: CaseRole }> }

/** Evaluates exactly the shapes visibleCasesWhere produces (an unknown shape fails the test). */
function matches(w: Where, c: FakeCase): boolean {
  const keys = Object.keys(w);
  for (const k of keys) {
    const v = w[k] as Where;
    switch (k) {
      case 'OR': if (!(v as unknown as Where[]).some((x) => matches(x, c))) return false; break;
      case 'id': if ((v.in as unknown[]).length !== 0) throw new Error('unexpected id filter'); return false;
      case 'owningDepartmentId':
        if (typeof v === 'string') { if (c.owningDepartmentId !== v) return false; } else if (!(v.in as string[]).includes(c.owningDepartmentId)) return false;
        break;
      case 'members': {
        const some = v.some as Where;
        const ok = c.members.some((m) => m.userId === some.userId && m.removedAt === some.removedAt && m.viaDepartmentId === some.viaDepartmentId
          && ((some.caseRole as { in: CaseRole[] }).in).includes(m.caseRole));
        if (Object.keys(v).join() !== 'some' || Object.keys(some).sort().join() !== 'caseRole,removedAt,userId,viaDepartmentId') throw new Error('unexpected members filter');
        if (!ok) return false;
        break;
      }
      default: throw new Error(`unexpected key ${k}`);
    }
  }
  return true;
}

test('T-CASE-U07 visibleCasesWhere = caseAccess(...).visible for every generated subject, owning department and row', () => {
  const roleSets: RoleCode[][] = [[], ['INVESTIGATING_OFFICER'], ['POLICE_OFFICER'], ['FORENSIC_EXPERT'], ['PROSECUTOR'], ['COURT_AUTHORITY'], ['DEPARTMENT_ADMIN'], ['INVESTIGATING_OFFICER', 'DEPARTMENT_ADMIN'], ['SUPER_ADMIN'], ['AUDITOR']];
  let checked = 0;
  let visibleCount = 0;
  for (const r1 of roleSets) for (const ro1 of [false, true]) for (const r2 of roleSets) for (const ro2 of [false, true]) {
    const dept: Record<string, RoleCode[]> = {}; const readOnly: Record<string, RoleCode[]> = {}; const platform: RoleCode[] = [];
    for (const [d, roles, ro] of [[D1, r1, ro1], [D2, r2, ro2]] as const) {
      const dr = roles.filter((r) => r !== 'SUPER_ADMIN' && r !== 'AUDITOR');
      platform.push(...roles.filter((r) => r === 'SUPER_ADMIN' || r === 'AUDITOR'));
      if (dr.length) (ro ? readOnly : dept)[d] = dr;
    }
    const s = subject({ platform, dept, readOnly });
    const where = visibleCasesWhere(s);
    for (const owning of [D1, D2, D3]) {
      const rows: Array<{ caseRole: CaseRole; viaDepartmentId: string } | null> = [null];
      for (const cr of CASE_ROLES) for (const via of [D1, D2, D3]) rows.push(row(cr, via));
      for (const m of rows) {
        const expected = caseAccess(s, { owningDepartmentId: owning, membership: m }).visible;
        const c: FakeCase = { owningDepartmentId: owning, members: m ? [{ userId: 'actor', removedAt: null, ...m }] : [] };
        assert.equal(matches(where, c), expected, JSON.stringify({ dept, readOnly, platform, owning, m }));
        // Someone else's row, or the actor's closed row, never makes the case visible (unless the DA view does).
        const other: FakeCase = { owningDepartmentId: owning, members: m ? [{ userId: 'someone', removedAt: null, ...m }, { userId: 'actor', removedAt: new Date(0), ...m }] : [] };
        assert.equal(matches(where, other), caseAccess(s, { owningDepartmentId: owning, membership: null }).visible);
        checked++;
        if (expected) visibleCount++;
      }
    }
  }
  assert.equal(checked, 20 * 20 * 3 * 16);
  assert.ok(visibleCount > 1000, 'the generator covers visible combinations too');
});

test('T-CASE-U08 Phase 7 audit catalogue: case.read is DENIED-only; allow-lists as approved; long text cut at 500 in the audit copy', () => {
  assert.ok(DENIED_ONLY_ACTIONS.has('case.read'));
  assert.ok(!DENIED_ONLY_ACTIONS.has('case.update'));
  const desc = '😀'.repeat(10_000);
  const m = sanitizeMetadata('case.update', { fields: ['description'], descriptionBefore: null, descriptionAfter: desc, secret: 'x', nested: { a: 1 } });
  assert.deepEqual(Object.keys(m!).sort(), ['descriptionAfter', 'descriptionBefore', 'fields']);
  assert.equal(Array.from(m!.descriptionAfter as string).length, 500, 'cut between code points');
  assert.deepEqual(Object.keys(sanitizeMetadata('case.create', { referenceNumber: 'X-2026-000001', categoryCode: 'OTHER', priority: 'HIGH', title: 'no' })!).sort(), ['categoryCode', 'priority', 'referenceNumber']);
  for (const a of ['case.create', 'case.read', 'case.update', 'case.status_change', 'case.archive', 'case.reopen', 'case.member_add', 'case.member_role_change', 'case.member_remove', 'case.lead_assign', 'category.create', 'category.update'] as const) {
    assert.ok(sanitizeMetadata(a, { permission: 'p' }), a);
  }
});

test('T-CASE-U09 D-M2-2: restrictedCasesWhere = caseAccess(...).restricted on every visible case', () => {
  const evalRestricted = (w: ReturnType<typeof restrictedCasesWhere>, c: FakeCase): boolean => {
    const some = (w.members as { some: { userId: string; removedAt: null; caseRole: string } }).some;
    const hasRow = c.members.some((m) => m.userId === some.userId && m.removedAt === some.removedAt && m.caseRole === some.caseRole);
    const notIn = (w.owningDepartmentId as { notIn?: string[] } | undefined)?.notIn;
    if (Object.keys(w).some((k) => k !== 'members' && k !== 'owningDepartmentId')) throw new Error('unexpected key');
    return hasRow && !(notIn ?? []).includes(c.owningDepartmentId);
  };
  const subjects = [
    subject({ dept: { [D2]: ['COURT_AUTHORITY'] } }),
    subject({ dept: { [D2]: ['COURT_AUTHORITY'], [D1]: ['DEPARTMENT_ADMIN'] } }),
    subject({ readOnly: { [D2]: ['COURT_AUTHORITY'] } }),
    subject({ dept: { [D1]: ['INVESTIGATING_OFFICER', 'COURT_AUTHORITY'] } }),
  ];
  let checked = 0;
  for (const s of subjects) for (const owning of [D1, D2, D3]) for (const cr of CASE_ROLES) for (const via of [D1, D2]) {
    const m = row(cr, via);
    const a = caseAccess(s, { owningDepartmentId: owning, membership: m });
    if (!a.visible) continue;
    const c: FakeCase = { owningDepartmentId: owning, members: [{ userId: 'actor', removedAt: null, ...m }] };
    assert.equal(evalRestricted(restrictedCasesWhere(s), c), a.restricted, JSON.stringify({ owning, m }));
    checked++;
  }
  assert.ok(checked > 10);
});

test('T-CASE-U10 D-M2-1: the guard lets an IO of an INACTIVE department reach the service (409 there); nobody else gains case:create', () => {
  assert.equal(couldHold(subject({ readOnly: { [D1]: ['INVESTIGATING_OFFICER'] } }), 'case:create'), true);
  for (const r of ['POLICE_OFFICER', 'FORENSIC_EXPERT', 'PROSECUTOR', 'COURT_AUTHORITY', 'DEPARTMENT_ADMIN'] as RoleCode[]) {
    assert.equal(couldHold(subject({ readOnly: { [D1]: [r] }, dept: { [D2]: [r] } }), 'case:create'), false, r);
  }
  assert.equal(couldHold(subject({ readOnly: { [D1]: ['INVESTIGATING_OFFICER'] } }), 'case:update'), false, 'no other write permission through an inactive department');
  assert.equal(couldHold(subject({ readOnly: { [D1]: ['DEPARTMENT_ADMIN'] } }), 'department.member:manage'), false, 'Phase 6 administration unchanged');
});
