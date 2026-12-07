// Global PermissionGuard, the third APP_GUARD after JwtAuthGuard and ActorGuard
// (AUTHORIZATION_DESIGN §9, BACKEND_DESIGN §7).
//
//   @Public()                      skipped (health endpoints only)
//   no @RequirePermission          403 PERMISSION_DENIED (deny by default, P-12)
//   permission no role could carry 403 PERMISSION_DENIED, audited DENIED
//   departmentParam not held       404 NOT_FOUND, audited DENIED (P-13; the
//                                  department is neither confirmed nor denied)
//
// The coarse check only ever REFUSES. It never authorizes a resource-level
// action: services run the policy after loading the target (§6.2, §6.4, §7).
import { Injectable, Logger, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ForbiddenError, NotVisibleError, ValidationError } from '../../platform/common/errors/domain-error';
import { IS_PUBLIC } from '../../platform/common/http/public.decorator';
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
      const d = req.params?.[reqd.departmentParam];
      // The same 400 for every caller, before any authorization answer (API_DESIGN §1.5: invalid UUID → 400).
      if (typeof d !== 'string' || !UUID.test(d)) throw new ValidationError([{ field: reqd.departmentParam, code: 'IS_UUID', message: 'must be a UUID' }]);
      if (!hasInDepartment(actor, p, d)) {
        await this.deny(reqd, 'NOT_VISIBLE', d);
        throw new NotVisibleError();
      }
    }
    return true;
  }

  private async deny(reqd: PermissionRequirement, reasonCode: string, departmentId?: string): Promise<void> {
    if (!reqd.audit) return; // SELF permissions: every ACTIVE user holds them, so they are never refused here
    await this.audit.recordOutsideTransaction({
      action: reqd.audit, outcome: 'DENIED', reasonCode, departmentId: departmentId ?? null,
      metadata: { permission: reqd.permission, ...(departmentId ? { departmentId } : {}) },
    });
  }
}
