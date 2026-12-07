// The authenticated, provisioned, ACTIVE user behind a request
// (AUTHORIZATION_DESIGN §2.4). Built fresh from the database on every request:
// nothing is cached across requests, so deactivation, role revocation,
// membership end and logout take effect on the very next call (§10).
//
// Roles and memberships come ONLY from `user_role_assignments` and
// `department_memberships` (Phase 6, M3); never from token claims (AD-03).
import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import type { AuthorizationSubject } from '../authorization/subject';
import type { VerifiedToken } from './token-verifier.service';

export interface ActorMembership {
  readonly membershipId: string;
  readonly departmentId: string;
  readonly departmentCode: string;
  readonly departmentName: string;
  readonly departmentStatus: 'ACTIVE' | 'INACTIVE';
}

export interface Actor extends AuthorizationSubject {
  readonly userId: string;
  readonly keycloakSubject: string;
  readonly username: string;
  /** The token's `sid` (required since D-12a). */
  readonly sessionId: string;
  /** The actor's ACTIVE memberships, by department id (any department status). */
  readonly memberships: ReadonlyMap<string, ActorMembership>;
  readonly primaryDepartmentId: string | null;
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
