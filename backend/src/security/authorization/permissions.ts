// Permission catalogue (AUTHORIZATION_DESIGN §6.1, §7.1; AD-04).
//
// Every permission declares exactly one scope type (R-6):
//
//   SELF        held by every ACTIVE user, evaluated against the actor only
//   PLATFORM    evaluated against the actor's platform roles
//   DEPARTMENT  always exercised in ONE named department (§2.4, P-13)
//   CASE        decided by the case-role matrix and eligibility (§6.3, §7.1),
//               after the case is loaded (Phase 7 onwards)
//
// The catalogue is closed: a route can only declare a permission listed here.

export type PermissionScope = 'SELF' | 'PLATFORM' | 'DEPARTMENT' | 'CASE';

export const PERMISSIONS = {
  // ---- Self-service and reference data (§6.1, last paragraph): every ACTIVE user.
  'self:read': 'SELF',
  'self:logout': 'SELF',
  'self:update-preferences': 'SELF',
  'reference:read': 'SELF',
  'document:delete-attempt': 'SELF', // Phase 8: exists only so the attempt is audited and refused with 405

  // ---- Administration (§6.1, approved D-1)
  'department:read': 'DEPARTMENT',
  'department:create': 'PLATFORM',
  'department:update': 'PLATFORM',
  'department:deactivate': 'PLATFORM',
  'department.member:read': 'DEPARTMENT',
  'department.member:manage': 'DEPARTMENT',
  'department.member:add-existing': 'PLATFORM',
  'user:read': 'DEPARTMENT',
  'user:provision': 'DEPARTMENT',
  'user:provision-platform': 'PLATFORM',
  'user:update': 'DEPARTMENT',
  'user:deactivate': 'PLATFORM',
  'user:activate': 'PLATFORM',
  'user:set-primary-department': 'PLATFORM',
  'role:assign-platform': 'PLATFORM',
  'role:assign-department-admin': 'PLATFORM',
  'role:assign-department': 'DEPARTMENT',
  'audit:read': 'PLATFORM', // defined in Phase 6; the audit API is Phase 9
  'category:manage': 'PLATFORM', // Phase 7 (D-16, Q-13): case categories; document categories in Phase 8

  // ---- Case creation (§7.1): IO in the owning department only
  'case:create': 'DEPARTMENT',

  // ---- Case and document level (§7.1), decided per case
  'case:read': 'CASE',
  'case:update': 'CASE',
  'case:change-status': 'CASE',
  'case:archive': 'CASE',
  'case:reopen': 'CASE',
  'case.member:read': 'CASE',
  'case.member:manage': 'CASE',
  'case.lead:assign': 'CASE',
  'case.history:read': 'CASE',
  'document:list': 'CASE',
  'document:read-metadata': 'CASE',
  'document:upload': 'CASE',
  'document:version-create': 'CASE',
  'document:update-metadata': 'CASE',
  'document:archive': 'CASE',
  'document:restore': 'CASE',
  'document:preview': 'CASE',
  'document:download': 'CASE',
  'document.grant:create': 'CASE',
  'document.grant:revoke': 'CASE',
  'document.grant:read': 'CASE',
  'document.access-history:read': 'CASE',
} as const satisfies Record<string, PermissionScope>;

export type Permission = keyof typeof PERMISSIONS;

export const ALL_PERMISSIONS = Object.freeze(Object.keys(PERMISSIONS) as Permission[]);

export function scopeOf(p: Permission): PermissionScope {
  return PERMISSIONS[p];
}

export function isPermission(value: unknown): value is Permission {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(PERMISSIONS, value);
}

export const permissionsOfScope = (s: PermissionScope): Permission[] => ALL_PERMISSIONS.filter((p) => PERMISSIONS[p] === s);

/** Case and document permissions: no administrative role may hold one through its role alone. */
export const CASE_PERMISSIONS = Object.freeze(permissionsOfScope('CASE'));
export const DOCUMENT_PERMISSIONS = Object.freeze(ALL_PERMISSIONS.filter((p) => p.startsWith('document')));

/** Read-only case permissions: the only ones a D-3 (inactive department) eligibility can give. */
export const CASE_READ_PERMISSIONS: ReadonlySet<Permission> = new Set<Permission>([
  'case:read', 'case.member:read', 'case.history:read',
  'document:list', 'document:read-metadata', 'document:preview', 'document:download',
]);
