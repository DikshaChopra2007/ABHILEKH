// Identity mapping (AUTHORIZATION_DESIGN §2.4; AUTH-003, AUTH-007, AUTH-008)
// and observed sessions (AUDIT_AND_SECURITY_DESIGN §2.3, DATABASE_DESIGN §4.3).
//
// The token's `sub` is looked up in users.keycloak_subject, and NOTHING else:
// never email, never username (attribute collisions would allow account
// takeover). Two indexed queries per request (§10): the user with its ACTIVE
// memberships and active grants (Phase 6, M3), and the token's session row
// looked up by session id ALONE, so a session owned by another user is seen
// (BL-P5-05; before Phase 6 the lookup was scoped to the user and the
// ownership check could never trigger).
//
//   no user with that sub           403 USER_NOT_PROVISIONED   audit auth.access_denied
//   user not ACTIVE                 403 USER_NOT_ACTIVE        audit auth.access_denied
//   session ended (logout, deact.)  403 SESSION_ENDED          audit auth.access_denied
//   session row of another user     403 SESSION_ENDED          audit auth.access_denied (BL-P5-05)
//   new session id                  insert auth_sessions + audit auth.login (same transaction, once)
//
// Denial audit rows are rate-limited per subject and reason (§2.4).
import { Injectable, Logger } from '@nestjs/common';
import { RequestContext } from '../../platform/common/context/request-context';
import { DependencyUnavailableError, ForbiddenError } from '../../platform/common/errors/domain-error';
import { PrismaService } from '../../platform/database/prisma.service';
import { AuditService } from '../audit/audit.service';
import { RoleCatalogueCheck } from '../authorization/role-catalogue.check';
import type { Actor } from './actor';
import { buildRoles } from './actor-builder';
import { DenialWindow } from './denial-window';
import type { VerifiedToken } from './token-verifier.service';

const LAST_SEEN_INTERVAL_MS = 5 * 60_000;

const DENIALS = {
  USER_NOT_PROVISIONED: 'Your account has not been set up in ABHILEKH. Contact your administrator.',
  USER_NOT_ACTIVE: 'Your ABHILEKH account is not active. Contact your administrator.',
  SESSION_ENDED: 'This session has ended. Sign in again.',
} as const;

@Injectable()
export class ActorResolver {
  private readonly logger = new Logger('Auth');
  private readonly window = new DenialWindow();

  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly roleCatalogue: RoleCatalogueCheck) {}

  async resolve(token: VerifiedToken, opts: { allowEndedSession?: boolean } = {}): Promise<Actor> {
    await this.roleCatalogue.ensureVerified(); // fails closed (503) until the roles table matches this build
    const ctx = RequestContext.current();
    let user;
    let session: { userId: string; endedAt: Date | null } | null;
    try {
      [user, session] = await Promise.all([
        this.prisma.client.user.findUnique({
          where: { keycloakSubject: token.subject },
          select: {
            id: true, username: true, status: true, lastSeenAt: true, primaryDepartmentId: true,
            memberships: { where: { status: 'ACTIVE' }, select: { id: true, departmentId: true, status: true, department: { select: { code: true, name: true, status: true } } } },
            roleAssignments: { where: { revokedAt: null }, select: { roleCode: true, roleScope: true, departmentId: true, revokedAt: true } },
          },
        }),
        this.prisma.client.authSession.findUnique({ where: { sessionId: token.sessionId }, select: { userId: true, endedAt: true } }),
      ]);
    } catch (err) {
      this.logger.error({ err: { name: (err as Error).name, code: (err as { code?: string }).code } }, 'actor lookup failed');
      throw new DependencyUnavailableError();
    }

    if (ctx) ctx.principal = { subject: token.subject, userId: user?.id, username: user?.username ?? token.preferredUsername, sessionId: token.sessionId };

    if (!user) return this.deny('USER_NOT_PROVISIONED', token);
    if (user.status !== 'ACTIVE') return this.deny('USER_NOT_ACTIVE', token);
    if (session && session.userId !== user.id) return this.deny('SESSION_ENDED', token); // BL-P5-05
    if (session?.endedAt && !opts.allowEndedSession) return this.deny('SESSION_ENDED', token);

    if (!session) {
      // BL-P5-05: if a concurrent first request inserted the row, re-check its owner and state.
      const stored = await this.recordNewSession(user.id, token.sessionId);
      if (stored.userId !== user.id) return this.deny('SESSION_ENDED', token);
      if (stored.endedAt && !opts.allowEndedSession) return this.deny('SESSION_ENDED', token);
    }
    if (!user.lastSeenAt || Date.now() - user.lastSeenAt.getTime() > LAST_SEEN_INTERVAL_MS) await this.touch(user.id, token.sessionId);

    const roles = buildRoles(user.memberships, user.roleAssignments);
    if (roles.ignoredRoleCodes.length) this.logger.error({ roleCodes: roles.ignoredRoleCodes }, 'grants with an unknown role code were ignored');
    return Object.freeze({
      userId: user.id, keycloakSubject: token.subject, username: user.username, sessionId: token.sessionId,
      platformRoles: roles.platformRoles, departmentRoles: roles.departmentRoles, readOnlyDepartmentRoles: roles.readOnlyDepartmentRoles,
      memberships: roles.memberships, primaryDepartmentId: user.primaryDepartmentId,
    });
  }

  /**
   * First sight of a Keycloak session = the login event (§2.3). Exactly one audit row per session.
   * Returns the session's owner and end time as stored after the insert attempt (a concurrent first request may have won).
   */
  private async recordNewSession(userId: string, sessionId: string): Promise<{ userId: string; endedAt: Date | null }> {
    const ctx = RequestContext.current();
    try {
      return await this.prisma.client.$transaction(async (tx) => {
        const { count } = await tx.authSession.createMany({
          data: [{ sessionId, userId, firstIp: ctx?.ip ?? null, firstUserAgent: ctx?.userAgent ?? null }],
          skipDuplicates: true,
        });
        if (count === 1) {
          await this.audit.record(tx, { action: 'auth.login', outcome: 'SUCCESS', resourceType: 'USER', resourceId: userId });
          return { userId, endedAt: null };
        }
        return tx.authSession.findUniqueOrThrow({ where: { sessionId }, select: { userId: true, endedAt: true } });
      }, { timeout: 5000 });
    } catch (err) {
      // The session cannot be tracked, so logout could not be enforced for it: fail closed.
      this.logger.error({ err: { name: (err as Error).name, code: (err as { code?: string }).code } }, 'session tracking failed');
      throw new DependencyUnavailableError();
    }
  }

  /** last_seen_at, at most every 5 minutes per user. Raw SQL so updated_at and row_version stay untouched. */
  private async touch(userId: string, sessionId?: string): Promise<void> {
    try {
      await this.prisma.client.$executeRaw`UPDATE users SET last_seen_at = now() WHERE id = ${userId}::uuid`;
      if (sessionId) await this.prisma.client.$executeRaw`UPDATE auth_sessions SET last_seen_at = now() WHERE session_id = ${sessionId} AND ended_at IS NULL`;
    } catch {
      this.logger.warn('last_seen_at update failed'); // informational only: never blocks the request
    }
  }

  private async deny(code: keyof typeof DENIALS, token: VerifiedToken): Promise<never> {
    const w = this.window.hit(`${token.subject}|${code}`);
    if (w.record) {
      this.logger.warn({ code, suppressedSincePrevious: w.suppressedSincePrevious }, 'access denied');
      await this.audit.recordOutsideTransaction({ action: 'auth.access_denied', outcome: 'DENIED', reasonCode: code, metadata: { suppressedSincePrevious: w.suppressedSincePrevious } });
    }
    throw new ForbiddenError(code, DENIALS[code]);
  }
}
