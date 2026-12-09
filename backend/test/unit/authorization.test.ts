// T-AUTHZ-U (Phase 6 M2): the authorization core, pure code (PHASE_6_FINAL_DESIGN_PROPOSAL §13.2 M2).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  canAddExistingMember, canChangeAccountStatus, canEndMembership, canGrantRole, canManageAccount, canProvision, canRevokeRole,
  type TargetSnapshot,
} from '../../src/security/authorization/admin-rules';
import {
  CASE_ROLE_MATRIX, CASE_ROLES, caseMembershipEligibility, DA_NON_MEMBER_CASE_PERMISSIONS, effectiveCasePermissions,
  eligibleViaDepartmentForAssignment, type CaseRole,
} from '../../src/security/authorization/case-role-matrix';
import {
  cell, couldHold, hasInDepartment, hasPlatform, PERMISSION_MATRIX, type Cell,
} from '../../src/security/authorization/permission-matrix';
import { ALL_PERMISSIONS, CASE_PERMISSIONS, DOCUMENT_PERMISSIONS, PERMISSIONS, type Permission } from '../../src/security/authorization/permissions';
import { OPERATIONAL_ROLES, ROLE_CODES, ROLES, type RoleCode } from '../../src/security/authorization/roles';
import type { AuthorizationSubject } from '../../src/security/authorization/subject';
import { SUPER_ADMIN_LOCK_KEY } from '../../src/security/authorization/super-admin-lock';

const D1 = 'd1'; const D2 = 'd2'; const D3 = 'd3';

function subject(spec: { id?: string; platform?: RoleCode[]; dept?: Record<string, RoleCode[]>; readOnly?: Record<string, RoleCode[]> }): AuthorizationSubject {
  const map = (o: Record<string, RoleCode[]> = {}) => new Map(Object.entries(o).map(([k, v]) => [k, new Set(v)]));
  return { userId: spec.id ?? 'actor', platformRoles: new Set(spec.platform ?? []), departmentRoles: map(spec.dept), readOnlyDepartmentRoles: map(spec.readOnly) };
}

function target(spec: Partial<TargetSnapshot> & { grants?: Array<[RoleCode, string | null]> } = {}): TargetSnapshot {
  return {
    userId: spec.userId ?? 'target', status: spec.status ?? 'ACTIVE',
    activeGrants: (spec.grants ?? []).map(([roleCode, departmentId]) => ({ roleCode, departmentId })),
    activeMembershipDepartmentIds: spec.activeMembershipDepartmentIds ?? [D1],
  };
}

const SA = subject({ platform: ['SUPER_ADMIN'] });
const AUD = subject({ platform: ['AUDITOR'] });
const DA1 = subject({ dept: { [D1]: ['DEPARTMENT_ADMIN'] } });
const DA12 = subject({ dept: { [D1]: ['DEPARTMENT_ADMIN'], [D2]: ['DEPARTMENT_ADMIN'] } });
const NOROLE = subject({});

// ---- The expected §6.1 matrix, written out independently of the implementation.
const EXPECTED_ADMIN: Record<string, Partial<Record<RoleCode, Cell>>> = {
  'department:read': { SUPER_ADMIN: 'ALL', DEPARTMENT_ADMIN: 'DEPT', INVESTIGATING_OFFICER: 'OWN', POLICE_OFFICER: 'OWN', FORENSIC_EXPERT: 'OWN', PROSECUTOR: 'OWN', COURT_AUTHORITY: 'OWN' },
  'department:create': { SUPER_ADMIN: 'YES' },
  'department:update': { SUPER_ADMIN: 'YES' },
  'department:deactivate': { SUPER_ADMIN: 'YES' },
  'department.member:read': { SUPER_ADMIN: 'ALL', DEPARTMENT_ADMIN: 'DEPT' },
  'department.member:manage': { SUPER_ADMIN: 'ALL', DEPARTMENT_ADMIN: 'DEPT' },
  'department.member:add-existing': { SUPER_ADMIN: 'YES' },
  'user:read': { SUPER_ADMIN: 'ALL', DEPARTMENT_ADMIN: 'DEPT' },
  'user:provision': { SUPER_ADMIN: 'ALL', DEPARTMENT_ADMIN: 'DEPT' },
  'user:provision-platform': { SUPER_ADMIN: 'YES' },
  'user:update': { SUPER_ADMIN: 'ALL', DEPARTMENT_ADMIN: 'DEPT' },
  'user:deactivate': { SUPER_ADMIN: 'YES' },
  'user:activate': { SUPER_ADMIN: 'YES' },
  'user:set-primary-department': { SUPER_ADMIN: 'YES' },
  'role:assign-platform': { SUPER_ADMIN: 'YES' },
  'role:assign-department-admin': { SUPER_ADMIN: 'YES' },
  'role:assign-department': { SUPER_ADMIN: 'ALL', DEPARTMENT_ADMIN: 'DEPT' },
  'audit:read': { AUDITOR: 'YES' },
  'case:create': { INVESTIGATING_OFFICER: 'DEPT' },
  'category:manage': { SUPER_ADMIN: 'YES' }, // Phase 7 (D-16, Q-13)
};

test('T-AUTHZ-U01 every §6.1 administrative cell, for every role', () => {
  for (const [p, row] of Object.entries(EXPECTED_ADMIN)) {
    for (const r of ROLE_CODES) assert.equal(cell(r, p as Permission), row[r], `${r} × ${p}`);
  }
});

test('T-AUTHZ-U02 catalogue: every permission has one scope; SELF permissions are in no matrix row', () => {
  for (const p of ALL_PERMISSIONS) {
    assert.ok(['SELF', 'PLATFORM', 'DEPARTMENT', 'CASE'].includes(PERMISSIONS[p]), p);
    if (PERMISSIONS[p] === 'SELF') for (const r of ROLE_CODES) assert.equal(cell(r, p), undefined, `${r} × ${p}`);
  }
  for (const r of ROLE_CODES) for (const [p, c] of Object.entries(PERMISSION_MATRIX[r])) {
    const scope = PERMISSIONS[p as Permission];
    const ok: string[] = { PLATFORM: ['YES'], DEPARTMENT: ['ALL', 'DEPT', 'OWN'], CASE: ['CASE'], SELF: [] as string[] }[scope];
    assert.ok(ok.includes(c!), `${r} × ${p}: cell ${c} does not fit scope ${scope}`);
  }
});

test('T-AUTHZ-U03 Q-15: audit:read is held by AUDITOR and by no other role', () => {
  for (const r of ROLE_CODES) assert.equal(cell(r, 'audit:read') !== undefined, r === 'AUDITOR', r);
  assert.equal(hasPlatform(AUD, 'audit:read'), true);
  assert.equal(hasPlatform(SA, 'audit:read'), false);
  assert.equal(couldHold(DA1, 'audit:read'), false);
});

test('T-AUTHZ-U04 D-2b: AUDITOR holds nothing but audit:read and self-service', () => {
  for (const p of ALL_PERMISSIONS) {
    const expected = p === 'audit:read' || PERMISSIONS[p] === 'SELF';
    assert.equal(couldHold(AUD, p), expected, p);
  }
});

test('T-AUTHZ-U05 SCOPE §3: SUPER_ADMIN and AUDITOR hold no case or document permission; DA only the §7.1 metadata column', () => {
  for (const p of [...CASE_PERMISSIONS, ...DOCUMENT_PERMISSIONS, 'case:create' as Permission]) {
    if (PERMISSIONS[p] === 'SELF') continue;
    assert.equal(cell('SUPER_ADMIN', p), undefined, `SA × ${p}`);
    assert.equal(cell('AUDITOR', p), undefined, `AUD × ${p}`);
    assert.equal(couldHold(SA, p), false, `SA could hold ${p}`);
  }
  for (const p of CASE_PERMISSIONS) assert.equal(cell('DEPARTMENT_ADMIN', p) === 'CASE', DA_NON_MEMBER_CASE_PERMISSIONS.has(p), `DA × ${p}`);
  for (const p of ['document:preview', 'document:download', 'document:upload', 'document:version-create'] as Permission[]) {
    assert.equal(cell('DEPARTMENT_ADMIN', p), undefined, `DA must not hold ${p} through its role`);
  }
});

test('T-AUTHZ-U06 department roles never hold ALL; only SUPER_ADMIN has ALL cells', () => {
  for (const r of ROLE_CODES) for (const c of Object.values(PERMISSION_MATRIX[r])) {
    if (c === 'ALL') assert.equal(r, 'SUPER_ADMIN', `${r} has an ALL cell`);
    if (c === 'YES') assert.equal(ROLES[r], 'PLATFORM', `${r} has a platform cell`);
  }
});

test('T-AUTHZ-U07 D-8, D-5, D-8a, D-20, D-10: SA-only platform permissions', () => {
  for (const p of ['user:deactivate', 'user:activate', 'department.member:add-existing', 'user:set-primary-department', 'user:provision-platform', 'role:assign-department-admin', 'role:assign-platform', 'category:manage'] as Permission[]) {
    for (const r of ROLE_CODES) assert.equal(cell(r, p) !== undefined, r === 'SUPER_ADMIN', `${r} × ${p}`);
  }
});

test('T-AUTHZ-U08 P-13 hasInDepartment: only the named department; never through another one or an inactive one', () => {
  const s = subject({ dept: { [D1]: ['DEPARTMENT_ADMIN'] }, readOnly: { [D3]: ['DEPARTMENT_ADMIN'] } });
  assert.equal(hasInDepartment(s, 'user:update', D1), true);
  assert.equal(hasInDepartment(s, 'user:update', D2), false, 'no role in D2');
  assert.equal(hasInDepartment(s, 'user:update', D3), false, 'D3 is inactive: DA powers stop (§6.5)');
  assert.equal(hasInDepartment(SA, 'user:update', 'any'), true, 'SA ALL cell');
  assert.equal(hasInDepartment(SA, 'user:deactivate', D1), false, 'a PLATFORM permission is never answered per department');
  const io = subject({ dept: { [D1]: ['INVESTIGATING_OFFICER'], [D2]: ['POLICE_OFFICER'] } });
  assert.equal(hasInDepartment(io, 'case:create', D1), true);
  assert.equal(hasInDepartment(io, 'case:create', D2), false, 'IO role in D1 does not authorize case creation in D2');
  assert.equal(hasInDepartment(io, 'department:read', D2), true, 'OWN: own active department');
  assert.equal(hasInDepartment(io, 'user:read', D1), false);
});

test('T-AUTHZ-U09 coarse check: NOROLE holds only self-service; it never grants a resource action', () => {
  for (const p of ALL_PERMISSIONS) assert.equal(couldHold(NOROLE, p), PERMISSIONS[p] === 'SELF', p);
  assert.deepEqual(capabilitiesFor(NOROLE), ALL_PERMISSIONS.filter((p) => PERMISSIONS[p] === 'SELF').sort());
  assert.ok(!capabilitiesFor(SA).includes('audit:read'));
  assert.ok(capabilitiesFor(AUD).includes('audit:read'));
});

test('T-AUTHZ-U10 §7.1 case-role matrix: every cell', () => {
  const Y = (roles: CaseRole[]) => roles;
  const expected: Record<string, CaseRole[]> = {
    'case:read': Y(['LEAD_INVESTIGATOR', 'INVESTIGATOR', 'CONTRIBUTOR', 'REVIEWER', 'RESTRICTED_VIEWER']),
    'case:update': Y(['LEAD_INVESTIGATOR', 'INVESTIGATOR']),
    'case:change-status': Y(['LEAD_INVESTIGATOR']),
    'case:archive': Y(['LEAD_INVESTIGATOR']),
    'case:reopen': Y([]),
    'case.member:read': Y(['LEAD_INVESTIGATOR', 'INVESTIGATOR', 'CONTRIBUTOR', 'REVIEWER']),
    'case.member:manage': Y(['LEAD_INVESTIGATOR']),
    'case.lead:assign': Y([]),
    'case.history:read': Y(['LEAD_INVESTIGATOR', 'INVESTIGATOR', 'CONTRIBUTOR', 'REVIEWER']),
    'document:list': Y(['LEAD_INVESTIGATOR', 'INVESTIGATOR', 'CONTRIBUTOR', 'REVIEWER', 'RESTRICTED_VIEWER']),
    'document:read-metadata': Y(['LEAD_INVESTIGATOR', 'INVESTIGATOR', 'CONTRIBUTOR', 'REVIEWER', 'RESTRICTED_VIEWER']),
    'document:upload': Y(['LEAD_INVESTIGATOR', 'INVESTIGATOR', 'CONTRIBUTOR']),
    'document:version-create': Y(['LEAD_INVESTIGATOR', 'INVESTIGATOR', 'CONTRIBUTOR']),
    'document:update-metadata': Y(['LEAD_INVESTIGATOR', 'INVESTIGATOR']),
    'document:archive': Y(['LEAD_INVESTIGATOR']),
    'document:restore': Y(['LEAD_INVESTIGATOR']),
    'document:preview': Y(['LEAD_INVESTIGATOR', 'INVESTIGATOR', 'CONTRIBUTOR', 'REVIEWER', 'RESTRICTED_VIEWER']),
    'document:download': Y(['LEAD_INVESTIGATOR', 'INVESTIGATOR', 'CONTRIBUTOR', 'REVIEWER', 'RESTRICTED_VIEWER']),
    'document.grant:create': Y(['LEAD_INVESTIGATOR']),
    'document.grant:revoke': Y(['LEAD_INVESTIGATOR', 'INVESTIGATOR']),
    'document.grant:read': Y(['LEAD_INVESTIGATOR', 'INVESTIGATOR']),
    'document.access-history:read': Y(['LEAD_INVESTIGATOR']),
  };
  assert.deepEqual(Object.keys(expected).sort(), [...CASE_PERMISSIONS].sort(), 'the table covers every case permission');
  for (const [p, roles] of Object.entries(expected)) for (const cr of CASE_ROLES) {
    assert.equal(CASE_ROLE_MATRIX[cr].has(p as Permission), roles.includes(cr), `${cr} × ${p}`);
  }
  assert.deepEqual([...DA_NON_MEMBER_CASE_PERMISSIONS].sort(),
    ['case.history:read', 'case.lead:assign', 'case.member:manage', 'case.member:read', 'case:archive', 'case:read', 'case:reopen', 'document:list', 'document:read-metadata']);
});

test('T-AUTHZ-U11 Q-02 eligibility pairings: owning department only, except FE→CONTRIBUTOR, PR→REVIEWER, CA→RESTRICTED_VIEWER', () => {
  const cases: Array<[RoleCode, CaseRole, boolean, boolean]> = [
    // role, case role, eligible in owning dept, eligible cross-department
    ['INVESTIGATING_OFFICER', 'LEAD_INVESTIGATOR', true, false],
    ['INVESTIGATING_OFFICER', 'INVESTIGATOR', true, false],
    ['POLICE_OFFICER', 'INVESTIGATOR', true, false],
    ['POLICE_OFFICER', 'CONTRIBUTOR', true, false],
    ['FORENSIC_EXPERT', 'CONTRIBUTOR', true, true],
    ['PROSECUTOR', 'REVIEWER', true, true],
    ['COURT_AUTHORITY', 'RESTRICTED_VIEWER', true, true],
    ['POLICE_OFFICER', 'LEAD_INVESTIGATOR', false, false],
    ['FORENSIC_EXPERT', 'INVESTIGATOR', false, false],
    ['PROSECUTOR', 'CONTRIBUTOR', false, false],
    ['COURT_AUTHORITY', 'REVIEWER', false, false],
    ['DEPARTMENT_ADMIN', 'INVESTIGATOR', false, false],
  ];
  for (const [role, cr, own, cross] of cases) {
    const s = subject({ dept: { [D2]: [role] } });
    assert.equal(caseMembershipEligibility(s, { caseRole: cr, viaDepartmentId: D2 }, D2) === 'FULL', own, `${role}→${cr} own`);
    assert.equal(caseMembershipEligibility(s, { caseRole: cr, viaDepartmentId: D2 }, D1) === 'FULL', cross, `${role}→${cr} cross`);
    assert.equal(eligibleViaDepartmentForAssignment(s, cr, D1) === D2, cross, `${role}→${cr} assignment cross`);
  }
  const none = subject({ platform: ['SUPER_ADMIN'] });
  for (const cr of CASE_ROLES) assert.equal(eligibleViaDepartmentForAssignment(none, cr, D1), null, `SA is never eligible for ${cr}`);
});

test('T-AUTHZ-U12 D-3: a role in an INACTIVE department gives read-only access, never write, assignment, upload or version', () => {
  const s = subject({ readOnly: { [D1]: ['INVESTIGATING_OFFICER'] } });
  const e = caseMembershipEligibility(s, { caseRole: 'LEAD_INVESTIGATOR', viaDepartmentId: D1 }, D1);
  assert.equal(e, 'READ_ONLY');
  const perms = effectiveCasePermissions(e, 'LEAD_INVESTIGATOR');
  for (const p of ['case:read', 'document:preview', 'document:download', 'document:list']) assert.ok(perms.has(p as Permission), p);
  for (const p of ['document:upload', 'document:version-create', 'case:update', 'case.member:manage', 'document.grant:create', 'case:archive']) assert.ok(!perms.has(p as Permission), p);
  assert.equal(eligibleViaDepartmentForAssignment(s, 'LEAD_INVESTIGATOR', D1), null, 'no new assignment through an inactive department');
  assert.equal(couldHold(s, 'document:upload'), false);
  assert.equal(couldHold(s, 'document:download'), true);
});

test('T-AUTHZ-U13 eligibility is re-checked through via_department_id: revoked role or ended membership → NONE', () => {
  const s = subject({ dept: { [D2]: ['FORENSIC_EXPERT'] } });
  assert.equal(caseMembershipEligibility(s, { caseRole: 'CONTRIBUTOR', viaDepartmentId: D3 }, D1), 'NONE', 'role is in D2, membership was via D3');
  assert.equal(effectiveCasePermissions('NONE', 'LEAD_INVESTIGATOR').size, 0);
});

test('T-AUTHZ-U14 escalation table (§6.2): actor × target × requested role', () => {
  const plain = target({ grants: [['POLICE_OFFICER', D1]] });
  const da2 = target({ grants: [['DEPARTMENT_ADMIN', D2]], activeMembershipDepartmentIds: [D1, D2] });
  const k = (d: { kind: string; reason?: string }) => d.kind === 'ALLOW' ? 'ALLOW' : d.reason;
  // rule 2
  assert.equal(k(canGrantRole(DA1, plain, 'INVESTIGATING_OFFICER', D1, true)), 'ALLOW');
  assert.equal(k(canGrantRole(DA1, plain, 'INVESTIGATING_OFFICER', D2, true)), 'ROLE_NOT_GRANTABLE', 'not their department');
  assert.equal(k(canGrantRole(DA1, plain, 'DEPARTMENT_ADMIN', D1, true)), 'ROLE_NOT_GRANTABLE', 'DA cannot create a DA (rule 4)');
  assert.equal(k(canGrantRole(DA1, plain, 'SUPER_ADMIN', null, true)), 'ROLE_NOT_GRANTABLE');
  assert.equal(k(canGrantRole(DA1, plain, 'AUDITOR', null, true)), 'ROLE_NOT_GRANTABLE');
  assert.equal(k(canGrantRole(DA1, target({ activeMembershipDepartmentIds: [D2] }), 'POLICE_OFFICER', D1, true)), 'NOT_A_MEMBER');
  // rule 3
  assert.equal(k(canGrantRole(DA1, da2, 'POLICE_OFFICER', D1, true)), 'TARGET_IS_ADMINISTRATOR');
  assert.equal(k(canGrantRole(SA, da2, 'POLICE_OFFICER', D1, true)), 'ALLOW');
  // rule 1
  assert.equal(k(canGrantRole(SA, target({ userId: 'actor' }), 'AUDITOR', null, true)), 'SELF_MODIFICATION_FORBIDDEN');
  assert.equal(k(canRevokeRole(SA, target({ userId: 'actor', grants: [['SUPER_ADMIN', null]] }), 'SUPER_ADMIN', null)), 'SELF_MODIFICATION_FORBIDDEN');
  // rule 4: SA grants the admin roles
  assert.equal(k(canGrantRole(SA, plain, 'DEPARTMENT_ADMIN', D1, true)), 'ALLOW');
  assert.equal(k(canGrantRole(SA, plain, 'SUPER_ADMIN', null, true)), 'ALLOW');
  assert.equal(k(canGrantRole(SA, plain, 'SUPER_ADMIN', D1, true)), 'ROLE_NOT_GRANTABLE', 'platform role with a department');
  assert.equal(k(canGrantRole(SA, plain, 'POLICE_OFFICER', null, true)), 'ROLE_NOT_GRANTABLE', 'department role without a department');
  // rule 8 and 15
  assert.equal(k(canGrantRole(SA, target({ status: 'PENDING_PROVISIONING' }), 'POLICE_OFFICER', D1, true)), 'NOT_ACTIVE', 'R-11a, even for an SA');
  assert.equal(k(canGrantRole(SA, target({ status: 'PENDING_PROVISIONING' }), 'SUPER_ADMIN', null, true)), 'NOT_ACTIVE');
  assert.equal(k(canGrantRole(SA, target({ status: 'DEACTIVATED' }), 'POLICE_OFFICER', D1, true)), 'USER_NOT_ACTIVE');
  assert.equal(k(canGrantRole(SA, plain, 'POLICE_OFFICER', D1, false)), 'DEPARTMENT_INACTIVE');
  // others
  assert.equal(k(canGrantRole(AUD, plain, 'POLICE_OFFICER', D1, true)), 'ROLE_NOT_GRANTABLE');
  assert.equal(k(canGrantRole(NOROLE, plain, 'POLICE_OFFICER', D1, true)), 'ROLE_NOT_GRANTABLE');
  for (const r of OPERATIONAL_ROLES) assert.equal(k(canGrantRole(DA1, plain, r, D1, true)), 'ALLOW', r);
});

test('T-AUTHZ-U15 revoke, end membership, add existing (R-13, D-5, D-5a, rule 3)', () => {
  const k = (d: { kind: string; reason?: string }) => d.kind === 'ALLOW' ? 'ALLOW' : d.reason;
  const pending = target({ status: 'PENDING_PROVISIONING', grants: [['POLICE_OFFICER', D1]] });
  assert.equal(k(canRevokeRole(DA1, target({ grants: [['POLICE_OFFICER', D1]] }), 'POLICE_OFFICER', D1)), 'ALLOW');
  assert.equal(k(canRevokeRole(SA, pending, 'POLICE_OFFICER', D1)), 'NOT_ACTIVE');
  assert.equal(k(canEndMembership(SA, pending, D1)), 'NOT_ACTIVE');
  assert.equal(k(canEndMembership(DA1, target(), D1)), 'ALLOW');
  assert.equal(k(canEndMembership(DA1, target(), D2)), 'PERMISSION_DENIED');
  assert.equal(k(canEndMembership(DA1, target({ grants: [['AUDITOR', null]] }), D1)), 'TARGET_IS_ADMINISTRATOR');
  assert.equal(k(canEndMembership(DA1, target({ userId: 'actor' }), D1)), 'SELF_MODIFICATION_FORBIDDEN');
  assert.equal(k(canAddExistingMember(DA1, target(), true)), 'PERMISSION_DENIED', 'D-5: SA only');
  assert.equal(k(canAddExistingMember(DA12, target(), true)), 'PERMISSION_DENIED');
  assert.equal(k(canAddExistingMember(SA, target(), true)), 'ALLOW');
  assert.equal(k(canAddExistingMember(SA, target({ status: 'PENDING_PROVISIONING' }), true)), 'NOT_ACTIVE', 'R-11a');
  assert.equal(k(canAddExistingMember(SA, target({ status: 'DEACTIVATED' }), true)), 'USER_NOT_ACTIVE');
  assert.equal(k(canAddExistingMember(SA, target(), false)), 'DEPARTMENT_INACTIVE');
});

test('T-AUTHZ-U16 P-14 account-wide actions and SA-only status changes (D-8, D-8a)', () => {
  const k = (d: { kind: string; reason?: string }) => d.kind === 'ALLOW' ? 'ALLOW' : d.reason;
  const multi = target({ activeMembershipDepartmentIds: [D1, D2] });
  assert.equal(k(canManageAccount(DA1, target())), 'ALLOW');
  assert.equal(k(canManageAccount(DA1, multi)), 'CROSS_DEPARTMENT_USER');
  assert.equal(k(canManageAccount(DA12, multi)), 'ALLOW');
  assert.equal(k(canManageAccount(DA1, target({ activeMembershipDepartmentIds: [] }))), 'CROSS_DEPARTMENT_USER', 'platform-only user');
  assert.equal(k(canManageAccount(SA, target({ activeMembershipDepartmentIds: [] }))), 'ALLOW');
  assert.equal(k(canManageAccount(DA12, target({ grants: [['DEPARTMENT_ADMIN', D3]] }))), 'TARGET_IS_ADMINISTRATOR');
  const inactiveDa = subject({ readOnly: { [D1]: ['DEPARTMENT_ADMIN'] } });
  assert.equal(k(canManageAccount(inactiveDa, target())), 'CROSS_DEPARTMENT_USER', '§6.5: no DA power in an inactive department');
  for (const to of ['ACTIVE', 'DEACTIVATED'] as const) {
    assert.equal(k(canChangeAccountStatus(DA1, target(), to)), 'PERMISSION_DENIED', `DA ${to}`);
    assert.equal(k(canChangeAccountStatus(SA, target(), to)), 'ALLOW');
    assert.equal(k(canChangeAccountStatus(SA, target({ userId: 'actor' }), to)), 'SELF_MODIFICATION_FORBIDDEN');
    assert.equal(k(canChangeAccountStatus(SA, target({ status: 'PENDING_PROVISIONING' }), to)), to === 'DEACTIVATED' ? 'NOT_ACTIVE' : 'NOT_DEACTIVATED', 'D-21 deferred; Phase 5 codes (BL-P5-11)');
  }
});

test('T-AUTHZ-U17 provisioning (D-5, D-10, rule 2)', () => {
  const k = (d: { kind: string; reason?: string }) => d.kind === 'ALLOW' ? 'ALLOW' : d.reason;
  assert.equal(k(canProvision(DA1, D1, ['POLICE_OFFICER'], true)), 'ALLOW');
  assert.equal(k(canProvision(DA1, D2, ['POLICE_OFFICER'], true)), 'PERMISSION_DENIED');
  assert.equal(k(canProvision(DA1, D1, ['DEPARTMENT_ADMIN'], true)), 'ROLE_NOT_GRANTABLE');
  assert.equal(k(canProvision(DA1, D1, ['AUDITOR'], true)), 'ROLE_NOT_GRANTABLE');
  assert.equal(k(canProvision(DA1, null, [], true)), 'PERMISSION_DENIED', 'D-10: platform-only is SA only');
  assert.equal(k(canProvision(SA, null, ['AUDITOR'], true)), 'ALLOW');
  assert.equal(k(canProvision(SA, null, ['POLICE_OFFICER'], true)), 'ROLE_REQUIRES_DEPARTMENT');
  assert.equal(k(canProvision(SA, D1, ['DEPARTMENT_ADMIN', 'POLICE_OFFICER'], true)), 'ALLOW');
  assert.equal(k(canProvision(SA, D1, ['POLICE_OFFICER'], false)), 'DEPARTMENT_INACTIVE');
  assert.equal(k(canProvision(AUD, D1, [], true)), 'PERMISSION_DENIED');
});

test('T-AUTHZ-U18 SUPER_ADMIN_LOCK_KEY is a signed 64-bit value defined once; no other advisory lock in the backend', () => {
  assert.ok(SUPER_ADMIN_LOCK_KEY > 0n && SUPER_ADMIN_LOCK_KEY < 2n ** 63n);
  const root = join(__dirname, '..', '..', '..', 'src');
  const files: string[] = [];
  const walk = (d: string) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else if (p.endsWith('.ts')) files.push(p); } };
  walk(root);
  const defs = files.filter((f) => /SUPER_ADMIN_LOCK_KEY\s*=/.test(readFileSync(f, 'utf8')));
  assert.equal(defs.length, 1, `defined in: ${defs.join(', ')}`);
  const locks = files.filter((f) => /pg_advisory/.test(readFileSync(f, 'utf8')));
  assert.deepEqual(locks.map((f) => f.replace(/\\/g, '/').split('/src/')[1]), ['security/authorization/super-admin-lock.ts']);
});

// ---- M3: Actor construction, role catalogue check, /me capabilities
import { buildRoles, type GrantRow, type MembershipRow } from '../../src/security/auth/actor-builder';
import { compareRoleCatalogue } from '../../src/security/authorization/role-catalogue.check';
import { capabilitiesFor } from '../../src/security/authorization/capabilities';

test('T-AUTHZ-U19 Actor: ended memberships and revoked grants give nothing; INACTIVE department roles go to readOnlyDepartmentRoles only (D-3)', () => {
  const m = (id: string, status: 'ACTIVE' | 'ENDED', dStatus: 'ACTIVE' | 'INACTIVE'): MembershipRow =>
    ({ id: `m-${id}`, departmentId: id, status, department: { code: id.toUpperCase(), name: id, status: dStatus } });
  const g = (roleCode: string, departmentId: string | null, revoked = false, roleScope: 'PLATFORM' | 'DEPARTMENT' = departmentId ? 'DEPARTMENT' : 'PLATFORM'): GrantRow =>
    ({ roleCode, roleScope, departmentId, revokedAt: revoked ? new Date() : null });
  const r = buildRoles(
    [m(D1, 'ACTIVE', 'ACTIVE'), m(D2, 'ACTIVE', 'INACTIVE'), m(D3, 'ENDED', 'ACTIVE')],
    [g('AUDITOR', null), g('SUPER_ADMIN', null, true), g('DEPARTMENT_ADMIN', D1), g('POLICE_OFFICER', D1, true),
      g('INVESTIGATING_OFFICER', D2), g('PROSECUTOR', D3), g('GHOST_ROLE', D1), g('AUDITOR', D1, false, 'DEPARTMENT')],
  );
  assert.deepEqual([...r.platformRoles], ['AUDITOR']);
  assert.deepEqual([...r.departmentRoles].map(([d, s]) => [d, [...s]]), [[D1, ['DEPARTMENT_ADMIN']]]);
  assert.deepEqual([...r.readOnlyDepartmentRoles].map(([d, s]) => [d, [...s]]), [[D2, ['INVESTIGATING_OFFICER']]]);
  assert.deepEqual([...r.memberships.keys()].sort(), [D1, D2], 'the ENDED membership is not listed');
  assert.deepEqual(r.ignoredRoleCodes.sort(), ['AUDITOR', 'GHOST_ROLE'], 'unknown code and scope mismatch are ignored, never widened');
  const subj = { userId: 'x', ...r };
  assert.equal(hasInDepartment(subj, 'user:update', D2), false, 'no DA power through an inactive department');
});

test('T-AUTHZ-U20 startup role check: the roles table must equal the build, code and scope', () => {
  const rows = ROLE_CODES.map((code) => ({ code, scope: ROLES[code] as string }));
  assert.deepEqual(compareRoleCatalogue(rows), []);
  assert.deepEqual(compareRoleCatalogue(rows.filter((r) => r.code !== 'AUDITOR')), ['missing AUDITOR']);
  assert.deepEqual(compareRoleCatalogue([...rows, { code: 'ROOT', scope: 'PLATFORM' }]), ['unknown ROOT']);
  assert.match(compareRoleCatalogue(rows.map((r) => r.code === 'DEPARTMENT_ADMIN' ? { ...r, scope: 'PLATFORM' } : r))[0], /DEPARTMENT_ADMIN scope PLATFORM/);
});

test('T-AUTHZ-U21 /me capabilities: per-department suffixes, ALL as @*, no case permissions, AUD only audit:read', () => {
  const caps = capabilitiesFor(subject({ dept: { [D1]: ['DEPARTMENT_ADMIN', 'INVESTIGATING_OFFICER'] } }));
  assert.ok(caps.includes(`user:provision@${D1}`));
  assert.ok(caps.includes(`case:create@${D1}`));
  assert.ok(!caps.some((c) => c.startsWith('case:read') || c.startsWith('document:download')));
  assert.ok(capabilitiesFor(SA).includes('user:update@*'));
  assert.ok(!capabilitiesFor(SA).includes('audit:read'));
  assert.deepEqual(capabilitiesFor(AUD).filter((c) => PERMISSIONS[c.split('@')[0] as Permission] !== 'SELF'), ['audit:read']);
});
