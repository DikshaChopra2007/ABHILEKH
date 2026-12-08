// Department memberships (API_DESIGN §6; AUTHORIZATION_DESIGN §6.1, §6.2 rules 1, 3, 8,
// 10, 11, 14, 15; D-4, D-5, D-5a, D-6, D-8; M0b §8.3, §9.2).
//
//   list        department.member:read in that department (guard)
//   addExisting SA only (D-5): a new row (MEMBERSHIP_CREATED) or reinstatement of
//               the ENDED row (MEMBERSHIP_REINSTATED, D-5a). No role is restored.
//   end         department.member:manage in that department; reason mandatory (D-8).
//               Revokes that department's roles only (cause MEMBERSHIP_ENDED), clears
//               the primary department if it pointed there, never touches the
//               account status or other memberships.
//
// Lock order everywhere in Phase 6: [Super Admin advisory lock] → users row →
// membership row → department row. Refusals inside a transaction are thrown as
// AuditedDenial and audited after the rollback (security/authorization/denial.ts).
import { Injectable } from '@nestjs/common';
import type { Prisma } from 'abhilekh-database';
import { ConflictError, NotVisibleError } from '../../platform/common/errors/domain-error';
import { RequestContext } from '../../platform/common/context/request-context';
import { orderBy, page, paging, type Page } from '../../platform/common/http/paging';
import { PrismaService } from '../../platform/database/prisma.service';
import { AuditService } from '../../security/audit/audit.service';
import type { Actor } from '../../security/auth/actor';
import { actorUserId, historyActor, operationActorOf, type OperationActor } from '../../security/auth/operation-actor';
import { canAddExistingMember, canEndMembership } from '../../security/authorization/admin-rules';
import { requireAllowed, withDenialAudit } from '../../security/authorization/denial';
import { loadTargetSnapshot, lockUser } from '../../security/authorization/target-snapshot';
import type { MembershipListQueryDto } from './departments.dto';

const TX = { timeout: 10_000 } as const;

export interface MembershipView {
  id: string; departmentId: string; status: 'ACTIVE' | 'ENDED';
  user: { id: string; username: string; fullName: string; status: string };
  roles: Array<{ assignmentId: string; role: string; grantedAt: Date }>;
  startedAt: Date; endedAt: Date | null; endReason: string | null; endCause: string | null;
}


@Injectable()
export class MembershipsService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  async list(departmentId: string, q: MembershipListQueryDto): Promise<Page<MembershipView>> {
    const p = paging(q);
    const where: Prisma.DepartmentMembershipWhereInput = { departmentId, status: q.status ?? 'ACTIVE' };
    if (q.q) where.user = { OR: [{ username: { contains: q.q, mode: 'insensitive' } }, { fullName: { contains: q.q, mode: 'insensitive' } }, { email: { contains: q.q, mode: 'insensitive' } }] };
    if (q.role) where.roleAssignments = { some: { roleCode: q.role, revokedAt: null } };
    const sort = { startedAt: 'startedAt', createdAt: 'createdAt' };
    const [rows, total] = await this.prisma.client.$transaction([
      this.prisma.client.departmentMembership.findMany({
        where, orderBy: orderBy(q.sort, sort, '-startedAt'), take: p.take, skip: p.skip,
        include: {
          user: { select: { id: true, username: true, fullName: true, status: true } },
          roleAssignments: { where: { revokedAt: null }, select: { id: true, roleCode: true, grantedAt: true }, orderBy: { roleCode: 'asc' } },
        },
      }),
      this.prisma.client.departmentMembership.count({ where }),
    ]);
    return page(rows.map((m) => ({
      id: m.id, departmentId: m.departmentId, status: m.status, user: m.user,
      roles: m.roleAssignments.map((r) => ({ assignmentId: r.id, role: r.roleCode, grantedAt: r.grantedAt })),
      startedAt: m.startedAt, endedAt: m.endedAt, endReason: m.endReason, endCause: m.endCause,
    })), total, p);
  }

  async addExisting(actor: Actor, departmentId: string, userId: string): Promise<{ membership: MembershipView; reinstated: boolean }> {
    const denial = { action: 'department.membership_add' as const, resourceType: 'USER', resourceId: userId, departmentId, metadata: { userId, departmentId, permission: 'department.member:add-existing' } };
    const result = await withDenialAudit(this.audit, () => this.prisma.client.$transaction(async (tx) => {
      await lockUser(tx, userId);
      const target = await loadTargetSnapshot(tx, userId);
      // Lock order: users → membership → department (M0b §9.4).
      const existing = await tx.$queryRaw<Array<{ id: string; status: string }>>`
        SELECT id, status::text AS status FROM department_memberships WHERE user_id = ${userId}::uuid AND department_id = ${departmentId}::uuid FOR UPDATE`;
      const dept = await this.departmentStatus(tx, departmentId);
      requireAllowed(canAddExistingMember(actor, target, dept === 'ACTIVE'), denial);
      const rid = RequestContext.current()?.requestId ?? null;
      let membershipId: string;
      let reinstated = false;
      // A state conflict is not an authorization refusal (AS §2.1): no audit row (decision 2026-12-07, final verification).
      if (existing[0]?.status === 'ACTIVE') throw new ConflictError('MEMBERSHIP_ALREADY_ACTIVE', 'The user is already an active member of this department.');
      if (existing[0]) {
        membershipId = existing[0].id;
        reinstated = true;
        await tx.departmentMembership.update({
          where: { id: membershipId },
          data: { status: 'ACTIVE', startedAt: new Date(), addedById: actor.userId, endedAt: null, endedById: null, endReason: null, endCause: null },
        });
      } else {
        membershipId = (await tx.departmentMembership.create({ data: { userId, departmentId, addedById: actor.userId } })).id;
      }
      await tx.departmentMembershipHistory.create({ data: { membershipId, eventType: reinstated ? 'MEMBERSHIP_REINSTATED' : 'MEMBERSHIP_CREATED', cause: 'MANUAL', ...historyActor(operationActorOf(actor)), requestId: rid } });
      await this.audit.record(tx, {
        action: 'department.membership_add', outcome: 'SUCCESS', resourceType: 'USER', resourceId: userId, departmentId,
        metadata: { membershipId, departmentId, userId, reinstated },
      });
      return { membershipId, reinstated };
    }, TX));
    return { membership: await this.view(result.membershipId), reinstated: result.reinstated };
  }

  async end(actor: Actor, departmentId: string, membershipId: string, reason: string): Promise<{ membership: MembershipView; rolesRevoked: number; primaryCleared: boolean }> {
    // The membership must belong to the department in the URL, else 404 (API_DESIGN §6).
    const m = await this.prisma.client.departmentMembership.findFirst({ where: { id: membershipId, departmentId }, select: { userId: true } });
    if (!m) throw new NotVisibleError('MEMBERSHIP_NOT_FOUND');
    const denial = { action: 'department.membership_end' as const, resourceType: 'USER', resourceId: m.userId, departmentId, metadata: { membershipId, departmentId, userId: m.userId, permission: 'department.member:manage' } };
    const r = await withDenialAudit(this.audit, () => this.prisma.client.$transaction(async (tx) => {
      await lockUser(tx, m.userId);
      const target = await loadTargetSnapshot(tx, m.userId);
      requireAllowed(canEndMembership(actor, target, departmentId), denial);
      const rows = await tx.$queryRaw<Array<{ status: string }>>`SELECT status::text AS status FROM department_memberships WHERE id = ${membershipId}::uuid FOR UPDATE`;
      // A state conflict is not an authorization refusal (AS §2.1): no audit row (decision 2026-12-08, final verification).
      if (rows[0]?.status !== 'ACTIVE') throw new ConflictError('MEMBERSHIP_NOT_ACTIVE', 'This membership has already ended.');
      return endMembershipInTx(tx, this.audit, { membershipId, userId: m.userId, departmentId, reason, cause: 'MANUAL', by: operationActorOf(actor) });
    }, TX));
    return { membership: await this.view(membershipId), ...r };
  }

  private async departmentStatus(tx: Prisma.TransactionClient, id: string): Promise<'ACTIVE' | 'INACTIVE'> {
    const rows = await tx.$queryRaw<Array<{ status: 'ACTIVE' | 'INACTIVE' }>>`SELECT status::text AS status FROM departments WHERE id = ${id}::uuid FOR SHARE`;
    if (!rows.length) throw new NotVisibleError('DEPARTMENT_NOT_FOUND');
    return rows[0].status;
  }

  async view(membershipId: string): Promise<MembershipView> {
    const m = await this.prisma.client.departmentMembership.findUniqueOrThrow({
      where: { id: membershipId },
      include: {
        user: { select: { id: true, username: true, fullName: true, status: true } },
        roleAssignments: { where: { revokedAt: null }, select: { id: true, roleCode: true, grantedAt: true }, orderBy: { roleCode: 'asc' } },
      },
    });
    return {
      id: m.id, departmentId: m.departmentId, status: m.status, user: m.user,
      roles: m.roleAssignments.map((x) => ({ assignmentId: x.id, role: x.roleCode, grantedAt: x.grantedAt })),
      startedAt: m.startedAt, endedAt: m.endedAt, endReason: m.endReason, endCause: m.endCause,
    };
  }
}

/**
 * Ends one ACTIVE membership inside the caller's transaction (the user row is
 * already locked): revokes the department's active grants, ends the row, writes
 * history (M0b §8.3) and audit rows, clears the primary department if needed.
 * Shared by `end` (cause MANUAL) and account deactivation (cause USER_DEACTIVATED).
 */
export async function endMembershipInTx(
  tx: Prisma.TransactionClient, audit: AuditService,
  a: { membershipId: string; userId: string; departmentId: string; reason: string; cause: 'MANUAL' | 'USER_DEACTIVATED'; by: OperationActor },
): Promise<{ rolesRevoked: number; primaryCleared: boolean }> {
  const now = new Date();
  const rid = RequestContext.current()?.requestId ?? null;
  const who = historyActor(a.by);
  const auditActor = a.by.type === 'SYSTEM' ? { actor: a.by } : {};
  const roleCause = a.cause === 'MANUAL' ? 'MEMBERSHIP_ENDED' : 'USER_DEACTIVATED';
  const grants = await tx.userRoleAssignment.findMany({ where: { userId: a.userId, departmentId: a.departmentId, revokedAt: null }, select: { id: true, roleCode: true } });
  for (const g of grants) {
    await tx.userRoleAssignment.update({ where: { id: g.id }, data: { revokedAt: now, revokedById: actorUserId(a.by), revokeReason: a.reason, revokeCause: roleCause } });
    await tx.departmentMembershipHistory.create({ data: { membershipId: a.membershipId, eventType: 'ROLE_REVOKED', roleAssignmentId: g.id, roleCode: g.roleCode, cause: roleCause, reason: a.reason, ...who, requestId: rid } });
    await audit.record(tx, {
      action: 'role.revoke', outcome: 'SUCCESS', resourceType: 'USER', resourceId: a.userId, departmentId: a.departmentId,
      ...auditActor,
      metadata: { role: g.roleCode, departmentId: a.departmentId, assignmentId: g.id, reason: a.reason, cause: roleCause },
    });
  }
  // Clear the primary department first if it points here (G-1 is checked at commit anyway).
  const { count: primaryCleared } = await tx.user.updateMany({ where: { id: a.userId, primaryDepartmentId: a.departmentId }, data: { primaryDepartmentId: null, rowVersion: { increment: 1 } } });
  await tx.departmentMembership.update({
    where: { id: a.membershipId },
    data: { status: 'ENDED', endedAt: now, endedById: actorUserId(a.by), endReason: a.reason, endCause: a.cause },
  });
  await tx.departmentMembershipHistory.create({ data: { membershipId: a.membershipId, eventType: 'MEMBERSHIP_ENDED', cause: a.cause, reason: a.reason, ...who, requestId: rid } });
  // One row per ended membership for BOTH causes (proposal §10 table: cause MANUAL / USER_DEACTIVATED).
  await audit.record(tx, {
    action: 'department.membership_end', outcome: 'SUCCESS', ...auditActor, resourceType: 'USER', resourceId: a.userId, departmentId: a.departmentId,
    metadata: { membershipId: a.membershipId, departmentId: a.departmentId, userId: a.userId, reason: a.reason, cause: a.cause, rolesRevoked: grants.length, primaryCleared: primaryCleared > 0 },
  });
  return { rolesRevoked: grants.length, primaryCleared: primaryCleared > 0 };
}
