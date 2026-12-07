// Application roles (AUTHORIZATION_DESIGN §5, RBAC-001). The codes and scopes
// match the `roles` reference table seeded by migration
// 20261207000000_departments_and_roles; the startup role check (M3) refuses
// to start if they differ.
//
// Keycloak realm roles and groups are never used for authorization (AD-03):
// the roles below come only from `user_role_assignments`.

export const ROLES = {
  SUPER_ADMIN: 'PLATFORM',
  AUDITOR: 'PLATFORM',
  DEPARTMENT_ADMIN: 'DEPARTMENT',
  INVESTIGATING_OFFICER: 'DEPARTMENT',
  POLICE_OFFICER: 'DEPARTMENT',
  FORENSIC_EXPERT: 'DEPARTMENT',
  PROSECUTOR: 'DEPARTMENT',
  COURT_AUTHORITY: 'DEPARTMENT',
} as const satisfies Record<string, 'PLATFORM' | 'DEPARTMENT'>;

export type RoleCode = keyof typeof ROLES;
export type RoleScopeType = (typeof ROLES)[RoleCode];

export const ROLE_CODES = Object.freeze(Object.keys(ROLES) as RoleCode[]);
export const PLATFORM_ROLES = Object.freeze(ROLE_CODES.filter((r) => ROLES[r] === 'PLATFORM'));
export const DEPARTMENT_ROLES = Object.freeze(ROLE_CODES.filter((r) => ROLES[r] === 'DEPARTMENT'));

/** The five operational department roles a Department Admin may grant (§6.2 rule 2). */
export const OPERATIONAL_ROLES = Object.freeze(['INVESTIGATING_OFFICER', 'POLICE_OFFICER', 'FORENSIC_EXPERT', 'PROSECUTOR', 'COURT_AUTHORITY'] as const);
export type OperationalRole = (typeof OPERATIONAL_ROLES)[number];

/** Roles that make their holder an "administrator" for §6.2 rule 3 (a DA can't touch them). */
export const ADMINISTRATIVE_ROLES = Object.freeze(['SUPER_ADMIN', 'AUDITOR', 'DEPARTMENT_ADMIN'] as const);

export function isRoleCode(value: unknown): value is RoleCode {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(ROLES, value);
}

export function isOperationalRole(role: RoleCode): role is OperationalRole {
  return (OPERATIONAL_ROLES as readonly string[]).includes(role);
}
