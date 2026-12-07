// GET /me and POST /auth/logout (API_DESIGN §3; AUTH-005, AUTHORIZATION_DESIGN §3).
import { Inject, Injectable, Logger } from '@nestjs/common';
import { UnprocessableError } from '../../platform/common/errors/domain-error';
import { PrismaService } from '../../platform/database/prisma.service';
import { IDENTITY_PROVIDER, IdentityProviderError, type IdentityProviderPort } from '../../platform/identity-provider/identity-provider.port';
import { AuditService } from '../audit/audit.service';
import { capabilitiesFor } from '../authorization/capabilities';
import type { Actor } from './actor';

export interface MeView {
  id: string;
  username: string;
  email: string;
  fullName: string;
  designation: string | null;
  serviceNumber: string | null;
  primaryDepartment: { id: string; code: string; name: string } | null;
  memberships: Array<{ departmentId: string; code: string; name: string; status: 'ACTIVE'; departmentStatus: 'ACTIVE' | 'INACTIVE' }>;
  roles: Array<{ role: string; departmentId: string | null; readOnly: boolean }>;
  capabilities: string[];
}

class NotAMemberError extends UnprocessableError {
  constructor() { super('NOT_A_MEMBER', 'The primary department must be one of your active memberships.'); }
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
   * The caller's own profile, for the UI only (not a security control): the
   * backend re-checks every action. Roles and memberships come from the Actor,
   * which was built from the database for this request.
   */
  async me(actor: Actor): Promise<MeView> {
    const u = await this.prisma.client.user.findUniqueOrThrow({
      where: { id: actor.userId },
      select: { id: true, username: true, email: true, fullName: true, designation: true, serviceNumber: true, primaryDepartmentId: true },
    });
    const ms = [...actor.memberships.values()].sort((a, b) => a.departmentCode.localeCompare(b.departmentCode));
    const primary = u.primaryDepartmentId ? actor.memberships.get(u.primaryDepartmentId) : undefined;
    const roles: MeView['roles'] = [
      ...[...actor.platformRoles].map((role) => ({ role, departmentId: null, readOnly: false })),
      ...[...actor.departmentRoles].flatMap(([d, rs]) => [...rs].map((role) => ({ role, departmentId: d, readOnly: false }))),
      ...[...actor.readOnlyDepartmentRoles].flatMap(([d, rs]) => [...rs].map((role) => ({ role, departmentId: d, readOnly: true }))),
    ].sort((a, b) => `${a.role}${a.departmentId}`.localeCompare(`${b.role}${b.departmentId}`));
    const { primaryDepartmentId: _p, ...profile } = u;
    void _p;
    return {
      ...profile,
      primaryDepartment: primary ? { id: primary.departmentId, code: primary.departmentCode, name: primary.departmentName } : null,
      memberships: ms.map((m) => ({ departmentId: m.departmentId, code: m.departmentCode, name: m.departmentName, status: 'ACTIVE' as const, departmentStatus: m.departmentStatus })),
      roles,
      capabilities: capabilitiesFor(actor),
    };
  }

  /**
   * PATCH /me (D-20): the caller's own primary department, a display preference
   * only (D-14). Must be one of the caller's ACTIVE memberships, or null. Not a
   * change of roles, status or memberships (§6.2 rule 1). Guard G-1 re-checks
   * at commit that the membership is still ACTIVE.
   */
  async setOwnPrimaryDepartment(actor: Actor, primaryDepartmentId: string | null): Promise<MeView> {
    if (primaryDepartmentId !== null && !actor.memberships.has(primaryDepartmentId)) throw new NotAMemberError();
    await this.prisma.client.$transaction(async (tx) => {
      // Lock the caller's row so the audited before/after values are exact under concurrency.
      const [before] = await tx.$queryRaw<Array<{ primaryDepartmentId: string | null }>>`SELECT primary_department_id AS "primaryDepartmentId" FROM users WHERE id = ${actor.userId}::uuid FOR UPDATE`;
      if (before.primaryDepartmentId === primaryDepartmentId) return;
      if (primaryDepartmentId !== null) {
        // Lock the membership row so a concurrent end waits (G-1 would also refuse at commit).
        const rows = await tx.$queryRaw<Array<{ status: string }>>`SELECT status::text AS status FROM department_memberships WHERE user_id = ${actor.userId}::uuid AND department_id = ${primaryDepartmentId}::uuid FOR SHARE`;
        if (rows[0]?.status !== 'ACTIVE') throw new NotAMemberError();
      }
      await tx.user.update({ where: { id: actor.userId }, data: { primaryDepartmentId, rowVersion: { increment: 1 } } });
      await this.audit.record(tx, {
        action: 'user.update', outcome: 'SUCCESS', resourceType: 'USER', resourceId: actor.userId,
        metadata: { fields: ['primaryDepartmentId'], primaryDepartmentBefore: before.primaryDepartmentId, primaryDepartmentAfter: primaryDepartmentId, self: true },
      });
    }, { timeout: 5000 });
    return this.me(actor);
  }

  /**
   * Ends the session locally first (that alone blocks the token: ActorResolver
   * refuses ended sessions), audits it, then asks Keycloak to end its session.
   * Idempotent. Returns false if Keycloak could not be told (the caller adds a
   * Warning header; the local logout still stands).
   */
  async logout(actor: Actor): Promise<{ idpSessionEnded: boolean }> {
    const sid = actor.sessionId; // always present since D-12a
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
