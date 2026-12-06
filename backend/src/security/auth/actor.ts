// The authenticated, provisioned, ACTIVE user behind a request
// (AUTHORIZATION_DESIGN §2.4). Built fresh from the database on every request:
// nothing is cached across requests, so deactivation and logout take effect
// on the very next call (§10).
//
// Phase 5 carries identity only. Platform and department roles and
// memberships are added in Phase 6, from `user_role_assignments` and
// `department_memberships`; never from token claims.
import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import type { VerifiedToken } from './token-verifier.service';

export interface Actor {
  readonly userId: string;
  readonly keycloakSubject: string;
  readonly username: string;
  /** The token's `sid`, if present. */
  readonly sessionId?: string;
}

export interface AuthenticatedRequest extends Request {
  token?: VerifiedToken;
  actor?: Actor;
}

/** Handler parameter: the current Actor. Only valid on non-public routes. */
export const CurrentActor = createParamDecorator((_: unknown, ctx: ExecutionContext): Actor => {
  const actor = ctx.switchToHttp().getRequest<AuthenticatedRequest>().actor;
  if (!actor) throw new Error('CurrentActor used on a route without an authenticated actor');
  return actor;
});
