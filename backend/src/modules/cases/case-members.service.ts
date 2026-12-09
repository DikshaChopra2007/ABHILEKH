// Case membership and case history (Phase 7 M3; API_DESIGN §7 history, §8; CASE-009…011,
// CASE-014; AUTHORIZATION_DESIGN §6.2 rule 1, §6.3, §7.1; Phase 7 M1 design §4.2, §5, §7).
//
// Check order (M1 design §5; never reordered), with the member-specific steps in place:
//   401 → 403 guard → 404 CASE_NOT_FOUND → 403 CASE_ROLE_FORBIDDEN → 404 CASE_MEMBER_NOT_FOUND
//   → 403 SELF_MODIFICATION_FORBIDDEN → 409 DEPARTMENT_INACTIVE (C-9, U-1; an INACTIVE
//   via-department, D-3) → 409 state (CASE_READ_ONLY, CANNOT_REMOVE_LEAD,
//   CASE_MEMBER_ALREADY_ACTIVE) → 422 USER_NOT_ELIGIBLE.
//
// Every mutation is ONE transaction (M1 design §7.3). Lock order: case FOR UPDATE (F-1) →
// owning department → via-department → user → membership → role rows (FOR SHARE) → the
// case_members rows. Locking the case first serializes every membership change of one case,
// so two concurrent adds of the same user give one 201 and one 409 (T-CASE-08). The
// eligibility of the TARGET user is re-checked here under those locks, the same rule as
// G-6 (§6.3, Δ7), so the guard is never the one to refuse.
//
// Audit: one SUCCESS row per change (case.member_add / member_role_change / member_remove /
// lead_assign) in the same transaction as the business rows and the case_events row. Refusals
// are audited once, afterwards (withDenialAudit); refused READS (members, eligible members,
// history) are audited as case.read DENIED naming the permission. Unaudited, as in Phase 6:
// repeat conflicts (CASE_MEMBER_ALREADY_ACTIVE) and an unknown member id (404).
import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from 'abhilekh-database';
import { DomainError, ConflictError, ForbiddenError, NotVisibleError } from '../../platform/common/errors/domain-error';
import { RequestContext } from '../../platform/common/context/request-context';
import { signCursor, verifyCursor, InvalidCursorError } from '../../platform/common/http/cursor';
import { paging, type Page } from '../../platform/common/http/paging';
import { sameId } from '../../platform/common/validation/uuid';
import { APP_CONFIG } from '../../platform/config/config.module';
import type { AppConfig } from '../../platform/config/app-config';
import { PrismaService } from '../../platform/database/prisma.service';
import { AuditService } from '../../security/audit/audit.service';
import type { Actor } from '../../security/auth/actor';
import { CASE_ROLE_ELIGIBILITY, type CaseRole } from '../../security/authorization/case-role-matrix';
import { errorFor } from '../../security/authorization/decision';
import { refuse, withDenialAudit, type DenialEvent } from '../../security/authorization/denial';
import type { Permission } from '../../security/authorization/permissions';
import { caseAccess, decideCase, type CaseAccess } from './case-policy';
import type { AddMemberDto, AssignLeadDto, ChangeMemberDto, EligibleMembersQueryDto, HistoryQueryDto, RemoveMemberDto } from './case-members.dto';
import type { CaseStatusValue } from './cases.dto';

const TX = { timeout: 10_000 } as const;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

type Person = { userId: string; fullName: string };
type AuditAction = 'case.member_add' | 'case.member_role_change' | 'case.member_remove' | 'case.lead_assign';

export interface CaseMemberView {
  id: string;
  user: { id: string; username: string; fullName: string; designation: string | null };
  caseRole: CaseRole;
  viaDepartment: { id: string; code: string };
  responsibility: string | null;
  assignedAt: Date;
  assignedBy: Person;
  removedAt: Date | null;
  removedBy: Person | null;
  removalReason: string | null;
  /** REMOVED | ROLE_CHANGED | LEAD_CHANGED for a closed row (Δ2). */
  endCause: string | null;
  /** The row grants something right now (§6.3: eligibility re-checked through the stored via-department). */
  effective: boolean;
}

export interface EligibleMemberView {
  user: { id: string; username: string; fullName: string; designation: string | null };
  viaDepartment: { id: string; code: string; name: string };
  /** The user's current open case role on this case, if any (a POST /members would be 409). */
  currentCaseRole: CaseRole | null;
}

export interface CaseEventView {
  id: string; eventType: string; occurredAt: Date; actor: Person | null; summary: string;
  details: Prisma.JsonValue | null; relatedDocumentId: string | null; relatedUserId: string | null;
}

export interface LeadChangeView { lead: CaseMemberView; previousLead: CaseMemberView | null }

const MEMBER_SELECT = {
  id: true, caseRole: true, responsibility: true, assignedAt: true, removedAt: true, removalReason: true, endCause: true,
  user: { select: { id: true, username: true, fullName: true, designation: true } },
  viaDepartment: { select: { id: true, code: true } },
  assignedBy: { select: { id: true, fullName: true } },
  removedBy: { select: { id: true, fullName: true } },
} satisfies Prisma.CaseMemberSelect;
type MemberRow = Prisma.CaseMemberGetPayload<{ select: typeof MEMBER_SELECT }>;

const toMemberView = (m: MemberRow, effective: boolean): CaseMemberView => ({
  id: m.id, user: m.user, caseRole: m.caseRole, viaDepartment: m.viaDepartment, responsibility: m.responsibility,
  assignedAt: m.assignedAt, assignedBy: { userId: m.assignedBy.id, fullName: m.assignedBy.fullName },
  removedAt: m.removedAt, removedBy: m.removedBy ? { userId: m.removedBy.id, fullName: m.removedBy.fullName } : null,
  removalReason: m.removalReason, endCause: m.endCause, effective: m.removedAt === null && effective,
});

interface LockedCase { id: string; owning_department_id: string; status: CaseStatusValue; is_archived: boolean; reference_number: string }
interface OpenMember { id: string; user_id: string; case_role: CaseRole; via_department_id: string; responsibility: string | null; removed_at: Date | null }

type Ineligibility = 'INACTIVE_USER' | 'ROLE_NOT_HELD' | 'CROSS_DEPARTMENT_NOT_ALLOWED';

/** 422 USER_NOT_ELIGIBLE; the reason code travels in `errors[0].code` (API_DESIGN §8). */
export class UserNotEligibleError extends DomainError {
  constructor(readonly reason: Ineligibility, field: string) {
    super('USER_NOT_ELIGIBLE', 422, 'Unprocessable', 'The user is not eligible for this case role.', [
      { field, code: reason, message: reason === 'INACTIVE_USER' ? 'the user is not active'
        : reason === 'CROSS_DEPARTMENT_NOT_ALLOWED' ? 'this case role cannot be held through another department'
        : 'the user holds no role eligible for this case role in that department' },
    ]);
  }
}

const departmentInactive = () => new ConflictError('DEPARTMENT_INACTIVE', 'The department is inactive.');
const readOnly = () => new ConflictError('CASE_READ_ONLY', 'The case is closed or archived and cannot be changed.');
const selfModification = () => new ForbiddenError('SELF_MODIFICATION_FORBIDDEN', 'You cannot change your own case membership.');
const alreadyActive = () => new ConflictError('CASE_MEMBER_ALREADY_ACTIVE', 'The user is already an active member of this case.');
const memberNotFound = () => new NotVisibleError('CASE_MEMBER_NOT_FOUND');

/** A unique violation can only come from a race the case lock already prevents; it still means "already active". */
function uniqueAsConflict(err: unknown): unknown {
  if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') return alreadyActive();
  if (/23505|unique constraint/i.test((err as { message?: string })?.message ?? '')) return alreadyActive();
  return err;
}

@Injectable()
export class CaseMembersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  // ================================================================== reads

  /** GET /cases/{id}/members (case.member:read). */
  async list(actor: Actor, caseId: string, includeRemoved: boolean): Promise<{ data: CaseMemberView[] }> {
    await this.authorizeRead(actor, caseId, 'case.member:read');
    const rows = await this.prisma.client.caseMember.findMany({
      where: { caseId, ...(includeRemoved ? {} : { removedAt: null }) },
      select: MEMBER_SELECT, orderBy: [{ assignedAt: 'asc' }, { id: 'asc' }],
    });
    const effective = await this.effectiveMemberIds(caseId);
    return { data: rows.map((r) => toMemberView(r, effective.has(r.id))) };
  }

  /**
   * GET /cases/{id}/eligible-members (case.member:manage; Workflow C): users who could be
   * assigned `caseRole` now, one row per (user, ACTIVE via-department) pairing, same rule as
   * G-6. The caller is left out (rule 1). Never returns e-mail addresses.
   */
  async eligible(actor: Actor, caseId: string, q: EligibleMembersQueryDto): Promise<Page<EligibleMemberView>> {
    const c = await this.authorizeRead(actor, caseId, 'case.member:manage');
    const p = paging(q);
    // F-5: q is required and already trimmed by the DTO (2–100); there is no unfiltered listing.
    const like = '%' + likeLiteral(q.q) + '%';
    const search = Prisma.sql`AND (u.username ILIKE ${like} OR u.full_name ILIKE ${like} OR u.designation ILIKE ${like})`;
    const from = Prisma.sql`
      FROM users u
      JOIN department_memberships m ON m.user_id = u.id AND m.status = 'ACTIVE'
      JOIN departments d ON d.id = m.department_id AND d.status = 'ACTIVE'
     WHERE u.status = 'ACTIVE' AND u.id <> ${actor.userId}::uuid
       AND EXISTS (SELECT 1 FROM user_role_assignments a
                    WHERE a.user_id = u.id AND a.department_id = d.id AND a.revoked_at IS NULL
                      AND case_role_eligible(${q.caseRole}::case_role, a.role_code::text, d.id = ${c.owningDepartmentId}::uuid))
       ${search}`;
    const [rows, count] = await Promise.all([
      this.prisma.client.$queryRaw<Array<{ id: string; username: string; full_name: string; designation: string | null; dept_id: string; dept_code: string; dept_name: string; current_role: CaseRole | null }>>`
        SELECT u.id, u.username, u.full_name, u.designation, d.id AS dept_id, d.code AS dept_code, d.name AS dept_name,
               (SELECT cm.case_role::text FROM case_members cm
                 WHERE cm.case_id = ${caseId}::uuid AND cm.user_id = u.id AND cm.removed_at IS NULL) AS current_role
        ${from}
        ORDER BY (d.id = ${c.owningDepartmentId}::uuid) DESC, u.full_name, u.id, d.code
        LIMIT ${p.take} OFFSET ${p.skip}`,
      this.prisma.client.$queryRaw<Array<{ n: bigint }>>`SELECT count(*) AS n ${from}`,
    ]);
    return {
      data: rows.map((r) => ({
        user: { id: r.id, username: r.username, fullName: r.full_name, designation: r.designation },
        viaDepartment: { id: r.dept_id, code: r.dept_code, name: r.dept_name },
        currentCaseRole: r.current_role,
      })),
      page: { limit: p.limit, offset: p.offset, total: Number(count[0]?.n ?? 0) },
    };
  }

  /** GET /cases/{id}/history (case.history:read): newest first, keyset on id, HMAC-signed cursor. */
  async history(actor: Actor, caseId: string, q: HistoryQueryDto): Promise<{ data: CaseEventView[]; page: { limit: number; nextCursor: string | null } }> {
    await this.authorizeRead(actor, caseId, 'case.history:read');
    const limit = q.limit ?? 50;
    const scope = `case-history:${caseId}`;
    let before: bigint | undefined;
    if (q.cursor !== undefined) {
      const pos = verifyCursor(this.config.cursor.signingKey, scope, q.cursor);
      if (typeof pos.id !== 'string' || !/^\d{1,19}$/.test(pos.id)) throw new InvalidCursorError();
      before = BigInt(pos.id);
    }
    const occurredAt = timeRange(q.from, q.to);
    const rows = await this.prisma.client.caseEvent.findMany({
      where: {
        caseId,
        ...(q.eventType?.length ? { eventType: { in: q.eventType } } : {}),
        ...(occurredAt ? { occurredAt } : {}),
        ...(before !== undefined ? { id: { lt: before } } : {}),
      },
      select: {
        id: true, eventType: true, occurredAt: true, summary: true, details: true, relatedUserId: true,
        actor: { select: { id: true, fullName: true } },
      },
      orderBy: { id: 'desc' },
      take: limit + 1,
    });
    const more = rows.length > limit;
    const pageRows = more ? rows.slice(0, limit) : rows;
    return {
      data: pageRows.map((e) => ({
        id: e.id.toString(), eventType: e.eventType, occurredAt: e.occurredAt,
        actor: e.actor ? { userId: e.actor.id, fullName: e.actor.fullName } : null,
        summary: e.summary, details: e.details ?? null,
        relatedDocumentId: null, // documents arrive in Phase 8 (Δ3)
        relatedUserId: e.relatedUserId,
      })),
      page: { limit, nextCursor: more ? signCursor(this.config.cursor.signingKey, scope, { id: pageRows[pageRows.length - 1].id.toString() }) : null },
    };
  }

  // ================================================================== add

  /** POST /cases/{id}/members (case.member:manage). Not LEAD_INVESTIGATOR (DTO: 400). */
  async add(actor: Actor, caseId: string, dto: AddMemberDto): Promise<CaseMemberView> {
    const permission: Permission = 'case.member:manage';
    const memberId = await this.mutate(actor, caseId, permission, 'case.member_add', async (tx, c, denial) => {
      if (sameId(dto.userId, actor.userId)) refuse(selfModification(), denial); // rule 1 (case-insensitive: remediation F-1)
      if (c.status === 'CLOSED' || c.is_archived) refuse(readOnly(), denial); // Q-04, Q-32
      const open = await tx.caseMember.findFirst({ where: { caseId, userId: dto.userId, removedAt: null }, select: { id: true } });
      if (open) throw alreadyActive(); // unaudited repeat conflict
      await this.requireEligible(tx, dto.userId, dto.caseRole, dto.viaDepartmentId, c.owning_department_id, 'userId', denial);

      const responsibility = dto.responsibility?.trim() || null;
      const created = await tx.caseMember.create({
        data: { caseId, userId: dto.userId, caseRole: dto.caseRole, viaDepartmentId: dto.viaDepartmentId, responsibility, assignedById: actor.userId },
        select: { id: true, user: { select: { fullName: true } } },
      });
      const crossDepartment = dto.viaDepartmentId !== c.owning_department_id;
      await this.event(tx, actor, caseId, 'MEMBER_ADDED', dto.userId, `${created.user.fullName} added as ${dto.caseRole}`, {
        memberId: created.id, userId: dto.userId, caseRole: dto.caseRole, viaDepartmentId: dto.viaDepartmentId, crossDepartment, responsibility,
      });
      await this.audit.record(tx, {
        action: 'case.member_add', outcome: 'SUCCESS', resourceType: 'CASE', resourceId: caseId, caseId, departmentId: c.owning_department_id,
        metadata: { memberId: created.id, userId: dto.userId, caseRole: dto.caseRole, viaDepartmentId: dto.viaDepartmentId, crossDepartment },
      });
      return created.id;
    }, { userId: dto.userId, viaDepartmentId: dto.viaDepartmentId }); // F-6: refusals name the intended member
    return this.memberView(caseId, memberId);
  }

  // ================================================================== change role / responsibility

  /**
   * PATCH /cases/{id}/members/{memberId} (case.member:manage): closes the row (ROLE_CHANGED)
   * and inserts a new one; returns the new row. Nothing to change → the row as it is, no write.
   * The lead's row is refused (the lead changes only through POST /lead, M1 design §4.2).
   */
  async change(actor: Actor, caseId: string, memberId: string, dto: ChangeMemberDto): Promise<CaseMemberView> {
    const permission: Permission = 'case.member:manage';
    const resultId = await this.mutate(actor, caseId, permission, 'case.member_role_change', async (tx, c, denial) => {
      const row = await this.openMember(tx, caseId, memberId);
      if (sameId(row.user_id, actor.userId)) refuse(selfModification(), denial); // rule 1; also "a lead cannot change their own case role"
      if (c.status === 'CLOSED' || c.is_archived) refuse(readOnly(), denial);
      if (row.case_role === 'LEAD_INVESTIGATOR') {
        refuse(new ConflictError('CANNOT_REMOVE_LEAD', 'The Lead Investigator changes only through POST /cases/{caseId}/lead.'), denial);
      }
      const caseRole = dto.caseRole ?? row.case_role;
      const responsibility = dto.responsibility === undefined ? row.responsibility : dto.responsibility?.trim() || null;
      if (caseRole === row.case_role && responsibility === row.responsibility) return row.id; // no change, no rows

      await this.requireEligible(tx, row.user_id, caseRole, row.via_department_id, c.owning_department_id, 'caseRole', denial);
      await tx.caseMember.update({ where: { id: row.id }, data: { removedById: actor.userId, endCause: 'ROLE_CHANGED' } });
      const created = await tx.caseMember.create({
        data: { caseId, userId: row.user_id, caseRole, viaDepartmentId: row.via_department_id, responsibility, assignedById: actor.userId },
        select: { id: true, user: { select: { fullName: true } } },
      });
      const responsibilityChanged = responsibility !== row.responsibility;
      await this.event(tx, actor, caseId, 'MEMBER_ROLE_CHANGED', row.user_id,
        caseRole === row.case_role ? `${created.user.fullName}: responsibility changed` : `${created.user.fullName}: ${row.case_role} → ${caseRole}`, {
          memberIdBefore: row.id, memberIdAfter: created.id, userId: row.user_id, caseRoleBefore: row.case_role, caseRoleAfter: caseRole,
          responsibilityBefore: row.responsibility, responsibilityAfter: responsibility,
        });
      await this.audit.record(tx, {
        action: 'case.member_role_change', outcome: 'SUCCESS', resourceType: 'CASE', resourceId: caseId, caseId, departmentId: c.owning_department_id,
        metadata: { memberIdBefore: row.id, memberIdAfter: created.id, userId: row.user_id, caseRoleBefore: row.case_role, caseRoleAfter: caseRole, responsibilityChanged },
      });
      return created.id;
    });
    return this.memberView(caseId, resultId);
  }

  // ================================================================== remove

  /**
   * POST /cases/{id}/members/{memberId}/remove (case.member:manage). Permitted on CLOSED and
   * archived cases (Q-32: it reduces access); never the lead (409 CANNOT_REMOVE_LEAD).
   * Phase 8: removing a RESTRICTED_VIEWER also revokes their document grants (no grants yet).
   */
  async remove(actor: Actor, caseId: string, memberId: string, dto: RemoveMemberDto): Promise<void> {
    const permission: Permission = 'case.member:manage';
    await this.mutate(actor, caseId, permission, 'case.member_remove', async (tx, c, denial) => {
      const row = await this.openMember(tx, caseId, memberId);
      if (sameId(row.user_id, actor.userId)) refuse(selfModification(), denial); // rule 1
      if (row.case_role === 'LEAD_INVESTIGATOR') refuse(new ConflictError('CANNOT_REMOVE_LEAD', 'The Lead Investigator cannot be removed; assign a new lead first.'), denial);
      const reason = dto.reason.trim();
      const closed = await tx.caseMember.update({
        where: { id: row.id }, data: { removedById: actor.userId, removalReason: reason, endCause: 'REMOVED' },
        select: { user: { select: { fullName: true } } },
      });
      await this.event(tx, actor, caseId, 'MEMBER_REMOVED', row.user_id, `${closed.user.fullName} removed (${row.case_role})`, {
        memberId: row.id, userId: row.user_id, caseRole: row.case_role, reason,
      });
      await this.audit.record(tx, {
        action: 'case.member_remove', outcome: 'SUCCESS', resourceType: 'CASE', resourceId: caseId, caseId, departmentId: c.owning_department_id,
        metadata: { memberId: row.id, userId: row.user_id, caseRole: row.case_role, reason },
      });
      return row.id;
    });
  }

  // ================================================================== lead swap

  /**
   * POST /cases/{id}/lead (case.lead:assign: the DA of the owning department). One transaction
   * (M1 design §4.2): close the old lead row (LEAD_CHANGED); close the new lead's open row if
   * any (LEAD_CHANGED); insert the new LEAD row (via = owning department); for
   * previousLeadNewRole = INVESTIGATOR insert that row for the old lead (422 when no longer
   * eligible: choose REMOVE). The partial unique index and G-7 keep exactly one lead.
   */
  async assignLead(actor: Actor, caseId: string, dto: AssignLeadDto): Promise<LeadChangeView> {
    const permission: Permission = 'case.lead:assign';
    const { leadRowId, previousLeadRowId } = await this.mutate(actor, caseId, permission, 'case.lead_assign', async (tx, c, denial) => {
      const lead = await tx.$queryRaw<OpenMember[]>`
        SELECT id, user_id, case_role::text AS case_role, via_department_id, responsibility, removed_at
          FROM case_members WHERE case_id = ${caseId}::uuid AND case_role = 'LEAD_INVESTIGATOR' AND removed_at IS NULL`;
      const old = lead[0];
      if (!old) throw new Error('case without an open lead row (G-7 violated)'); // cannot happen: G-7
      if (sameId(dto.newLeadUserId, actor.userId) || sameId(old.user_id, actor.userId)) refuse(selfModification(), denial); // rule 1 (remediation F-1)
      if (c.status === 'CLOSED' || c.is_archived) refuse(readOnly(), denial);
      if (sameId(dto.newLeadUserId, old.user_id)) throw new ConflictError('CASE_MEMBER_ALREADY_ACTIVE', 'The user is already the Lead Investigator.'); // unaudited repeat
      // Same-department role (§6.3): a via-department other than the owning one → CROSS_DEPARTMENT_NOT_ALLOWED.
      await this.requireEligible(tx, dto.newLeadUserId, 'LEAD_INVESTIGATOR', dto.viaDepartmentId, c.owning_department_id, 'newLeadUserId', denial);
      if (dto.previousLeadNewRole === 'INVESTIGATOR') {
        await this.requireEligible(tx, old.user_id, 'INVESTIGATOR', old.via_department_id, c.owning_department_id, 'previousLeadNewRole', denial);
      }
      const reason = dto.reason.trim();
      let previousLeadRowId: string | null = null;
      const newOpen = await tx.caseMember.findFirst({ where: { caseId, userId: dto.newLeadUserId, removedAt: null }, select: { id: true, caseRole: true } });

      await tx.caseMember.update({ where: { id: old.id }, data: { removedById: actor.userId, removalReason: reason, endCause: 'LEAD_CHANGED' } });
      if (newOpen) await tx.caseMember.update({ where: { id: newOpen.id }, data: { removedById: actor.userId, removalReason: reason, endCause: 'LEAD_CHANGED' } });
      const created = await tx.caseMember.create({
        data: { caseId, userId: dto.newLeadUserId, caseRole: 'LEAD_INVESTIGATOR', viaDepartmentId: dto.viaDepartmentId, assignedById: actor.userId },
        select: { id: true, user: { select: { fullName: true } } },
      });
      if (dto.previousLeadNewRole === 'INVESTIGATOR') {
        const inv = await tx.caseMember.create({
          data: { caseId, userId: old.user_id, caseRole: 'INVESTIGATOR', viaDepartmentId: old.via_department_id, assignedById: actor.userId },
          select: { id: true },
        });
        previousLeadRowId = inv.id;
      }
      const previousLeadOutcome = dto.previousLeadNewRole === 'INVESTIGATOR' ? 'INVESTIGATOR' : 'REMOVED';
      await this.event(tx, actor, caseId, 'LEAD_CHANGED', dto.newLeadUserId, `${created.user.fullName} is now the Lead Investigator`, {
        previousLeadUserId: old.user_id, newLeadUserId: dto.newLeadUserId, previousLeadOutcome, viaDepartmentId: dto.viaDepartmentId, reason,
        previousLeadMemberId: old.id, newLeadMemberId: created.id, previousLeadNewMemberId: previousLeadRowId,
        newLeadPreviousMemberId: newOpen?.id ?? null, newLeadPreviousCaseRole: newOpen?.caseRole ?? null,
      });
      await this.audit.record(tx, {
        action: 'case.lead_assign', outcome: 'SUCCESS', resourceType: 'CASE', resourceId: caseId, caseId, departmentId: c.owning_department_id,
        metadata: { previousLeadUserId: old.user_id, newLeadUserId: dto.newLeadUserId, previousLeadOutcome, viaDepartmentId: dto.viaDepartmentId, reason },
      });
      return { leadRowId: created.id, previousLeadRowId };
    }, { newLeadUserId: dto.newLeadUserId, viaDepartmentId: dto.viaDepartmentId }); // F-6: refusals name the intended lead
    const effective = await this.effectiveMemberIds(caseId);
    const rows = await this.prisma.client.caseMember.findMany({ where: { id: { in: [leadRowId, ...(previousLeadRowId ? [previousLeadRowId] : [])] } }, select: MEMBER_SELECT });
    const view = (id: string) => toMemberView(rows.find((r) => r.id === id)!, effective.has(id));
    return { lead: view(leadRowId), previousLead: previousLeadRowId ? view(previousLeadRowId) : null };
  }

  // ================================================================== helpers

  /**
   * Steps 3–5 for a refused-or-allowed read: 404 (missing or invisible), 403 case role,
   * 409 (U-1). Refusals are audited as case.read DENIED naming the permission.
   */
  private async authorizeRead(actor: Actor, caseId: string, permission: Permission): Promise<{ owningDepartmentId: string; access: CaseAccess }> {
    return withDenialAudit(this.audit, async () => {
      const c = await this.prisma.client.case.findUnique({ where: { id: caseId }, select: { owningDepartmentId: true } });
      const denial: DenialEvent = { action: 'case.read', resourceType: 'CASE', resourceId: caseId, caseId, metadata: { permission } };
      if (!c) refuse(new NotVisibleError('CASE_NOT_FOUND'), denial, 'CASE_NOT_FOUND');
      const access = await this.accessTo(this.prisma.client, actor, caseId, c.owningDepartmentId);
      const d = decideCase(access, permission);
      if (d.kind !== 'ALLOW') {
        refuse(errorFor(d), access.visible ? { ...denial, departmentId: c.owningDepartmentId } : denial, d.kind === 'NOT_VISIBLE' ? 'NOT_CASE_MEMBER' : d.reason);
      }
      return { owningDepartmentId: c.owningDepartmentId, access };
    });
  }

  /**
   * The common mutation frame: one transaction; case FOR UPDATE, owning department FOR SHARE,
   * CasePolicy (404 / 403 / 409 U-1), C-9 (409 DEPARTMENT_INACTIVE); then `body`, which does
   * the member-specific checks (state: not for removal, Q-32), the writes, the event and the audit row.
   * `target` (remediation F-6): the canonical ids the request names (allow-listed keys of `action`),
   * recorded on every DENIED row of the request, as Phase 6 records the target user on its refusals.
   */
  private async mutate<T>(
    actor: Actor, caseId: string, permission: Permission, action: AuditAction,
    body: (tx: Prisma.TransactionClient, c: LockedCase, denial: DenialEvent) => Promise<T>,
    target: Record<string, string> = {},
  ): Promise<T> {
    try {
      return await withDenialAudit(this.audit, () => this.prisma.client.$transaction(async (tx) => {
        const locked = await tx.$queryRaw<LockedCase[]>`
          SELECT id, owning_department_id, status::text AS status, is_archived, reference_number FROM cases WHERE id = ${caseId}::uuid FOR UPDATE`;
        const c = locked[0];
        const denial: DenialEvent = { action, resourceType: 'CASE', resourceId: caseId, caseId, metadata: { ...target, permission } };
        if (!c) refuse(new NotVisibleError('CASE_NOT_FOUND'), denial, 'CASE_NOT_FOUND');
        const dept = await tx.$queryRaw<Array<{ status: string }>>`SELECT status::text AS status FROM departments WHERE id = ${c.owning_department_id}::uuid FOR SHARE`;
        const access = await this.accessTo(tx, actor, caseId, c.owning_department_id);
        const d = decideCase(access, permission);
        if (d.kind !== 'ALLOW') refuse(errorFor(d), access.visible ? { ...denial, departmentId: c.owning_department_id } : denial, d.kind === 'NOT_VISIBLE' ? 'NOT_CASE_MEMBER' : d.reason);
        const visibleDenial: DenialEvent = { ...denial, departmentId: c.owning_department_id };
        if (dept[0]?.status !== 'ACTIVE') refuse(departmentInactive(), visibleDenial); // C-9: every member change
        return body(tx, c, visibleDenial);
      }, TX));
    } catch (err) {
      throw uniqueAsConflict(err);
    }
  }

  private async accessTo(db: Prisma.TransactionClient, actor: Actor, caseId: string, owningDepartmentId: string): Promise<CaseAccess> {
    const m = await db.caseMember.findFirst({ where: { caseId, userId: actor.userId, removedAt: null }, select: { caseRole: true, viaDepartmentId: true } });
    return caseAccess(actor, { owningDepartmentId, membership: m });
  }

  /** The open row `memberId` of THIS case, or 404 (unknown id, another case's row, or a closed row). */
  private async openMember(tx: Prisma.TransactionClient, caseId: string, memberId: string): Promise<OpenMember> {
    const rows = await tx.$queryRaw<OpenMember[]>`
      SELECT id, user_id, case_role::text AS case_role, via_department_id, responsibility, removed_at
        FROM case_members WHERE id = ${memberId}::uuid AND case_id = ${caseId}::uuid`;
    if (!rows[0] || rows[0].removed_at !== null) throw memberNotFound();
    return rows[0];
  }

  /**
   * Eligibility of the TARGET user for a NEW row (§6.3, D-3, Δ7: the G-6 rule), under locks:
   * via-department → user → membership → roles, FOR SHARE until commit. An INACTIVE
   * via-department → 409 DEPARTMENT_INACTIVE (D-3, D-17); otherwise 422 USER_NOT_ELIGIBLE with
   * INACTIVE_USER / CROSS_DEPARTMENT_NOT_ALLOWED / ROLE_NOT_HELD (an unknown user or department
   * answers ROLE_NOT_HELD, so ids cannot be probed). Refusals are audited (reason = the code).
   */
  private async requireEligible(
    tx: Prisma.TransactionClient, userId: string, caseRole: CaseRole, viaDepartmentId: string, owningDepartmentId: string,
    field: string, denial: DenialEvent,
  ): Promise<void> {
    function no(reason: Ineligibility): never {
      refuse(new UserNotEligibleError(reason, field), denial, reason);
    }
    const via = await tx.$queryRaw<Array<{ status: string }>>`SELECT status::text AS status FROM departments WHERE id = ${viaDepartmentId}::uuid FOR SHARE`;
    const user = await tx.$queryRaw<Array<{ status: string }>>`SELECT status::text AS status FROM users WHERE id = ${userId}::uuid FOR SHARE`;
    if (!user[0]) no('ROLE_NOT_HELD');
    if (user[0].status !== 'ACTIVE') no('INACTIVE_USER');
    if (!via[0]) no('ROLE_NOT_HELD');
    if (via[0].status !== 'ACTIVE') refuse(departmentInactive(), denial);
    const membership = await tx.$queryRaw<Array<{ ok: number }>>`
      SELECT 1 AS ok FROM department_memberships
       WHERE user_id = ${userId}::uuid AND department_id = ${viaDepartmentId}::uuid AND status = 'ACTIVE' FOR SHARE`;
    if (!membership.length) no('ROLE_NOT_HELD');
    const roles = await tx.$queryRaw<Array<{ role_code: string }>>`
      SELECT role_code::text AS role_code FROM user_role_assignments
       WHERE user_id = ${userId}::uuid AND department_id = ${viaDepartmentId}::uuid AND revoked_at IS NULL FOR SHARE`;
    const held = new Set(roles.map((r) => r.role_code));
    const matching = CASE_ROLE_ELIGIBILITY[caseRole].filter((e) => held.has(e.role));
    if (matching.some((e) => e.crossDepartment || viaDepartmentId === owningDepartmentId)) return;
    no(matching.length ? 'CROSS_DEPARTMENT_NOT_ALLOWED' : 'ROLE_NOT_HELD');
  }

  /** Open rows of the case that grant something now: the §6.3 rule (D-3 read-only counts), as caseMembershipEligibility. */
  private async effectiveMemberIds(caseId: string): Promise<Set<string>> {
    const rows = await this.prisma.client.$queryRaw<Array<{ id: string }>>`
      SELECT cm.id FROM case_members cm
        JOIN cases c ON c.id = cm.case_id
        JOIN users u ON u.id = cm.user_id AND u.status = 'ACTIVE'
       WHERE cm.case_id = ${caseId}::uuid AND cm.removed_at IS NULL
         AND EXISTS (SELECT 1 FROM department_memberships m
                      WHERE m.user_id = cm.user_id AND m.department_id = cm.via_department_id AND m.status = 'ACTIVE')
         AND EXISTS (SELECT 1 FROM user_role_assignments a
                      WHERE a.user_id = cm.user_id AND a.department_id = cm.via_department_id AND a.revoked_at IS NULL
                        AND case_role_eligible(cm.case_role, a.role_code::text, cm.via_department_id = c.owning_department_id))`;
    return new Set(rows.map((r) => r.id));
  }

  private async memberView(caseId: string, memberId: string): Promise<CaseMemberView> {
    const row = await this.prisma.client.caseMember.findUniqueOrThrow({ where: { id: memberId }, select: MEMBER_SELECT });
    return toMemberView(row, (await this.effectiveMemberIds(caseId)).has(memberId));
  }

  private async event(tx: Prisma.TransactionClient, actor: Actor, caseId: string, eventType: string, relatedUserId: string, summary: string, details: Prisma.InputJsonObject): Promise<void> {
    await tx.caseEvent.create({
      data: { caseId, eventType, actorUserId: actor.userId, relatedUserId, summary: summary.slice(0, 500), details, requestId: RequestContext.requestId() ?? null },
    });
  }
}

/** LIKE wildcards in the caller's text are matched literally. */
function likeLiteral(text: string): string {
  return text.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/** from and to are inclusive; a date-only `to` means the whole of that day (UTC). */
function timeRange(from: string | undefined, to: string | undefined): Prisma.DateTimeFilter | undefined {
  if (!from && !to) return undefined;
  const gte = from ? new Date(from) : undefined;
  const lt = to ? new Date(Date.parse(to) + (DATE_ONLY.test(to) ? 86_400_000 : 1)) : undefined;
  if (gte && lt && gte >= lt) throw new DomainError('INVALID_FILTER', 400, 'Invalid filter', 'from must not be after to.');
  return { ...(gte ? { gte } : {}), ...(lt ? { lt } : {}) };
}
