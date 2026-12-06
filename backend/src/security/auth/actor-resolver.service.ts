// Identity mapping (AUTHORIZATION_DESIGN §2.4; AUTH-003, AUTH-007, AUTH-008)
// and observed sessions (AUDIT_AND_SECURITY_DESIGN §2.3, DATABASE_DESIGN §4.3).
//
// The token's `sub` is looked up in users.keycloak_subject, and NOTHING else:
// never email, never username (attribute collisions would allow account
// takeover). One query also loads the token's session row, if any.
//
//   no user with that sub           403 USER_NOT_PROVISIONED   audit auth.access_denied
//   user not ACTIVE                 403 USER_NOT_ACTIVE        audit auth.access_denied
//   session ended (logout, deact.)  403 SESSION_ENDED          audit auth.access_denied
//   session row of another user     403 SESSION_ENDED          (cannot happen with a genuine token)
//   new session id                  insert auth_sessions + audit auth.login (same transaction, once)
//
// Denial audit rows are rate-limited per subject and reason (§2.4).
import { Injectable, Logger } from '@nestjs/common';
import { RequestContext } from '../../platform/common/context/request-context';
import { DependencyUnavailableError, ForbiddenError } from '../../platform/common/errors/domain-error';
import { PrismaService } from '../../platform/database/prisma.service';
import { AuditService } from '../audit/audit.service';
import type { Actor } from './actor';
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

  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  async resolve(token: VerifiedToken, opts: { allowEndedSession?: boolean } = {}): Promise<Actor> {
    const ctx = RequestContext.current();
    let user;
    try {
      user = await this.prisma.client.user.findUnique({
        where: { keycloakSubject: token.subject },
        select: {
          id: true, username: true, status: true, lastSeenAt: true,
          sessions: { where: { sessionId: token.sessionId ?? '' }, select: { userId: true, endedAt: true }, take: 1 },
        },
      });
    } catch (err) {
      this.logger.error({ err: { name: (err as Error).name, code: (err as { code?: string }).code } }, 'actor lookup failed');
      throw new DependencyUnavailableError();
    }

    if (ctx) ctx.principal = { subject: token.subject, userId: user?.id, username: user?.username ?? token.preferredUsername, sessionId: token.sessionId };

    if (!user) return this.deny('USER_NOT_PROVISIONED', token);
    if (user.status !== 'ACTIVE') return this.deny('USER_NOT_ACTIVE', token);
    const session = token.sessionId ? user.sessions[0] : undefined;
    if (session && session.userId !== user.id) return this.deny('SESSION_ENDED', token);
    if (session?.endedAt && !opts.allowEndedSession) return this.deny('SESSION_ENDED', token);

    if (token.sessionId && !session) await this.recordNewSession(user.id, token.sessionId);
    if (!user.lastSeenAt || Date.now() - user.lastSeenAt.getTime() > LAST_SEEN_INTERVAL_MS) await this.touch(user.id, token.sessionId);

    return Object.freeze({ userId: user.id, keycloakSubject: token.subject, username: user.username, sessionId: token.sessionId });
  }

  /** First sight of a Keycloak session = the login event (§2.3). Exactly one audit row per session. */
  private async recordNewSession(userId: string, sessionId: string): Promise<void> {
    const ctx = RequestContext.current();
    try {
      await this.prisma.client.$transaction(async (tx) => {
        const { count } = await tx.authSession.createMany({
          data: [{ sessionId, userId, firstIp: ctx?.ip ?? null, firstUserAgent: ctx?.userAgent ?? null }],
          skipDuplicates: true,
        });
        if (count === 1) await this.audit.record(tx, { action: 'auth.login', outcome: 'SUCCESS', resourceType: 'USER', resourceId: userId });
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
