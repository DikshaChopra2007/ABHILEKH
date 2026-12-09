// CasePolicy (AUTHORIZATION_DESIGN §6.3, §7.1, §9; Phase 7 M1 design §5, §6).
//
// Pure functions, decided per request from the database-built Actor and the
// loaded case. Access is individual: it comes only from the actor's own ACTIVE
// case_members row (eligibility re-checked now, through the stored
// via_department_id), or from the §7.1 "DA (non-member)" metadata column for a
// Department Admin of the OWNING department while that department is ACTIVE.
// Department membership alone never makes a case visible.
//
//   not visible                       404 CASE_NOT_FOUND (identical to a missing case)
//   visible, permission held          ALLOW (the service then checks C-9 and state)
//   visible, held only with FULL      409 DEPARTMENT_INACTIVE (U-1: the member's only
//     eligibility (D-3 read-only)         via-department is INACTIVE)
//   visible, role lacks it            403 CASE_ROLE_FORBIDDEN
//
// visibleCasesWhere() is the SAME rule written as a SQL predicate, so a listing
// filters in the database before count and paging (CASE-012). The e2e suite
// checks that the listing and GET /cases/{id} agree for every persona.
import type { Prisma } from 'abhilekh-database';
import {
  CASE_ROLES, CASE_ROLE_ELIGIBILITY, CASE_ROLE_MATRIX, DA_NON_MEMBER_CASE_PERMISSIONS,
  caseMembershipEligibility, effectiveCasePermissions, type CaseRole, type Eligibility,
} from '../../security/authorization/case-role-matrix';
import { ALLOW, conflict, forbidden, notVisible, type Decision } from '../../security/authorization/decision';
import type { Permission } from '../../security/authorization/permissions';
import type { AuthorizationSubject } from '../../security/authorization/subject';

export interface CaseAccessTarget {
  readonly owningDepartmentId: string;
  /** The actor's own ACTIVE (removed_at IS NULL) membership row, if any. */
  readonly membership: { readonly caseRole: CaseRole; readonly viaDepartmentId: string } | null;
}

export interface CaseAccess {
  readonly visible: boolean;
  /** Case permissions the actor holds on this case right now. */
  readonly permissions: ReadonlySet<Permission>;
  /** The actor's case role, when the membership row still grants something. */
  readonly myCaseRole: CaseRole | null;
  readonly eligibility: Eligibility | null;
  /** §7.1 DA (non-member) column applies: DA of the ACTIVE owning department. */
  readonly daView: boolean;
  /** RESTRICTED_VIEWER without any other access: summary fields only (Q-03, K-1). */
  readonly restricted: boolean;
  /** Permissions the row would give with FULL eligibility but D-3 withholds (U-1 → 409). */
  readonly withheldByInactiveDepartment: ReadonlySet<Permission>;
}

const isDepartmentAdminOf = (s: AuthorizationSubject, departmentId: string): boolean =>
  s.departmentRoles.get(departmentId)?.has('DEPARTMENT_ADMIN') === true;

export function caseAccess(subject: AuthorizationSubject, target: CaseAccessTarget): CaseAccess {
  const perms = new Set<Permission>();
  let eligibility: Eligibility | null = null;
  let myCaseRole: CaseRole | null = null;
  const withheld = new Set<Permission>();
  if (target.membership) {
    eligibility = caseMembershipEligibility(subject, target.membership, target.owningDepartmentId);
    if (eligibility !== 'NONE') {
      myCaseRole = target.membership.caseRole;
      const effective = effectiveCasePermissions(eligibility, myCaseRole);
      for (const p of effective) perms.add(p);
      if (eligibility === 'READ_ONLY') for (const p of CASE_ROLE_MATRIX[myCaseRole]) if (!effective.has(p)) withheld.add(p);
    }
  }
  const daView = isDepartmentAdminOf(subject, target.owningDepartmentId);
  if (daView) for (const p of DA_NON_MEMBER_CASE_PERMISSIONS) perms.add(p);
  for (const p of perms) withheld.delete(p);
  const visible = perms.has('case:read');
  return {
    visible, permissions: perms, myCaseRole, eligibility, daView,
    restricted: visible && !daView && myCaseRole === 'RESTRICTED_VIEWER',
    withheldByInactiveDepartment: withheld,
  };
}

/** The §5 steps 3–4 (and U-1) for one case permission. C-9 and state checks follow in the service. */
export function decideCase(access: CaseAccess, p: Permission): Decision {
  if (!access.visible) return notVisible('CASE_NOT_FOUND');
  if (access.permissions.has(p)) return ALLOW;
  if (access.withheldByInactiveDepartment.has(p)) return conflict('DEPARTMENT_INACTIVE');
  return forbidden('CASE_ROLE_FORBIDDEN');
}

/**
 * Cases the subject may see, as a Prisma filter on `cases` (CASE-012). Mirrors
 * caseAccess(...).visible exactly:
 *   - an ACTIVE row of the subject whose (via department, case role) the subject's roles in
 *     that department qualify for now; a same-department-only pairing also needs
 *     via = owning department (§6.3). Read-only (INACTIVE) departments count: D-3 keeps reads;
 *   - or the owning department is one the subject administers (DA, ACTIVE department).
 * Returns a filter matching nothing when neither applies.
 */
export function visibleCasesWhere(subject: AuthorizationSubject): Prisma.CaseWhereInput {
  const or: Prisma.CaseWhereInput[] = [];
  const active = { userId: subject.userId, removedAt: null };
  for (const map of [subject.departmentRoles, subject.readOnlyDepartmentRoles]) {
    for (const [departmentId, roles] of map) {
      const anywhere: CaseRole[] = [];
      const sameOnly: CaseRole[] = [];
      for (const caseRole of CASE_ROLES) {
        const held = CASE_ROLE_ELIGIBILITY[caseRole].filter((e) => roles.has(e.role));
        if (held.length === 0) continue;
        (held.some((e) => e.crossDepartment) ? anywhere : sameOnly).push(caseRole);
      }
      if (anywhere.length) or.push({ members: { some: { ...active, viaDepartmentId: departmentId, caseRole: { in: anywhere } } } });
      if (sameOnly.length) or.push({ owningDepartmentId: departmentId, members: { some: { ...active, viaDepartmentId: departmentId, caseRole: { in: sameOnly } } } });
    }
  }
  const administered = administeredDepartments(subject);
  if (administered.length) or.push({ owningDepartmentId: { in: administered } });
  return or.length ? { OR: or } : { id: { in: [] } };
}

/** ACTIVE departments where the subject is a Department Admin (the §7.1 DA column applies there). */
export function administeredDepartments(subject: AuthorizationSubject): string[] {
  return [...subject.departmentRoles].filter(([, roles]) => roles.has('DEPARTMENT_ADMIN')).map(([d]) => d);
}

/**
 * Cases on which the subject is a RESTRICTED_VIEWER with no other access: the SQL form of
 * caseAccess(...).restricted, for cases already known to be visible (a user has at most one
 * open row per case). D-M2-2: such a caller never learns the lead's user id, not even by
 * filtering on leadUserId.
 */
export function restrictedCasesWhere(subject: AuthorizationSubject): Prisma.CaseWhereInput {
  const administered = administeredDepartments(subject);
  return {
    members: { some: { userId: subject.userId, removedAt: null, caseRole: 'RESTRICTED_VIEWER' } },
    ...(administered.length ? { owningDepartmentId: { notIn: administered } } : {}),
  };
}
