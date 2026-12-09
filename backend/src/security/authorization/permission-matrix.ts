// PERMISSION_MATRIX: the single source of role → permission (AUTHORIZATION_DESIGN
// §6.1 APPROVED D-1, Q-15, D-2b, D-5, D-5a, D-8, D-8a, D-10, D-16, D-18, D-20, P-14;
// §7.1 for case creation). A unit test asserts every cell.
//
// Cells:
//   YES   PLATFORM permission, held platform-wide
//   ALL   DEPARTMENT permission, in every department (SUPER_ADMIN only)
//   DEPT  DEPARTMENT permission, only in departments where the actor holds THIS
//         role on an ACTIVE membership of an ACTIVE department
//   OWN   as DEPT, with a reduced view (department:read: name and code only)
//   CASE  CASE permission, possible only through case membership / case policy
//   (absent) denied
//
// SELF permissions are not in the matrix: every ACTIVE user holds them.
// Per-department evaluation is P-13: hasInDepartment(subject, p, d) never asks
// "does the actor hold p somewhere?".
import { CASE_ROLE_MATRIX, DA_NON_MEMBER_CASE_PERMISSIONS } from './case-role-matrix';
import { CASE_READ_PERMISSIONS, PERMISSIONS, scopeOf, type Permission } from './permissions';
import type { RoleCode } from './roles';
import type { AuthorizationSubject } from './subject';

export type Cell = 'YES' | 'ALL' | 'DEPT' | 'OWN' | 'CASE';
type Row = Partial<Record<Permission, Cell>>;

const SUPER_ADMIN: Row = {
  'department:read': 'ALL', 'department:create': 'YES', 'department:update': 'YES', 'department:deactivate': 'YES',
  'department.member:read': 'ALL', 'department.member:manage': 'ALL', 'department.member:add-existing': 'YES',
  'user:read': 'ALL', 'user:provision': 'ALL', 'user:provision-platform': 'YES', 'user:update': 'ALL',
  'user:deactivate': 'YES', 'user:activate': 'YES', 'user:set-primary-department': 'YES',
  'role:assign-platform': 'YES', 'role:assign-department-admin': 'YES', 'role:assign-department': 'ALL',
  'category:manage': 'YES', // Phase 7: D-16, Q-13 (approved). Reference data only, no case access.
  // No audit:read (Q-15). No case or document permission (SCOPE §3).
};

const AUDITOR: Row = { 'audit:read': 'YES' }; // D-2b: nothing else

const DEPARTMENT_ADMIN: Row = {
  'department:read': 'DEPT', 'department.member:read': 'DEPT', 'department.member:manage': 'DEPT',
  'user:read': 'DEPT', 'user:provision': 'DEPT', 'user:update': 'DEPT', 'role:assign-department': 'DEPT',
  // §7.1 "DA (non-member)": metadata-level case administration of the owning department.
  ...Object.fromEntries([...DA_NON_MEMBER_CASE_PERMISSIONS].map((p) => [p, 'CASE' as const])),
};

/** Case permissions any case role can confer: an operational role may reach them through membership. */
const memberCasePermissions = new Set<Permission>(Object.values(CASE_ROLE_MATRIX).flatMap((s) => [...s]));
const operational = (extra: Row = {}): Row => ({
  'department:read': 'OWN',
  ...Object.fromEntries([...memberCasePermissions].map((p) => [p, 'CASE' as const])),
  ...extra,
});

export const PERMISSION_MATRIX: Readonly<Record<RoleCode, Readonly<Row>>> = Object.freeze({
  SUPER_ADMIN: Object.freeze(SUPER_ADMIN),
  AUDITOR: Object.freeze(AUDITOR),
  DEPARTMENT_ADMIN: Object.freeze(DEPARTMENT_ADMIN),
  INVESTIGATING_OFFICER: Object.freeze(operational({ 'case:create': 'DEPT' })),
  POLICE_OFFICER: Object.freeze(operational()),
  FORENSIC_EXPERT: Object.freeze(operational()),
  PROSECUTOR: Object.freeze(operational()),
  COURT_AUTHORITY: Object.freeze(operational()),
});

export function cell(role: RoleCode, p: Permission): Cell | undefined {
  return PERMISSION_MATRIX[role][p];
}

/** PLATFORM permission held through a platform role. */
export function hasPlatform(subject: AuthorizationSubject, p: Permission): boolean {
  if (scopeOf(p) !== 'PLATFORM') return false;
  for (const r of subject.platformRoles) if (cell(r, p) === 'YES') return true;
  return false;
}

/**
 * P-13: a DEPARTMENT permission in ONE named department. True only through an
 * explicit ALL cell of a platform role, or a role held in `departmentRoles.get(d)`
 * (ACTIVE membership, ACTIVE department). Inactive departments never count (§6.5).
 */
export function hasInDepartment(subject: AuthorizationSubject, p: Permission, departmentId: string): boolean {
  if (scopeOf(p) !== 'DEPARTMENT') return false;
  for (const r of subject.platformRoles) if (cell(r, p) === 'ALL') return true;
  const roles = subject.departmentRoles.get(departmentId);
  if (!roles) return false;
  for (const r of roles) {
    const c = cell(r, p);
    if (c === 'DEPT' || c === 'OWN') return true;
  }
  return false;
}

/** Holds a DEPARTMENT permission in every department (ALL cell). */
export function hasEverywhere(subject: AuthorizationSubject, p: Permission): boolean {
  if (scopeOf(p) !== 'DEPARTMENT') return false;
  for (const r of subject.platformRoles) if (cell(r, p) === 'ALL') return true;
  return false;
}

/** The ACTIVE departments in which the subject holds p (excluding ALL; callers check hasEverywhere first). */
export function departmentsWith(subject: AuthorizationSubject, p: Permission): string[] {
  if (scopeOf(p) !== 'DEPARTMENT') return [];
  const out: string[] = [];
  for (const [d, roles] of subject.departmentRoles) {
    for (const r of roles) {
      const c = cell(r, p);
      if (c === 'DEPT' || c === 'OWN') { out.push(d); break; }
    }
  }
  return out;
}

/**
 * Coarse check for the PermissionGuard (§9): could ANY of the subject's roles
 * carry p? It may only REFUSE early; it never grants a resource-level action.
 * D-3 read-only roles count only for read-type case permissions.
 */
export function couldHold(subject: AuthorizationSubject, p: Permission): boolean {
  switch (PERMISSIONS[p]) {
    case 'SELF': return true;
    case 'PLATFORM': return hasPlatform(subject, p);
    case 'DEPARTMENT':
      if (hasEverywhere(subject, p) || departmentsWith(subject, p).length > 0) return true;
      // D-M2-1 (approved 2026-12-08): an IO of an INACTIVE department reaches the service, which
      // answers 409 DEPARTMENT_INACTIVE for that department (D-17, AUTHORIZATION_DESIGN §6.5),
      // whatever roles the caller holds elsewhere. The guard still grants nothing; the service
      // requires hasInDepartment() for an ACTIVE department before any case is created.
      if (p === 'case:create') for (const roles of subject.readOnlyDepartmentRoles.values()) if (roles.has('INVESTIGATING_OFFICER')) return true;
      return false;
    case 'CASE': {
      for (const r of subject.platformRoles) if (cell(r, p) === 'CASE') return true;
      for (const roles of subject.departmentRoles.values()) for (const r of roles) if (cell(r, p) === 'CASE') return true;
      for (const roles of subject.readOnlyDepartmentRoles.values()) for (const r of roles) if (cell(r, p) === 'CASE' && CASE_READ_PERMISSIONS.has(p)) return true;
      return false;
    }
  }
}
