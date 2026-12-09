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
//   caseParam        Phase 7: for a CASE permission on a route naming one case. A caller
//                    whose roles could carry neither the permission nor case:read
//                    (SUPER_ADMIN, AUDITOR, no role) gets 404 CASE_NOT_FOUND, the same
//                    answer as for a case that does not exist (T-AUTHZ-11, 12, 23). Everyone
//                    else reaches the service's CasePolicy, which MUST decide: 404 when the
//                    case is not visible, 403 when the case role lacks the permission,
//                    409 DEPARTMENT_INACTIVE for a D-3 read-only member (U-1).
import { SetMetadata } from '@nestjs/common';
import type { AuditAction } from '../audit/audit.service';
import type { Permission } from './permissions';

export const REQUIRED_PERMISSION = 'abhilekh:required-permission';

export interface PermissionRequirement {
  readonly permission: Permission;
  readonly audit?: AuditAction;
  readonly departmentParam?: string;
  readonly caseParam?: string;
}

export const RequirePermission = (permission: Permission, opts: { audit?: AuditAction; departmentParam?: string; caseParam?: string } = {}) =>
  SetMetadata(REQUIRED_PERMISSION, Object.freeze({ permission, ...opts }) satisfies PermissionRequirement);
