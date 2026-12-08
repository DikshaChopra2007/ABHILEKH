// User administration (API_DESIGN §4; AUTHORIZATION_DESIGN §3, §6.1–§6.4;
// P-14, D-8, D-8a, D-12, D-12b, D-15, D-18, D-20, R-11a). Phase 6, M7.
//
// Every per-user decision runs on the target read under its row lock (§6.2):
//   visibility (canSeeUser, 404) → authority (403) → state (409 / 422).
// Refusals inside a transaction are audited DENIED after the rollback (denial.ts).
// Lifecycle and identity-provider work is delegated to UserProvisioningService, which
// owns the sagas; role grants to RoleAssignmentService.
import { Injectable } from '@nestjs/common';
import { Prisma, type User } from 'abhilekh-database';
import { ConflictError, ForbiddenError, NotVisibleError, PreconditionFailedError, UnprocessableError, ValidationError } from '../../platform/common/errors/domain-error';
import { orderBy, page, paging, type Page } from '../../platform/common/http/paging';
import { PrismaService } from '../../platform/database/prisma.service';
import { AuditService } from '../../security/audit/audit.service';
import type { Actor } from '../../security/auth/actor';
import { operationActorOf } from '../../security/auth/operation-actor';
import { canChangeAccountStatus, canManageAccount, canSeeUser, firstRefusal, type TargetSnapshot } from '../../security/authorization/admin-rules';
import { refuse, requireAllowed, withDenialAudit } from '../../security/authorization/denial';
import { departmentsWith, hasEverywhere, hasInDepartment, hasPlatform } from '../../security/authorization/permission-matrix';
import { ROLES, type RoleCode } from '../../security/authorization/roles';
import { loadTargetSnapshot } from '../../security/authorization/target-snapshot';
import { RoleAssignmentService, toAssignmentView, type RoleAssignmentView } from './role-assignment.service';
import { UserProvisioningService } from './user-provisioning.service';
import type { GrantRoleDto, ProvisionUserDto, UpdateUserDto, UserListQueryDto } from './users.dto';

const TX = { timeout: 10_000 } as const;
const SORT = { username: 'username', fullName: 'fullName', createdAt: 'createdAt' };

export interface UserDto {
  id: string; username: string; email: string; fullName: string; designation: string | null; serviceNumber: string | null;
  status: string; statusReason: string | null; primaryDepartmentId: string | null; createdAt: Date; updatedAt: Date; rowVersion: number;
  /**
   * On every response (API_DESIGN §4). True when the account's Keycloak state may be out of step:
   * the identity-provider step of THIS operation did not complete, or an earlier
   * `user.idp_sync_failed` has no later successful identity re-sync (BL-P5-01, derived from audit).
   */
  idpSyncPending: boolean;
}
export interface UserDetailDto extends UserDto {
  memberships: Array<{ id: string; departmentId: string; departmentCode: string; departmentName: string; startedAt: Date }>;
  roles: Array<{ assignmentId: string; role: string; departmentId: string | null; grantedAt: Date }>;
}

export const toUserDto = (u: User, idpSyncPending: boolean): UserDto => ({
  id: u.id, username: u.username, email: u.email, fullName: u.fullName, designation: u.designation, serviceNumber: u.serviceNumber,
  status: u.status, statusReason: u.statusReason, primaryDepartmentId: u.primaryDepartmentId, createdAt: u.createdAt, updatedAt: u.updatedAt,
  rowVersion: u.rowVersion, idpSyncPending,
});

/**
 * D-18 (AZ §6.1): a Department Admin sees only own-department data of a user. The primary
 * department is shown only when the viewer may read users in that department; otherwise null,
 * so it never reveals a membership outside the viewer's departments.
 */
export function visiblePrimaryDepartment(actor: Actor, primaryDepartmentId: string | null): string | null {
  if (primaryDepartmentId === null || hasEverywhere(actor, 'user:read')) return primaryDepartmentId;
  return hasInDepartment(actor, 'user:read', primaryDepartmentId) ? primaryDepartmentId : null;
}

@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly provisioning: UserProvisioningService,
    private readonly roles: RoleAssignmentService,
  ) {}

  // ── reads ────────────────────────────────────────────────────────────────

  async list(actor: Actor, q: UserListQueryDto): Promise<Page<UserDto>> {
    const p = paging(q);
    const and: Prisma.UserWhereInput[] = [];
    if (!hasEverywhere(actor, 'user:read')) {
      and.push({ memberships: { some: { status: 'ACTIVE', departmentId: { in: departmentsWith(actor, 'user:read') } } } });
    }
    if (q.departmentId) {
      // D-18: a DA may filter only by a department they administer. Any other id is answered like an
      // unknown department (404, audited DENIED), so the filter cannot reveal other memberships.
      if (!hasEverywhere(actor, 'user:read') && !hasInDepartment(actor, 'user:read', q.departmentId)) {
        await this.audit.recordOutsideTransaction({ action: 'user.read', outcome: 'DENIED', reasonCode: 'NOT_VISIBLE', resourceType: 'DEPARTMENT', resourceId: q.departmentId, departmentId: q.departmentId, metadata: { permission: 'user:read', departmentId: q.departmentId } });
        throw new NotVisibleError('DEPARTMENT_NOT_FOUND');
      }
      and.push({ memberships: { some: { status: 'ACTIVE', departmentId: q.departmentId } } });
    }
    if (q.status) and.push({ status: q.status });
    if (q.role) {
      // A DA filters by roles in their own departments only (D-18).
      const scope = hasEverywhere(actor, 'user:read') ? {} : { departmentId: { in: departmentsWith(actor, 'user:read') } };
      and.push({ roleAssignments: { some: { roleCode: q.role, revokedAt: null, ...scope } } });
    }
    if (q.q) and.push({ OR: [{ username: { contains: q.q, mode: 'insensitive' } }, { fullName: { contains: q.q, mode: 'insensitive' } }, { email: { contains: q.q, mode: 'insensitive' } }] });
    const where: Prisma.UserWhereInput = { AND: and };
    const [rows, total] = await this.prisma.client.$transaction([
      this.prisma.client.user.findMany({ where, orderBy: orderBy(q.sort, SORT, 'username'), take: p.take, skip: p.skip }),
      this.prisma.client.user.count({ where }),
    ]);
    const pending = await this.provisioning.idpSyncPendingFor(rows.map((u) => u.id));
    return page(rows.map((u) => this.view(actor, u, pending.has(u.id))), total, p);
  }

  /** D-18: a DA sees only the memberships and roles in departments they administer. */
  async get(actor: Actor, userId: string): Promise<UserDetailDto> {
    await this.assertVisible(actor, userId);
    const u = await this.prisma.client.user.findUnique({
      where: { id: userId },
      include: {
        memberships: { where: { status: 'ACTIVE' }, include: { department: { select: { code: true, name: true } } }, orderBy: { startedAt: 'asc' } },
        roleAssignments: { where: { revokedAt: null }, orderBy: { grantedAt: 'asc' } },
      },
    });
    if (!u) throw new NotVisibleError('USER_NOT_FOUND');
    const shown = (d: string | null) => hasEverywhere(actor, 'user:read') || (d !== null && hasInDepartment(actor, 'user:read', d));
    const pending = await this.provisioning.idpSyncPendingFor([u.id]);
    return {
      ...this.view(actor, u, pending.has(u.id)),
      memberships: u.memberships.filter((m) => shown(m.departmentId)).map((m) => ({ id: m.id, departmentId: m.departmentId, departmentCode: m.department.code, departmentName: m.department.name, startedAt: m.startedAt })),
      roles: u.roleAssignments.filter((g) => shown(g.departmentId)).map((g) => ({ assignmentId: g.id, role: g.roleCode, departmentId: g.departmentId, grantedAt: g.grantedAt })),
    };
  }

  /** Active and historical grants (D-18 filtering for a DA). */
  async listRoleAssignments(actor: Actor, userId: string): Promise<RoleAssignmentView[]> {
    await this.assertVisible(actor, userId);
    const rows = await this.prisma.client.userRoleAssignment.findMany({ where: { userId }, orderBy: [{ grantedAt: 'desc' }, { id: 'asc' }] });
    const all = hasEverywhere(actor, 'user:read');
    return rows.filter((g) => all || (g.departmentId !== null && hasInDepartment(actor, 'user:read', g.departmentId))).map(toAssignmentView);
  }

  /** The response shape for this viewer (D-18 primary department). */
  private view(actor: Actor, u: User, idpSyncPending: boolean): UserDto {
    const dto = toUserDto(u, idpSyncPending);
    return { ...dto, primaryDepartmentId: visiblePrimaryDepartment(actor, dto.primaryDepartmentId) };
  }

  /** A mutation's response: pending when this operation's IdP step failed OR an earlier failure is unresolved. */
  private async viewAfter(actor: Actor, u: User, operationPending: boolean): Promise<UserDto> {
    const earlier = (await this.provisioning.idpSyncPendingFor([u.id])).has(u.id);
    return this.view(actor, u, operationPending || earlier);
  }

  private async assertVisible(actor: Actor, userId: string): Promise<TargetSnapshot> {
    const t = await loadTargetSnapshot(this.prisma.client, userId).catch((e) => {
      if (e instanceof NotVisibleError) return null;
      throw e;
    });
    const d = t ? canSeeUser(actor, t) : { kind: 'NOT_VISIBLE' as const, reason: 'USER_NOT_FOUND' };
    if (d.kind !== 'ALLOW') {
      await this.audit.recordOutsideTransaction({ action: 'user.read', outcome: 'DENIED', reasonCode: 'NOT_VISIBLE', resourceType: 'USER', resourceId: userId, metadata: { permission: 'user:read' } });
      throw new NotVisibleError('USER_NOT_FOUND');
    }
    return t!;
  }

  // ── provisioning and lifecycle ───────────────────────────────────────────

  async provision(actor: Actor, dto: ProvisionUserDto): Promise<{ user: UserDto; pending: boolean }> {
    const departmentId = dto.departmentId ?? null;
    const roles = [...new Set(dto.roles)] as RoleCode[];
    const r = await this.provisioning.provision(
      { username: dto.username, email: dto.email, fullName: dto.fullName, designation: dto.designation, serviceNumber: dto.serviceNumber },
      operationActorOf(actor), { departmentId, roles, actor },
    );
    return { user: await this.viewAfter(actor, r.user, r.pending), pending: r.pending };
  }

  async retry(actor: Actor, userId: string): Promise<{ user: UserDto; pending: boolean }> {
    const r = await this.provisioning.retry(userId, operationActorOf(actor), (t) => firstRefusal(canSeeUser(actor, t), canManageAccount(actor, t)));
    return { user: await this.viewAfter(actor, r.user, r.pending), pending: r.pending };
  }

  async deactivate(actor: Actor, userId: string, reason: string) {
    const r = await this.provisioning.deactivate(userId, reason, operationActorOf(actor), (t) => canChangeAccountStatus(actor, t, 'DEACTIVATED'));
    return { ...(await this.viewAfter(actor, r.user, r.idpSyncPending)), membershipsEnded: r.membershipsEnded, rolesRevoked: r.rolesRevoked };
  }

  async activate(actor: Actor, userId: string, reason: string): Promise<UserDto> {
    const r = await this.provisioning.activate(userId, reason, operationActorOf(actor), (t) => canChangeAccountStatus(actor, t, 'ACTIVE'));
    return this.viewAfter(actor, r.user, r.idpSyncPending);
  }

  async credentialReset(actor: Actor, userId: string): Promise<void> {
    const by = operationActorOf(actor);
    await this.provisioning.checkPolicy(userId, (t) => firstRefusal(canSeeUser(actor, t), canManageAccount(actor, t)), { action: 'user.credential_reset', actor: by, resourceType: 'USER', resourceId: userId });
    const u = await this.prisma.client.user.findUniqueOrThrow({ where: { id: userId } });
    await this.provisioning.sendCredentialReset(u, by);
  }

  async identitySync(actor: Actor, userId: string): Promise<UserDto> {
    const by = operationActorOf(actor);
    await this.provisioning.checkPolicy(userId, (t) => firstRefusal(canSeeUser(actor, t), canManageAccount(actor, t)), { action: 'user.idp_sync', actor: by, resourceType: 'USER', resourceId: userId });
    const u = await this.prisma.client.user.findUniqueOrThrow({ where: { id: userId } });
    await this.provisioning.resyncIdentity(u, by);
    return this.viewAfter(actor, u, false); // the SUCCESS row just written clears earlier failures
  }

  // ── profile update (P-14, D-20) ──────────────────────────────────────────

  async update(actor: Actor, userId: string, dto: UpdateUserDto, expectedVersion: number): Promise<UserDto> {
    const fields = Object.keys(dto).filter((k) => (dto as Record<string, unknown>)[k] !== undefined).sort();
    const denial = { action: 'user.update' as const, resourceType: 'USER', resourceId: userId, metadata: { fields } };
    const email = dto.email?.trim().toLowerCase();
    let updated: User;
    let emailChanged = false;
    try {
      ({ updated, emailChanged } = await withDenialAudit(this.audit, () => this.prisma.client.$transaction(async (tx) => {
        await this.provisioning.lock(tx, userId);
        const t = await loadTargetSnapshot(tx, userId);
        requireAllowed(firstRefusal(canSeeUser(actor, t), canManageAccount(actor, t)), denial);
        if (dto.primaryDepartmentId !== undefined && !hasPlatform(actor, 'user:set-primary-department')) {
          refuse(new ForbiddenError('PERMISSION_DENIED', 'Only a Super Admin sets another user\'s primary department (D-20).'), denial);
        }
        const before = await tx.user.findUniqueOrThrow({ where: { id: userId } });
        if (before.rowVersion !== expectedVersion) throw new PreconditionFailedError();
        if (dto.primaryDepartmentId && !t.activeMembershipDepartmentIds.includes(dto.primaryDepartmentId)) {
          refuse(new UnprocessableError('NOT_A_MEMBER', 'The primary department must be one of the user\'s ACTIVE memberships.'), denial);
        }
        const data: Prisma.UserUncheckedUpdateInput = { rowVersion: { increment: 1 } };
        if (dto.fullName !== undefined) data.fullName = dto.fullName.trim();
        if (dto.designation !== undefined) data.designation = dto.designation?.trim() || null;
        if (dto.serviceNumber !== undefined) data.serviceNumber = dto.serviceNumber?.trim() || null;
        if (email !== undefined) data.email = email;
        if (dto.primaryDepartmentId !== undefined) data.primaryDepartmentId = dto.primaryDepartmentId;
        const u = await tx.user.update({ where: { id: userId }, data });
        await this.audit.record(tx, {
          action: 'user.update', outcome: 'SUCCESS', resourceType: 'USER', resourceId: userId,
          metadata: {
            fields,
            ...(dto.primaryDepartmentId !== undefined ? { primaryDepartmentBefore: before.primaryDepartmentId, primaryDepartmentAfter: u.primaryDepartmentId } : {}),
          },
        });
        return { updated: u, emailChanged: email !== undefined && email !== before.email };
      }, TX)));
    } catch (err) {
      throw await this.uniqueConflict(err, email, dto.serviceNumber ?? undefined);
    }
    const idpSyncPending = emailChanged ? !(await this.provisioning.pushEmail(updated, operationActorOf(actor))) : false;
    return this.viewAfter(actor, updated, idpSyncPending);
  }

  private async uniqueConflict(err: unknown, email: string | undefined, serviceNumber: string | undefined): Promise<unknown> {
    if (!(err instanceof Prisma.PrismaClientKnownRequestError) || err.code !== 'P2002') return err;
    if (email && await this.prisma.client.user.findUnique({ where: { email }, select: { id: true } })) return new ConflictError('EMAIL_TAKEN', 'This email address is already in use.');
    if (serviceNumber) return new ConflictError('SERVICE_NUMBER_TAKEN', 'This service number is already in use.');
    return err;
  }

  // ── roles ────────────────────────────────────────────────────────────────

  grant(actor: Actor, userId: string, dto: GrantRoleDto): Promise<RoleAssignmentView> {
    const departmentId = dto.departmentId ?? null;
    if ((ROLES[dto.role] === 'DEPARTMENT') !== (departmentId !== null)) {
      throw new ValidationError([{ field: 'departmentId', code: ROLES[dto.role] === 'DEPARTMENT' ? 'REQUIRED' : 'MUST_BE_NULL', message: ROLES[dto.role] === 'DEPARTMENT' ? 'required for a department role' : 'must be null for a platform role' }]);
    }
    return this.roles.grant(actor, userId, dto.role, departmentId, (t) => canSeeUser(actor, t));
  }

  revoke(actor: Actor, userId: string, assignmentId: string, reason: string): Promise<RoleAssignmentView> {
    return this.roles.revoke(actor, userId, assignmentId, reason, (t) => canSeeUser(actor, t));
  }
}
