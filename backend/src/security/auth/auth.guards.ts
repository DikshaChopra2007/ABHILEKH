// Global guards, registered as APP_GUARD in this order (BACKEND_DESIGN §7):
//
//   1. JwtAuthGuard  validates the access token (TokenVerifier)
//   2. ActorGuard    maps it to an ACTIVE application user (ActorResolver)
//   3. PermissionGuard  deny by default (security/authorization, Phase 6 M4)
//
// Both skip routes marked @Public() (only /health/live and /health/ready).
// Every other route, including any added later, requires authentication by
// default: forgetting a decorator can never make a route public.
import { Injectable, Logger, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { RequestContext } from '../../platform/common/context/request-context';
import { AuthenticationError } from '../../platform/common/errors/domain-error';
import { ALLOW_ENDED_SESSION, IS_PUBLIC } from '../../platform/common/http/public.decorator';
import { AuditService } from '../audit/audit.service';
import type { AuthenticatedRequest } from './actor';
import { ActorResolver } from './actor-resolver.service';
import { DenialWindow } from './denial-window';
import { TokenVerifier } from './token-verifier.service';

const isPublic = (reflector: Reflector, ctx: ExecutionContext) =>
  reflector.getAllAndOverride<boolean>(IS_PUBLIC, [ctx.getHandler(), ctx.getClass()]) === true;

@Injectable()
export class JwtAuthGuard implements CanActivate {
  private readonly logger = new Logger('Auth');
  private readonly window = new DenialWindow();

  constructor(private readonly reflector: Reflector, private readonly verifier: TokenVerifier, private readonly audit: AuditService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<AuthenticatedRequest>();
    const rc = RequestContext.current();
    if (rc) rc.route = typeof req.route?.path === 'string' ? req.route.path : undefined;
    if (isPublic(this.reflector, ctx)) return true;
    try {
      req.token = await this.verifier.verify(TokenVerifier.extract(req.headers.authorization));
      return true;
    } catch (err) {
      if (err instanceof AuthenticationError) await this.recordRejection(err);
      throw err;
    }
  }

  /** App log + audit auth.token_rejected, at most once per source IP and reason per minute (§2.4). */
  private async recordRejection(err: AuthenticationError): Promise<void> {
    const w = this.window.hit(`${RequestContext.current()?.ip ?? 'unknown'}|${err.code}`);
    if (!w.record) return;
    this.logger.warn({ code: err.code, check: err.check, suppressedSincePrevious: w.suppressedSincePrevious }, 'access token rejected');
    await this.audit.recordOutsideTransaction({
      action: 'auth.token_rejected', outcome: 'DENIED', reasonCode: err.code, actor: { type: 'ANONYMOUS' },
      metadata: { check: err.check, suppressedSincePrevious: w.suppressedSincePrevious },
    });
  }
}

@Injectable()
export class ActorGuard implements CanActivate {
  constructor(private readonly reflector: Reflector, private readonly resolver: ActorResolver) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (isPublic(this.reflector, ctx)) return true;
    const req = ctx.switchToHttp().getRequest<AuthenticatedRequest>();
    if (!req.token) throw new AuthenticationError('AUTH_TOKEN_MISSING', 'guard-order'); // defensive: JwtAuthGuard always runs first
    const allowEndedSession = this.reflector.getAllAndOverride<boolean>(ALLOW_ENDED_SESSION, [ctx.getHandler(), ctx.getClass()]) === true;
    req.actor = await this.resolver.resolve(req.token, { allowEndedSession });
    return true;
  }
}
