// Anti-escalation and administrative rules (AUTHORIZATION_DESIGN §6.2 rules 1–15,
// §6.4 P-14, RBAC-006). Pure functions over a snapshot of the target loaded by
// the service inside its transaction. Authorization is decided first (403),
// then the target's state (409 / 422). The PENDING refusal (rule 15, R-11a;
// rule 14 / R-13 for end and revoke) has NO bypass parameter: provisioning TX1
// and bootstrap write their rows without calling these functions.
import { ALLOW, conflict, forbidden, notVisible, unprocessable, type Decision } from './decision';
import { hasEverywhere, hasInDepartment, hasPlatform } from './permission-matrix';
import { ADMINISTRATIVE_ROLES, isOperationalRole, ROLES, type RoleCode } from './roles';
import type { AuthorizationSubject } from './subject';
import { sameId } from '../../platform/common/validation/uuid';

export type UserStatusValue = 'PENDING_PROVISIONING' | 'ACTIVE' | 'DEACTIVATED';

/** The target user as the service sees it, read in the same transaction. */
export interface TargetSnapshot {
  readonly userId: string;
  readonly status: UserStatusValue;
  /** Every ACTIVE (unrevoked) grant, in any department, active or inactive. */
  readonly activeGrants: ReadonlyArray<{ readonly roleCode: RoleCode; readonly departmentId: string | null }>;
  /** Departments of the target's ACTIVE memberships (any department status). */
  readonly activeMembershipDepartmentIds: ReadonlyArray<string>;
}

export const isAdministrator = (t: TargetSnapshot): boolean =>
  t.activeGrants.some((g) => (ADMINISTRATIVE_ROLES as readonly string[]).includes(g.roleCode));

export const isSuperAdmin = (s: AuthorizationSubject): boolean => s.platformRoles.has('SUPER_ADMIN');

/** Rule 1. */
export function notSelf(actor: AuthorizationSubject, target: { userId: string }): Decision {
  // sameId: letter case never separates two spellings of one UUID (remediation F-2).
  return sameId(actor.userId, target.userId) ? forbidden('SELF_MODIFICATION_FORBIDDEN') : ALLOW;
}

/** Which permission a grant or revoke of `role` needs (§6.1 role:assign-*). */
export function roleAuthority(actor: AuthorizationSubject, role: RoleCode, departmentId: string | null): boolean {
  if (ROLES[role] === 'PLATFORM') return departmentId === null && hasPlatform(actor, 'role:assign-platform');
  if (departmentId === null) return false;
  if (role === 'DEPARTMENT_ADMIN') return hasPlatform(actor, 'role:assign-department-admin');
  return isOperationalRole(role) && hasInDepartment(actor, 'role:assign-department', departmentId); // rule 2
}

/**
 * Grant `role` (in `departmentId`, or platform-wide when null) to `target`.
 * departmentActive: the department's status (ignored for platform roles).
 */
export function canGrantRole(
  actor: AuthorizationSubject, target: TargetSnapshot, role: RoleCode, departmentId: string | null, departmentActive: boolean,
): Decision {
  const self = notSelf(actor, target);
  if (self.kind !== 'ALLOW') return self;
  if (!roleAuthority(actor, role, departmentId)) return forbidden('ROLE_NOT_GRANTABLE'); // rules 2, 4
  if (!isSuperAdmin(actor) && isAdministrator(target)) return forbidden('TARGET_IS_ADMINISTRATOR'); // rule 3
  if (target.status === 'PENDING_PROVISIONING') return conflict('NOT_ACTIVE'); // rule 15 (R-11a)
  if (target.status === 'DEACTIVATED') return conflict('USER_NOT_ACTIVE'); // rule 8
  if (ROLES[role] === 'DEPARTMENT') {
    if (!departmentActive) return conflict('DEPARTMENT_INACTIVE'); // rule 8
    if (!target.activeMembershipDepartmentIds.includes(departmentId!)) return unprocessable('NOT_A_MEMBER'); // rule 2
  }
  return ALLOW;
}

/** Revoke an active grant. The last-SA check runs in the service, under SUPER_ADMIN_LOCK_KEY (rule 4). */
export function canRevokeRole(actor: AuthorizationSubject, target: TargetSnapshot, role: RoleCode, departmentId: string | null): Decision {
  const self = notSelf(actor, target);
  if (self.kind !== 'ALLOW') return self;
  if (!roleAuthority(actor, role, departmentId)) return forbidden('ROLE_NOT_GRANTABLE');
  if (!isSuperAdmin(actor) && isAdministrator(target)) return forbidden('TARGET_IS_ADMINISTRATOR');
  if (target.status === 'PENDING_PROVISIONING') return conflict('NOT_ACTIVE'); // rule 14 (R-13, D-21 deferred)
  return ALLOW;
}

/** Add an existing user to a department or reinstate an ENDED membership: SA only (rule 10, D-5, D-5a). */
export function canAddExistingMember(actor: AuthorizationSubject, target: TargetSnapshot, departmentActive: boolean): Decision {
  const self = notSelf(actor, target);
  if (self.kind !== 'ALLOW') return self;
  if (!hasPlatform(actor, 'department.member:add-existing')) return forbidden('PERMISSION_DENIED');
  if (target.status === 'PENDING_PROVISIONING') return conflict('NOT_ACTIVE'); // rule 15
  if (target.status === 'DEACTIVATED') return conflict('USER_NOT_ACTIVE');
  if (!departmentActive) return conflict('DEPARTMENT_INACTIVE');
  return ALLOW;
}

/** End a membership (reason mandatory, checked by the DTO; rule 11). */
export function canEndMembership(actor: AuthorizationSubject, target: TargetSnapshot, departmentId: string): Decision {
  const self = notSelf(actor, target);
  if (self.kind !== 'ALLOW') return self;
  if (!hasInDepartment(actor, 'department.member:manage', departmentId)) return forbidden('PERMISSION_DENIED');
  if (!isSuperAdmin(actor) && isAdministrator(target)) return forbidden('TARGET_IS_ADMINISTRATOR'); // rule 3
  if (target.status === 'PENDING_PROVISIONING') return conflict('NOT_ACTIVE'); // rule 14 (R-13)
  return ALLOW;
}

/**
 * P-14 (§6.4): profile / email update, credential reset, identity re-sync,
 * provisioning retry. SA always; a DA only when the target holds no admin role
 * anywhere (rule 3), has at least one ACTIVE membership, and EVERY ACTIVE
 * membership is in a department the DA administers.
 */
export function canManageAccount(actor: AuthorizationSubject, target: TargetSnapshot): Decision {
  if (isSuperAdmin(actor)) return ALLOW;
  if (isAdministrator(target)) return forbidden('TARGET_IS_ADMINISTRATOR');
  const depts = target.activeMembershipDepartmentIds;
  if (depts.length === 0) return forbidden('CROSS_DEPARTMENT_USER'); // platform-only user: SA only
  if (!depts.every((d) => hasInDepartment(actor, 'user:update', d))) return forbidden('CROSS_DEPARTMENT_USER');
  return ALLOW;
}

/**
 * Deactivation / activation: SA only (D-8, D-8a); never oneself (rule 1). A PENDING
 * target → 409 NOT_ACTIVE for deactivation (D-21 deferred) and NOT_DEACTIVATED for
 * activation, the codes the Phase 5 service returns (BL-P5-11).
 */
export function canChangeAccountStatus(actor: AuthorizationSubject, target: TargetSnapshot, to: 'ACTIVE' | 'DEACTIVATED'): Decision {
  const self = notSelf(actor, target);
  if (self.kind !== 'ALLOW') return self;
  if (!hasPlatform(actor, to === 'DEACTIVATED' ? 'user:deactivate' : 'user:activate')) return forbidden('PERMISSION_DENIED');
  if (target.status === 'PENDING_PROVISIONING') return conflict(to === 'DEACTIVATED' ? 'NOT_ACTIVE' : 'NOT_DEACTIVATED');
  return ALLOW;
}

/**
 * Provisioning a NEW user (§3, D-5, D-10): with a department, SA anywhere or a
 * DA in a department they administer, operational roles only for a DA; without
 * a department, SA only and platform roles only.
 */
export function canProvision(
  actor: AuthorizationSubject, departmentId: string | null, roles: ReadonlyArray<RoleCode>, departmentActive: boolean,
): Decision {
  if (departmentId === null) {
    if (!hasPlatform(actor, 'user:provision-platform')) return forbidden('PERMISSION_DENIED');
    if (roles.some((r) => ROLES[r] !== 'PLATFORM')) return unprocessable('ROLE_REQUIRES_DEPARTMENT');
    return ALLOW;
  }
  if (!hasInDepartment(actor, 'user:provision', departmentId)) return forbidden('PERMISSION_DENIED');
  for (const r of roles) {
    if (ROLES[r] === 'PLATFORM') {
      if (!hasPlatform(actor, 'role:assign-platform')) return forbidden('ROLE_NOT_GRANTABLE');
    } else if (!roleAuthority(actor, r, departmentId)) return forbidden('ROLE_NOT_GRANTABLE');
  }
  if (!departmentActive) return conflict('DEPARTMENT_INACTIVE');
  return ALLOW;
}

/**
 * Visibility of a user (§6.1 user:read; P-13): SA everyone; a DA users with an ACTIVE
 * membership in a department they administer. Anyone else, or a user outside those
 * departments (a DEACTIVATED user has none, D-15): 404, the user is neither confirmed nor denied.
 */
export function canSeeUser(actor: AuthorizationSubject, target: TargetSnapshot): Decision {
  if (hasEverywhere(actor, 'user:read')) return ALLOW;
  return target.activeMembershipDepartmentIds.some((d) => hasInDepartment(actor, 'user:read', d)) ? ALLOW : notVisible('USER_NOT_FOUND');
}

/** The first refusal among decisions, or ALLOW (authorization first, then state). */
export const firstRefusal = (...ds: Decision[]): Decision => ds.find((d) => d.kind !== 'ALLOW') ?? ALLOW;
