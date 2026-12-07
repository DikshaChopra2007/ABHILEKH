// @RequirePermission (AUTHORIZATION_DESIGN §9, P-12): every non-public handler
// declares exactly one permission. A handler without a declaration is DENIED by
// the PermissionGuard, and the route-coverage test (T-AUTHZ-20) fails.
//
//   permission       from the closed catalogue (permissions.ts)
//   audit            the action recorded with outcome DENIED when the guard refuses
//                    (AUDIT_AND_SECURITY_DESIGN §2.4); required for every
//                    non-SELF permission
//   departmentParam  for a DEPARTMENT permission exercised in a department named
//                    by the route: the guard requires hasInDepartment for THAT
//                    department (P-13) and answers 404 otherwise. Without it, the
//                    service's policy makes the per-department check after
//                    loading the target.
import { SetMetadata } from '@nestjs/common';
import type { AuditAction } from '../audit/audit.service';
import type { Permission } from './permissions';

export const REQUIRED_PERMISSION = 'abhilekh:required-permission';

export interface PermissionRequirement {
  readonly permission: Permission;
  readonly audit?: AuditAction;
  readonly departmentParam?: string;
}

export const RequirePermission = (permission: Permission, opts: { audit?: AuditAction; departmentParam?: string } = {}) =>
  SetMetadata(REQUIRED_PERMISSION, Object.freeze({ permission, ...opts }) satisfies PermissionRequirement);
