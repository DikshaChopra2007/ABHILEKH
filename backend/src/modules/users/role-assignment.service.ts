// Role grants and revocations (AUTHORIZATION_DESIGN §6.1, §6.2 rules 1–5, 8, 14, 15;
// API_DESIGN §4; M0b §8.3, §9.4; RBAC-006, RBAC-008).
//
//   grant   SA: any role (platform roles platform-wide, DA in a department);
//           DA: the five operational roles in departments they administer, to members.
//           The target must be ACTIVE (PENDING → 409 NOT_ACTIVE, R-11a, no bypass;
//           DEACTIVATED → 409 USER_NOT_ACTIVE), the department ACTIVE, and the target
//           an ACTIVE member of it. Duplicate → 409 ROLE_ALREADY_ACTIVE.
//   revoke  same authority; reason mandatory; PENDING target → 409 NOT_ACTIVE (R-13);
//           revoking a SUPER_ADMIN grant takes the advisory lock first and refuses the
//           last active SA → 409 LAST_SUPER_ADMIN.
// Both write `role.assign` / `role.revoke` audit rows with the role sets before and after
// (rule 5), and department-role history rows (M0b §8.3). Every refusal is audited DENIED.
import { Injectable } from '@nestjs/common';
import { Prisma, type UserRoleAssignment } from 'abhilekh-database';
import { RequestContext } from '../../platform/common/context/request-context';
import { ConflictError, NotVisibleError } from '../../platform/common/errors/domain-error';
import { PrismaService } from '../../platform/database/prisma.service';
import { AuditService } from '../../security/audit/audit.service';
import type { Actor } from '../../security/auth/actor';
import type { TargetSnapshot } from '../../security/authorization/admin-rules';
import type { Decision } from '../../security/authorization/decision';
import { canGrantRole, canRevokeRole } from '../../security/authorization/admin-rules';
import { refuse, requireAllowed, withDenialAudit } from '../../security/authorization/denial';
import { ROLES, type RoleCode } from '../../security/authorization/roles';
import { takeSuperAdminLock, wouldRemoveLastSuperAdmin } from '../../security/authorization/super-admin-lock';
import { loadTargetSnapshot, lockUser } from '../../security/authorization/target-snapshot';

const TX = { timeout: 10_000 } as const;

export interface RoleAssignmentView {
  id: string; role: string; scope: 'PLATFORM' | 'DEPARTMENT'; departmentId: string | null;
  grantedAt: Date; grantedBy: string | null; revokedAt: Date | null; revokedBy: string | null; revokeReason: string | null; revokeCause: string | null;
}

export const toAssignmentView = (a: UserRoleAssignment): RoleAssignmentView => ({
  id: a.id, role: a.roleCode, scope: a.roleScope, departmentId: a.departmentId, grantedAt: a.grantedAt, grantedBy: a.grantedById,
  revokedAt: a.revokedAt, revokedBy: a.revokedById, revokeReason: a.revokeReason, revokeCause: a.revokeCause,
});

const label = (g: { roleCode: string; departmentId: string | null }) => (g.departmentId ? `${g.roleCode}@${g.departmentId}` : g.roleCode);

@Injectable()
export class RoleAssignmentService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  /** visibility: run first on the locked target (404 for a user the actor cannot see, P-13). */
  async grant(actor: Actor, userId: string, role: RoleCode, departmentId: string | null, visibility?: (t: TargetSnapshot) => Decision): Promise<RoleAssignmentView> {
    const denial = { action: 'role.assign' as const, resourceType: 'USER', resourceId: userId, departmentId, metadata: { role, departmentId } };
    const a = await withDenialAudit(this.audit, () => this.prisma.client.$transaction(async (tx) => {
      await lockUser(tx, userId);
      const target = await loadTargetSnapshot(tx, userId);
      if (visibility) requireAllowed(visibility(target), denial);
      let deptActive = true;
      if (departmentId !== null) {
        const d = await tx.$queryRaw<Array<{ status: string }>>`SELECT status::text AS status FROM departments WHERE id = ${departmentId}::uuid FOR SHARE`;
        if (!d.length) refuse(new NotVisibleError('DEPARTMENT_NOT_FOUND'), denial);
        deptActive = d[0].status === 'ACTIVE';
      }
      requireAllowed(canGrantRole(actor, target, role, departmentId, deptActive), denial);
      const before = target.activeGrants.map(label).sort();
      if (target.activeGrants.some((g) => g.roleCode === role && g.departmentId === departmentId)) {
        // A state conflict is not an authorization refusal (AS §2.1): no audit row (decision 2026-12-07, final verification).
        throw new ConflictError('ROLE_ALREADY_ACTIVE', 'The user already holds this role here.');
      }
      let created: UserRoleAssignment;
      try {
        created = await tx.userRoleAssignment.create({ data: { userId, roleCode: role, roleScope: ROLES[role], departmentId, grantedById: actor.userId } });
      } catch (err) {
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') throw new ConflictError('ROLE_ALREADY_ACTIVE', 'The user already holds this role here.'); // unaudited, as above
        throw err;
      }
      if (departmentId !== null) {
        const m = await tx.departmentMembership.findUniqueOrThrow({ where: { userId_departmentId: { userId, departmentId } }, select: { id: true } });
        await tx.departmentMembershipHistory.create({ data: { membershipId: m.id, eventType: 'ROLE_GRANTED', roleAssignmentId: created.id, roleCode: role, cause: 'MANUAL', actorType: 'USER', actorUserId: actor.userId, requestId: RequestContext.current()?.requestId ?? null } });
      }
      await this.audit.record(tx, {
        action: 'role.assign', outcome: 'SUCCESS', resourceType: 'USER', resourceId: userId, departmentId,
        metadata: { role, departmentId, assignmentId: created.id, rolesBefore: before, rolesAfter: [...before, label(created)].sort() },
      });
      return created;
    }, TX));
    return toAssignmentView(a);
  }

  async revoke(actor: Actor, userId: string, assignmentId: string, reason: string, visibility?: (t: TargetSnapshot) => Decision): Promise<RoleAssignmentView> {
    const a0 = await this.prisma.client.userRoleAssignment.findFirst({ where: { id: assignmentId, userId } });
    if (!a0) throw new NotVisibleError('ROLE_ASSIGNMENT_NOT_FOUND');
    const denial = { action: 'role.revoke' as const, resourceType: 'USER', resourceId: userId, departmentId: a0.departmentId, metadata: { role: a0.roleCode, departmentId: a0.departmentId, assignmentId } };
    const a = await withDenialAudit(this.audit, () => this.prisma.client.$transaction(async (tx) => {
      const isSa = a0.roleCode === 'SUPER_ADMIN';
      if (isSa) await takeSuperAdminLock(tx); // first statement (M0b §9.4)
      await lockUser(tx, userId);
      const target = await loadTargetSnapshot(tx, userId);
      if (visibility) requireAllowed(visibility(target), denial);
      requireAllowed(canRevokeRole(actor, target, a0.roleCode as RoleCode, a0.departmentId), denial);
      const current = await tx.$queryRaw<Array<{ revoked_at: Date | null }>>`SELECT revoked_at FROM user_role_assignments WHERE id = ${assignmentId}::uuid FOR UPDATE`;
      // A state conflict is not an authorization refusal (AS §2.1): no audit row (decision 2026-12-08, final verification).
      if (current[0]?.revoked_at) throw new ConflictError('ALREADY_REVOKED', 'This role assignment is already revoked.');
      if (isSa && await wouldRemoveLastSuperAdmin(tx, userId)) refuse(new ConflictError('LAST_SUPER_ADMIN', 'The last active Super Admin cannot lose the role.'), denial);
      const before = target.activeGrants.map(label).sort();
      const updated = await tx.userRoleAssignment.update({ where: { id: assignmentId }, data: { revokedAt: new Date(), revokedById: actor.userId, revokeReason: reason, revokeCause: 'MANUAL' } });
      if (a0.departmentId !== null) {
        const m = await tx.departmentMembership.findUniqueOrThrow({ where: { userId_departmentId: { userId, departmentId: a0.departmentId } }, select: { id: true } });
        await tx.departmentMembershipHistory.create({ data: { membershipId: m.id, eventType: 'ROLE_REVOKED', roleAssignmentId: assignmentId, roleCode: a0.roleCode, cause: 'MANUAL', reason, actorType: 'USER', actorUserId: actor.userId, requestId: RequestContext.current()?.requestId ?? null } });
      }
      const gone = label(a0);
      const after = [...before];
      after.splice(after.indexOf(gone), 1);
      await this.audit.record(tx, {
        action: 'role.revoke', outcome: 'SUCCESS', resourceType: 'USER', resourceId: userId, departmentId: a0.departmentId,
        metadata: { role: a0.roleCode, departmentId: a0.departmentId, assignmentId, reason, cause: 'MANUAL', rolesBefore: before, rolesAfter: after },
      });
      return updated;
    }, TX));
    return toAssignmentView(a);
  }
}
