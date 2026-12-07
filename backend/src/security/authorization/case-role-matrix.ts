// Case-role matrix and case-membership eligibility (AUTHORIZATION_DESIGN §6.3,
// §7.1; Q-01, Q-02, Q-03, D-3). Phase 6 implements these as pure, unit-tested
// functions (D-11); the case and document modules (Phases 7–8) use them.
//
// Eligibility is re-checked on EVERY access, never only at assignment time.
import type { Permission } from './permissions';
import { CASE_READ_PERMISSIONS } from './permissions';
import type { RoleCode } from './roles';
import type { AuthorizationSubject } from './subject';

export const CASE_ROLES = ['LEAD_INVESTIGATOR', 'INVESTIGATOR', 'CONTRIBUTOR', 'REVIEWER', 'RESTRICTED_VIEWER'] as const;
export type CaseRole = (typeof CASE_ROLES)[number];

const set = (...p: Permission[]): ReadonlySet<Permission> => new Set(p);

/**
 * §7.1. RESTRICTED_VIEWER document permissions apply to granted documents only
 * (DocumentPolicy checks the grant); its `case:read` is the summary projection.
 * CONTRIBUTOR `document:version-create` is limited to its own documents.
 */
export const CASE_ROLE_MATRIX: Readonly<Record<CaseRole, ReadonlySet<Permission>>> = Object.freeze({
  LEAD_INVESTIGATOR: set(
    'case:read', 'case:update', 'case:change-status', 'case:archive', 'case.member:read', 'case.member:manage', 'case.history:read',
    'document:list', 'document:read-metadata', 'document:upload', 'document:version-create', 'document:update-metadata',
    'document:archive', 'document:restore', 'document:preview', 'document:download',
    'document.grant:create', 'document.grant:revoke', 'document.grant:read', 'document.access-history:read',
  ),
  INVESTIGATOR: set(
    'case:read', 'case:update', 'case.member:read', 'case.history:read',
    'document:list', 'document:read-metadata', 'document:upload', 'document:version-create', 'document:update-metadata',
    'document:preview', 'document:download', 'document.grant:revoke', 'document.grant:read',
  ),
  CONTRIBUTOR: set(
    'case:read', 'case.member:read', 'case.history:read',
    'document:list', 'document:read-metadata', 'document:upload', 'document:version-create', 'document:preview', 'document:download',
  ),
  REVIEWER: set(
    'case:read', 'case.member:read', 'case.history:read',
    'document:list', 'document:read-metadata', 'document:preview', 'document:download',
  ),
  RESTRICTED_VIEWER: set('case:read', 'document:list', 'document:read-metadata', 'document:preview', 'document:download'),
});

/** §7.1 "DA (non-member)" column: a DA of the OWNING department who is not a case member. Metadata only. */
export const DA_NON_MEMBER_CASE_PERMISSIONS: ReadonlySet<Permission> = set(
  'case:read', 'case:archive', 'case:reopen', 'case.member:read', 'case.member:manage', 'case.lead:assign', 'case.history:read',
  'document:list', 'document:read-metadata',
);

/** §6.3: eligible application roles per case role, and whether the pairing may cross departments. */
export const CASE_ROLE_ELIGIBILITY: Readonly<Record<CaseRole, ReadonlyArray<{ role: RoleCode; crossDepartment: boolean }>>> = Object.freeze({
  LEAD_INVESTIGATOR: [{ role: 'INVESTIGATING_OFFICER', crossDepartment: false }],
  INVESTIGATOR: [{ role: 'INVESTIGATING_OFFICER', crossDepartment: false }, { role: 'POLICE_OFFICER', crossDepartment: false }],
  CONTRIBUTOR: [{ role: 'POLICE_OFFICER', crossDepartment: false }, { role: 'FORENSIC_EXPERT', crossDepartment: true }],
  REVIEWER: [{ role: 'PROSECUTOR', crossDepartment: true }],
  RESTRICTED_VIEWER: [{ role: 'COURT_AUTHORITY', crossDepartment: true }],
});

export function isCaseRole(value: unknown): value is CaseRole {
  return typeof value === 'string' && (CASE_ROLES as readonly string[]).includes(value);
}

function rolesQualify(roles: ReadonlySet<RoleCode> | undefined, caseRole: CaseRole, viaDepartmentId: string, owningDepartmentId: string): boolean {
  if (!roles) return false;
  return CASE_ROLE_ELIGIBILITY[caseRole].some((e) => roles.has(e.role) && (e.crossDepartment || viaDepartmentId === owningDepartmentId));
}

/**
 * Effective eligibility of an EXISTING case membership, evaluated at access time
 * through the stored `via_department_id` (§6.3):
 *
 *   FULL       eligible role on an ACTIVE membership of an ACTIVE department
 *   READ_ONLY  D-3: the same, but the department is INACTIVE (readOnlyDepartmentRoles)
 *   NONE       role revoked, membership ended, or pairing not allowed: the row grants nothing
 */
export type Eligibility = 'FULL' | 'READ_ONLY' | 'NONE';

export function caseMembershipEligibility(
  subject: AuthorizationSubject,
  member: { caseRole: CaseRole; viaDepartmentId: string },
  owningDepartmentId: string,
): Eligibility {
  if (rolesQualify(subject.departmentRoles.get(member.viaDepartmentId), member.caseRole, member.viaDepartmentId, owningDepartmentId)) return 'FULL';
  if (rolesQualify(subject.readOnlyDepartmentRoles.get(member.viaDepartmentId), member.caseRole, member.viaDepartmentId, owningDepartmentId)) return 'READ_ONLY';
  return 'NONE';
}

/**
 * New assignment (§6.3; D-3: "New assignments still require X to be ACTIVE"):
 * the department through which the user is eligible, or null. Only ACTIVE
 * departments are considered. The owning department is preferred.
 */
export function eligibleViaDepartmentForAssignment(subject: AuthorizationSubject, caseRole: CaseRole, owningDepartmentId: string): string | null {
  if (rolesQualify(subject.departmentRoles.get(owningDepartmentId), caseRole, owningDepartmentId, owningDepartmentId)) return owningDepartmentId;
  for (const [deptId, roles] of subject.departmentRoles) {
    if (rolesQualify(roles, caseRole, deptId, owningDepartmentId)) return deptId;
  }
  return null;
}

/** Case permissions an existing membership actually confers right now (eligibility and D-3 applied). */
export function effectiveCasePermissions(eligibility: Eligibility, caseRole: CaseRole): ReadonlySet<Permission> {
  if (eligibility === 'NONE') return new Set();
  const all = CASE_ROLE_MATRIX[caseRole];
  if (eligibility === 'FULL') return all;
  return new Set([...all].filter((p) => CASE_READ_PERMISSIONS.has(p)));
}
