// Pure construction of the Actor's roles from database rows (AUTHORIZATION_DESIGN
// §2.4, DEPT-005, DEPT-006, D-3). Unit-tested without a database.
//
//   platformRoles             active PLATFORM grants (SUPER_ADMIN, AUDITOR)
//   departmentRoles           active DEPARTMENT grants on an ACTIVE membership of an ACTIVE department
//   readOnlyDepartmentRoles   the same, but the department is INACTIVE (D-3; never administration)
//   ended memberships and revoked grants contribute nothing.
//
// A grant whose role code is unknown to this build is ignored and reported, so
// an unexpected database value can never widen access.
import type { RoleCode } from '../authorization/roles';
import { isRoleCode, ROLES } from '../authorization/roles';
import type { ActorMembership } from './actor';

export interface MembershipRow {
  id: string;
  departmentId: string;
  status: 'ACTIVE' | 'ENDED';
  department: { code: string; name: string; status: 'ACTIVE' | 'INACTIVE' };
}

export interface GrantRow {
  roleCode: string;
  roleScope: 'PLATFORM' | 'DEPARTMENT';
  departmentId: string | null;
  revokedAt: Date | null;
}

export interface BuiltRoles {
  platformRoles: ReadonlySet<RoleCode>;
  departmentRoles: ReadonlyMap<string, ReadonlySet<RoleCode>>;
  readOnlyDepartmentRoles: ReadonlyMap<string, ReadonlySet<RoleCode>>;
  memberships: ReadonlyMap<string, ActorMembership>;
  ignoredRoleCodes: string[];
}

export function buildRoles(membershipRows: readonly MembershipRow[], grantRows: readonly GrantRow[]): BuiltRoles {
  const memberships = new Map<string, ActorMembership>();
  for (const m of membershipRows) {
    if (m.status !== 'ACTIVE') continue;
    memberships.set(m.departmentId, Object.freeze({
      membershipId: m.id, departmentId: m.departmentId, departmentCode: m.department.code,
      departmentName: m.department.name, departmentStatus: m.department.status,
    }));
  }
  const platformRoles = new Set<RoleCode>();
  const departmentRoles = new Map<string, Set<RoleCode>>();
  const readOnlyDepartmentRoles = new Map<string, Set<RoleCode>>();
  const ignoredRoleCodes: string[] = [];
  const add = (map: Map<string, Set<RoleCode>>, d: string, r: RoleCode) => { (map.get(d) ?? map.set(d, new Set()).get(d)!).add(r); };

  for (const g of grantRows) {
    if (g.revokedAt !== null) continue;
    if (!isRoleCode(g.roleCode) || ROLES[g.roleCode] !== g.roleScope) { ignoredRoleCodes.push(g.roleCode); continue; }
    if (g.roleScope === 'PLATFORM') {
      if (g.departmentId === null) platformRoles.add(g.roleCode);
      continue;
    }
    if (g.departmentId === null) continue;
    const m = memberships.get(g.departmentId);
    if (!m) continue; // ended membership: no role (defensive; the end cascade also revokes)
    add(m.departmentStatus === 'ACTIVE' ? departmentRoles : readOnlyDepartmentRoles, g.departmentId, g.roleCode);
  }
  const freeze = (m: Map<string, Set<RoleCode>>) => new Map([...m].map(([k, v]) => [k, Object.freeze(v) as ReadonlySet<RoleCode>]));
  return {
    platformRoles: Object.freeze(platformRoles), departmentRoles: freeze(departmentRoles),
    readOnlyDepartmentRoles: freeze(readOnlyDepartmentRoles), memberships, ignoredRoleCodes,
  };
}
