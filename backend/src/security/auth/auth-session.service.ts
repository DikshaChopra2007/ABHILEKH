// GET /me and POST /auth/logout (API_DESIGN §3; AUTH-005, AUTHORIZATION_DESIGN §3).
import { Inject, Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../platform/database/prisma.service';
import { IDENTITY_PROVIDER, IdentityProviderError, type IdentityProviderPort } from '../../platform/identity-provider/identity-provider.port';
import { AuditService } from '../audit/audit.service';
import type { Actor } from './actor';

export interface MeView {
  id: string;
  username: string;
  email: string;
  fullName: string;
  designation: string | null;
  serviceNumber: string | null;
  primaryDepartment: null;
  memberships: never[];
  roles: never[];
  capabilities: never[];
}

@Injectable()
export class AuthSessionService {
  private readonly logger = new Logger('Auth');

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    @Inject(IDENTITY_PROVIDER) private readonly idp: IdentityProviderPort,
  ) {}

  /**
   * The caller's own profile, for the UI only (not a security control).
   * Departments, roles and capabilities are empty until Phase 6.
   */
  async me(actor: Actor): Promise<MeView> {
    const u = await this.prisma.client.user.findUniqueOrThrow({
      where: { id: actor.userId },
      select: { id: true, username: true, email: true, fullName: true, designation: true, serviceNumber: true },
    });
    return { ...u, primaryDepartment: null, memberships: [], roles: [], capabilities: [] };
  }

  /**
   * Ends the session locally first (that alone blocks the token: ActorResolver
   * refuses ended sessions), audits it, then asks Keycloak to end its session.
   * Idempotent. Returns false if Keycloak could not be told (the caller adds a
   * Warning header; the local logout still stands).
   */
  async logout(actor: Actor): Promise<{ idpSessionEnded: boolean }> {
    const sid = actor.sessionId;
    if (!sid) {
      // A token without `sid` cannot be tied to a session; record the request and stop.
      await this.audit.recordOutsideTransaction({ action: 'auth.logout', outcome: 'SUCCESS', resourceType: 'USER', resourceId: actor.userId, metadata: { idpSessionEnded: false } });
      return { idpSessionEnded: false };
    }
    const ended = await this.prisma.client.$transaction(async (tx) => {
      const { count } = await tx.authSession.updateMany({
        where: { sessionId: sid, userId: actor.userId, endedAt: null },
        data: { endedAt: new Date(), endReason: 'LOGOUT' },
      });
      if (count === 1) await this.audit.record(tx, { action: 'auth.logout', outcome: 'SUCCESS', resourceType: 'USER', resourceId: actor.userId });
      return count === 1;
    }, { timeout: 5000 });
    if (!ended) return { idpSessionEnded: true }; // already logged out: nothing more to do

    try {
      await this.idp.endSession(sid);
      return { idpSessionEnded: true };
    } catch (err) {
      const code = err instanceof IdentityProviderError ? err.code : 'UNAVAILABLE';
      this.logger.error({ code }, 'could not end the identity-provider session');
      await this.audit.recordOutsideTransaction({ action: 'user.idp_sync_failed', outcome: 'FAILURE', reasonCode: 'IDP_SESSION_END_FAILED', resourceType: 'USER', resourceId: actor.userId, metadata: { operation: 'end_session', idpError: code } });
      return { idpSessionEnded: false };
    }
  }
}
