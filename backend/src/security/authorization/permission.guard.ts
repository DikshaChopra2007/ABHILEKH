// Global PermissionGuard, the third APP_GUARD after JwtAuthGuard and ActorGuard
// (AUTHORIZATION_DESIGN §9, BACKEND_DESIGN §7).
//
//   @Public()                      skipped (health endpoints only)
//   no @RequirePermission          403 PERMISSION_DENIED (deny by default, P-12)
//   permission no role could carry 403 PERMISSION_DENIED, audited DENIED
//   departmentParam not held       404 NOT_FOUND, audited DENIED (P-13; the
//                                  department is neither confirmed nor denied)
//   caseParam, and no role could   404 CASE_NOT_FOUND, audited DENIED (Phase 7: the
//   carry the permission NOR       same answer as a case that does not exist). Anyone
//   case:read                      who could read some case goes on to the CasePolicy,
//                                  which answers 404 / 403 / 409 for THIS case
//
// The coarse check only ever REFUSES. It never authorizes a resource-level
// action: services run the policy after loading the target (§6.2, §6.4, §7).
import { Injectable, Logger, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ForbiddenError, NotVisibleError, ValidationError } from '../../platform/common/errors/domain-error';
import { IS_PUBLIC } from '../../platform/common/http/public.decorator';
import { canonicalUuid } from '../../platform/common/validation/uuid';
import { AuditService } from '../audit/audit.service';
import type { AuthenticatedRequest } from '../auth/actor';
import { couldHold, hasInDepartment } from './permission-matrix';
import { isPermission, scopeOf } from './permissions';
import { REQUIRED_PERMISSION, type PermissionRequirement } from './require-permission.decorator';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class PermissionGuard implements CanActivate {
  private readonly logger = new Logger('Authorization');

  constructor(private readonly reflector: Reflector, private readonly audit: AuditService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const targets = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets) === true) return true;
    const req = ctx.switchToHttp().getRequest<AuthenticatedRequest>();
    const actor = req.actor;
    if (!actor) throw new ForbiddenError(); // defensive: ActorGuard always runs first

    const reqd = this.reflector.get<PermissionRequirement | undefined>(REQUIRED_PERMISSION, ctx.getHandler());
    if (!reqd || !isPermission(reqd.permission)) {
      this.logger.error({ handler: `${ctx.getClass().name}.${ctx.getHandler().name}` }, 'route without @RequirePermission: denied (P-12)');
      throw new ForbiddenError();
    }
    const p = reqd.permission;

    if (reqd.caseParam) {
      if (scopeOf(p) !== 'CASE' || reqd.departmentParam) {
        this.logger.error({ handler: `${ctx.getClass().name}.${ctx.getHandler().name}` }, 'caseParam on a non-case permission: denied');
        throw new ForbiddenError();
      }
      const raw = req.params?.[reqd.caseParam];
      if (typeof raw !== 'string' || !UUID.test(raw)) throw new ValidationError([{ field: reqd.caseParam, code: 'IS_UUID', message: 'must be a UUID' }]);
      const c = canonicalUuid(raw); // F-1 remediation: the same lowercase form the route pipe passes on
      if (!couldHold(actor, p) && !couldHold(actor, 'case:read')) {
        await this.deny(reqd, 'PERMISSION_DENIED', undefined, c);
        throw new NotVisibleError('CASE_NOT_FOUND');
      }
      return true;
    }

    if (!couldHold(actor, p)) {
      await this.deny(reqd, 'PERMISSION_DENIED');
      throw new ForbiddenError();
    }

    if (reqd.departmentParam) {
      if (scopeOf(p) !== 'DEPARTMENT') {
        // A declaration error: departmentParam only makes sense for a DEPARTMENT permission. Deny.
        this.logger.error({ handler: `${ctx.getClass().name}.${ctx.getHandler().name}` }, 'departmentParam on a non-department permission: denied');
        throw new ForbiddenError();
      }
      const raw = req.params?.[reqd.departmentParam];
      // The same 400 for every caller, before any authorization answer (API_DESIGN §1.5: invalid UUID → 400).
      if (typeof raw !== 'string' || !UUID.test(raw)) throw new ValidationError([{ field: reqd.departmentParam, code: 'IS_UUID', message: 'must be a UUID' }]);
      // F-2 remediation: actor department maps are keyed by the database (lowercase) form. Before,
      // an upper-case id simply failed this check (a refusal); now it is decided like any other.
      const d = canonicalUuid(raw);
      if (!hasInDepartment(actor, p, d)) {
        await this.deny(reqd, 'NOT_VISIBLE', d);
        throw new NotVisibleError();
      }
    }
    return true;
  }

  private async deny(reqd: PermissionRequirement, reasonCode: string, departmentId?: string, caseId?: string): Promise<void> {
    if (!reqd.audit) return; // SELF permissions: every ACTIVE user holds them, so they are never refused here
    await this.audit.recordOutsideTransaction({
      action: reqd.audit, outcome: 'DENIED', reasonCode, departmentId: departmentId ?? null,
      ...(caseId ? { caseId, resourceType: 'CASE', resourceId: caseId } : {}),
      metadata: { permission: reqd.permission, ...(departmentId ? { departmentId } : {}) },
    });
  }
}
