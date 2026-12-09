// Cases: creation, retrieval, listing and metadata update (Phase 7 M2;
// API_DESIGN §7; CASE-001…007, 012, 013, 017; Phase 7 M1 design §5–§7).
//
// Check order on every case route (M1 design §5; never reordered):
//   401 → 403 guard → 404 CASE_NOT_FOUND (not visible, or no such case) → 403 case role
//   → 409 DEPARTMENT_INACTIVE (C-9, U-1) → 409 state (CASE_READ_ONLY) → 412/428 If-Match → 422.
//
// Every mutation is ONE transaction (M1 design §7.3): the case row is locked FOR UPDATE
// first (F-1: no FOR SHARE → UPDATE upgrade deadlock), then department → category → user →
// membership/role rows FOR SHARE; then the business rows, the case_events row and the audit
// row. Any failure, the audit write included, rolls all of it back (the reference counter
// too). A refusal rolls back and is audited afterwards by withDenialAudit (one DENIED row).
import { Injectable } from '@nestjs/common';
import { Prisma } from 'abhilekh-database';
import { ConflictError, DomainError, ForbiddenError, NotVisibleError, PreconditionFailedError, UnprocessableError, ValidationError } from '../../platform/common/errors/domain-error';
import { RequestContext } from '../../platform/common/context/request-context';
import { parseIfMatch } from '../../platform/common/http/if-match';
import { orderBy, page, paging, type Page } from '../../platform/common/http/paging';
import { PrismaService } from '../../platform/database/prisma.service';
import { AuditService } from '../../security/audit/audit.service';
import type { Actor } from '../../security/auth/actor';
import type { CaseRole } from '../../security/authorization/case-role-matrix';
import { errorFor } from '../../security/authorization/decision';
import { refuse, withDenialAudit, type DenialEvent } from '../../security/authorization/denial';
import { hasInDepartment } from '../../security/authorization/permission-matrix';
import type { Permission } from '../../security/authorization/permissions';
import { caseAccess, decideCase, restrictedCasesWhere, visibleCasesWhere, type CaseAccess } from './case-policy';
import type { CaseListQueryDto, CasePriorityValue, CaseStatusValue, CreateCaseDto, UpdateCaseDto } from './cases.dto';

const TX = { timeout: 10_000 } as const;
const SORT = { createdAt: 'createdAt', updatedAt: 'updatedAt', priority: 'priority', referenceNumber: 'referenceNumber', title: 'title', status: 'status' };
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

type Ref = { id: string; code: string; name: string };
type Person = { userId: string; fullName: string };
/** D-M2-2: a RESTRICTED_VIEWER sees the lead's name, never the lead's user id. */
type LeadView = Person | { fullName: string };

export interface CaseSummaryView {
  id: string; referenceNumber: string; title: string; category: Ref; owningDepartment: Ref;
  priority: CasePriorityValue; status: CaseStatusValue; isArchived: boolean; lead: LeadView | null;
  createdAt: Date; updatedAt: Date;
}
/** RESTRICTED_VIEWER: summary fields only (no description; members and history are refused elsewhere). */
export interface CaseRestrictedView extends CaseSummaryView { myCaseRole: CaseRole; documentCount: number }
export interface CaseView extends CaseSummaryView {
  description: string | null; createdBy: Person; statusChangedAt: Date; closedAt: Date | null;
  archivedAt: Date | null; archiveReason: string | null;
  /** Phase 8 adds documents; until then always 0 (M0 readiness §3). */
  documentCount: number;
  myCaseRole: CaseRole | null; rowVersion: number;
}

const SUMMARY_SELECT = {
  id: true, referenceNumber: true, title: true, priority: true, status: true, isArchived: true, createdAt: true, updatedAt: true,
  category: { select: { id: true, code: true, name: true } },
  owningDepartment: { select: { id: true, code: true, name: true } },
  members: { where: { caseRole: 'LEAD_INVESTIGATOR', removedAt: null }, select: { userId: true, user: { select: { fullName: true } } }, take: 1 },
} satisfies Prisma.CaseSelect;

const FULL_SELECT = {
  ...SUMMARY_SELECT,
  description: true, statusChangedAt: true, closedAt: true, archivedAt: true, archiveReason: true, rowVersion: true,
  createdBy: { select: { id: true, fullName: true } },
} satisfies Prisma.CaseSelect;

type SummaryRow = Prisma.CaseGetPayload<{ select: typeof SUMMARY_SELECT }>;
type FullRow = Prisma.CaseGetPayload<{ select: typeof FULL_SELECT }>;

const toSummary = (c: SummaryRow, restricted = false): CaseSummaryView => ({
  id: c.id, referenceNumber: c.referenceNumber, title: c.title, category: c.category, owningDepartment: c.owningDepartment,
  priority: c.priority, status: c.status, isArchived: c.isArchived,
  lead: c.members[0] ? (restricted ? { fullName: c.members[0].user.fullName } : { userId: c.members[0].userId, fullName: c.members[0].user.fullName }) : null,
  createdAt: c.createdAt, updatedAt: c.updatedAt,
});

/** The case row as locked for a mutation. */
interface LockedCase {
  id: string; owning_department_id: string; status: CaseStatusValue; is_archived: boolean; category_id: string;
  title: string; description: string | null; priority: CasePriorityValue; row_version: number; reference_number: string;
}

@Injectable()
export class CasesService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  // ------------------------------------------------------------------ create

  async create(actor: Actor, dto: CreateCaseDto): Promise<CaseView> {
    const departmentId = dto.owningDepartmentId;
    const denial: DenialEvent = { action: 'case.create', departmentId, metadata: { permission: 'case:create' } };
    const caseId = await withDenialAudit(this.audit, () => this.prisma.client.$transaction(async (tx) => {
      // 403 before 409 (§5): only an IO of THIS department may create here (§7.1, P-13).
      if (!hasInDepartment(actor, 'case:create', departmentId)) {
        const ioOfInactive = actor.readOnlyDepartmentRoles.get(departmentId)?.has('INVESTIGATING_OFFICER') === true;
        refuse(ioOfInactive ? new ConflictError('DEPARTMENT_INACTIVE', 'The department is inactive.') : new ForbiddenError(), denial);
      }
      // Lock order: department → category → user → membership/role (M1 design §7.3).
      const dept = await tx.$queryRaw<Array<{ status: string }>>`SELECT status::text AS status FROM departments WHERE id = ${departmentId}::uuid FOR SHARE`;
      if (dept[0]?.status !== 'ACTIVE') refuse(new ConflictError('DEPARTMENT_INACTIVE', 'The department is inactive.'), denial);
      const category = await this.lockCategory(tx, dto.categoryId);
      // Re-checked under lock, so G-4 can never be the one to refuse (no 500 on a concurrent revocation).
      const creator = await tx.$queryRaw<Array<{ ok: number }>>`
        SELECT 1 AS ok FROM users u WHERE u.id = ${actor.userId}::uuid AND u.status = 'ACTIVE' FOR SHARE`;
      const io = creator.length ? await tx.$queryRaw<Array<{ ok: number }>>`
        SELECT 1 AS ok FROM department_memberships m
          JOIN user_role_assignments a ON a.user_id = m.user_id AND a.department_id = m.department_id
         WHERE m.user_id = ${actor.userId}::uuid AND m.department_id = ${departmentId}::uuid AND m.status = 'ACTIVE'
           AND a.role_code = 'INVESTIGATING_OFFICER' AND a.revoked_at IS NULL
         FOR SHARE OF m, a` : [];
      if (!io.length) refuse(new ForbiddenError(), denial);

      const title = dto.title.trim();
      const description = dto.description?.trim() || null;
      const priority = dto.priority ?? 'MEDIUM';
      const created = await tx.case.create({
        data: { title, description, categoryId: category.id, owningDepartmentId: departmentId, priority, createdById: actor.userId },
        select: { id: true, referenceNumber: true },
      });
      // Q-01: the creator is the Lead Investigator, in the same transaction (G-7 checks at commit).
      await tx.caseMember.create({
        data: { caseId: created.id, userId: actor.userId, caseRole: 'LEAD_INVESTIGATOR', viaDepartmentId: departmentId, assignedById: actor.userId },
      });
      await tx.caseEvent.create({
        data: {
          caseId: created.id, eventType: 'CASE_CREATED', actorUserId: actor.userId, relatedUserId: actor.userId,
          summary: `Case ${created.referenceNumber} created`, requestId: RequestContext.requestId() ?? null,
          details: {
            referenceNumber: created.referenceNumber, title, description,
            category: { id: category.id, code: category.code, name: category.name }, priority, owningDepartmentId: departmentId,
            leadUserId: actor.userId,
          },
        },
      });
      await this.audit.record(tx, {
        action: 'case.create', outcome: 'SUCCESS', resourceType: 'CASE', resourceId: created.id, caseId: created.id, departmentId,
        metadata: { referenceNumber: created.referenceNumber, categoryCode: category.code, priority },
      });
      return created.id;
    }, TX));
    const view = await this.read(actor, caseId);
    return view as CaseView; // the creator is the Lead: always the full view
  }

  // ------------------------------------------------------------------ read

  /** GET /cases/{id}: 404 for a missing OR invisible case (same body), audited DENIED case.read. */
  async get(actor: Actor, id: string): Promise<CaseView | CaseRestrictedView> {
    return withDenialAudit(this.audit, () => this.read(actor, id, true));
  }

  private async read(actor: Actor, id: string, auditRefusal = false): Promise<CaseView | CaseRestrictedView> {
    const c = await this.prisma.client.case.findUnique({ where: { id }, select: FULL_SELECT });
    const access = c ? await this.accessTo(actor, id, c.owningDepartment.id) : null;
    if (!c || !access?.visible) {
      const err = new NotVisibleError('CASE_NOT_FOUND');
      if (!auditRefusal) throw err;
      refuse(err, { action: 'case.read', resourceType: 'CASE', resourceId: id, caseId: id, metadata: { permission: 'case:read' } }, c ? 'NOT_CASE_MEMBER' : 'CASE_NOT_FOUND');
    }
    return this.project(c, access);
  }

  private project(c: FullRow, access: CaseAccess): CaseView | CaseRestrictedView {
    if (access.restricted) return { ...toSummary(c, true), myCaseRole: 'RESTRICTED_VIEWER', documentCount: 0 };
    const summary = toSummary(c);
    return {
      ...summary, description: c.description, createdBy: { userId: c.createdBy.id, fullName: c.createdBy.fullName },
      statusChangedAt: c.statusChangedAt, closedAt: c.closedAt, archivedAt: c.archivedAt, archiveReason: c.archiveReason,
      documentCount: 0, myCaseRole: access.myCaseRole, rowVersion: c.rowVersion,
    };
  }

  private async accessTo(actor: Actor, caseId: string, owningDepartmentId: string, tx: Prisma.TransactionClient = this.prisma.client): Promise<CaseAccess> {
    const m = await tx.caseMember.findFirst({ where: { caseId, userId: actor.userId, removedAt: null }, select: { caseRole: true, viaDepartmentId: true } });
    return caseAccess(actor, { owningDepartmentId, membership: m });
  }

  // ------------------------------------------------------------------ list

  async list(actor: Actor, q: CaseListQueryDto): Promise<Page<CaseSummaryView>> {
    const p = paging(q);
    const and: Prisma.CaseWhereInput[] = [visibleCasesWhere(actor)]; // CASE-012: in SQL, before count and paging
    const archived = q.archived ?? 'false';
    if (archived !== 'any') and.push({ isArchived: archived === 'true' });
    if (q.status?.length) and.push({ status: { in: q.status } });
    if (q.priority?.length) and.push({ priority: { in: q.priority } });
    if (q.categoryId) and.push({ categoryId: q.categoryId });
    if (q.owningDepartmentId) and.push({ owningDepartmentId: q.owningDepartmentId });
    if (q.leadUserId) {
      and.push({ members: { some: { userId: q.leadUserId, caseRole: 'LEAD_INVESTIGATOR', removedAt: null } } });
      and.push({ NOT: restrictedCasesWhere(actor) }); // D-M2-2: no probing of lead ids through the filter
    }
    if (q.assignedToMe === 'true') and.push({ members: { some: { userId: actor.userId, removedAt: null } } });
    if (q.assignedToMe === 'false') and.push({ members: { none: { userId: actor.userId, removedAt: null } } });
    const created = this.createdRange(q);
    if (created) and.push({ createdAt: created });
    if (q.q !== undefined) {
      const text = q.q.trim();
      if (text.length < 2) throw new ValidationError([{ field: 'q', code: 'MIN_LENGTH', message: 'q must be at least 2 characters' }]);
      // LIKE wildcards in the user's text are matched literally.
      const lit = text.replace(/[\\%_]/g, (ch) => `\\${ch}`);
      and.push({ OR: [{ referenceNumber: { startsWith: lit.toUpperCase() } }, { title: { contains: lit, mode: 'insensitive' } }] });
    }
    const where: Prisma.CaseWhereInput = { AND: and };
    // Two pool queries, not a batch transaction: under READ COMMITTED a batch gives no common
    // snapshot anyway, and Prisma loads the nested relations of a batched findMany concurrently
    // on the one transaction connection (pg deprecation warning; refused by pg 9).
    const sort = orderBy(q.sort, SORT, '-updatedAt');
    const [rows, total] = await Promise.all([
      this.prisma.client.case.findMany({ where, select: SUMMARY_SELECT, orderBy: sort, take: p.take, skip: p.skip }),
      this.prisma.client.case.count({ where }),
    ]);
    // D-M2-2: on rows where the caller is a RESTRICTED_VIEWER (and not the DA), the lead's user id is withheld.
    const restricted = rows.length
      ? new Set((await this.prisma.client.case.findMany({ where: { AND: [{ id: { in: rows.map((r) => r.id) } }, restrictedCasesWhere(actor)] }, select: { id: true } })).map((r) => r.id))
      : new Set<string>();
    return page(rows.map((r) => toSummary(r, restricted.has(r.id))), total, p);
  }

  /** createdFrom and createdTo are inclusive; a date-only createdTo means the whole of that day (UTC). */
  private createdRange(q: CaseListQueryDto): Prisma.DateTimeFilter | undefined {
    if (!q.createdFrom && !q.createdTo) return undefined;
    const from = q.createdFrom ? new Date(q.createdFrom) : undefined;
    const toExclusive = q.createdTo ? new Date(Date.parse(q.createdTo) + (DATE_ONLY.test(q.createdTo) ? 86_400_000 : 1)) : undefined;
    if (from && toExclusive && from >= toExclusive) {
      throw new DomainError('INVALID_FILTER', 400, 'Invalid filter', 'createdFrom must not be after createdTo.');
    }
    return { ...(from ? { gte: from } : {}), ...(toExclusive ? { lt: toExclusive } : {}) };
  }

  // ------------------------------------------------------------------ update

  async update(actor: Actor, id: string, dto: UpdateCaseDto, ifMatch: string | string[] | undefined): Promise<CaseView> {
    const permission: Permission = 'case:update';
    await withDenialAudit(this.audit, () => this.prisma.client.$transaction(async (tx) => {
      const c = await this.lockCase(tx, id);
      const denial: DenialEvent = { action: 'case.update', resourceType: 'CASE', resourceId: id, caseId: id, metadata: { permission } };
      if (!c) refuse(new NotVisibleError('CASE_NOT_FOUND'), denial, 'CASE_NOT_FOUND');
      const dept = await tx.$queryRaw<Array<{ status: string }>>`SELECT status::text AS status FROM departments WHERE id = ${c.owning_department_id}::uuid FOR SHARE`;
      const access = await this.accessTo(actor, id, c.owning_department_id, tx);
      const d = decideCase(access, permission);
      if (d.kind !== 'ALLOW') {
        const visibleDenial = access.visible ? { ...denial, departmentId: c.owning_department_id } : denial;
        refuse(errorFor(d), visibleDenial, d.kind === 'NOT_VISIBLE' ? 'NOT_CASE_MEMBER' : d.reason);
      }
      const visibleDenial: DenialEvent = { ...denial, departmentId: c.owning_department_id };
      if (dept[0]?.status !== 'ACTIVE') refuse(new ConflictError('DEPARTMENT_INACTIVE', 'The department is inactive.'), visibleDenial); // C-9
      if (c.status === 'CLOSED' || c.is_archived) refuse(new ConflictError('CASE_READ_ONLY', 'The case is closed or archived and cannot be changed.'), visibleDenial);
      if (c.row_version !== parseIfMatch(ifMatch)) throw new PreconditionFailedError();

      let category: { id: string; code: string; name: string } | null = null;
      if (dto.categoryId !== undefined && dto.categoryId !== c.category_id) category = await this.lockCategory(tx, dto.categoryId);
      const before = { title: c.title, description: c.description, categoryId: c.category_id, priority: c.priority };
      const after = {
        title: dto.title !== undefined ? dto.title.trim() : before.title,
        description: dto.description === undefined ? before.description : dto.description?.trim() || null,
        categoryId: category ? category.id : before.categoryId,
        priority: dto.priority ?? before.priority,
      };
      const fields = (['title', 'description', 'categoryId', 'priority'] as const).filter((k) => after[k] !== before[k]);
      if (fields.length === 0) return; // nothing changes: no write, no history, no audit row

      const prevCategory = fields.includes('categoryId')
        ? await tx.caseCategory.findUniqueOrThrow({ where: { id: before.categoryId }, select: { id: true, code: true, name: true } })
        : null;
      await tx.case.update({ where: { id }, data: Object.fromEntries(fields.map((k) => [k, after[k]])) });
      const names = fields.map((f) => (f === 'categoryId' ? 'category' : f));
      const values = (o: typeof before, cat: typeof category) =>
        Object.fromEntries(fields.map((k) => (k === 'categoryId' ? ['category', cat] : [k, o[k]])));
      await tx.caseEvent.create({
        data: {
          caseId: id, eventType: 'CASE_UPDATED', actorUserId: actor.userId, requestId: RequestContext.requestId() ?? null,
          summary: `Case details updated: ${names.join(', ')}`,
          // The complete before and after values (Δ4): the audit row below keeps cut copies only.
          details: { fields: names, before: values(before, prevCategory), after: values(after, category) } as Prisma.InputJsonObject,
        },
      });
      await this.audit.record(tx, {
        action: 'case.update', outcome: 'SUCCESS', resourceType: 'CASE', resourceId: id, caseId: id, departmentId: c.owning_department_id,
        metadata: {
          fields: names,
          ...(fields.includes('title') ? { titleBefore: before.title, titleAfter: after.title } : {}),
          ...(fields.includes('description') ? { descriptionBefore: before.description, descriptionAfter: after.description } : {}),
          ...(fields.includes('categoryId') ? { categoryBefore: prevCategory?.code, categoryAfter: category?.code } : {}),
          ...(fields.includes('priority') ? { priorityBefore: before.priority, priorityAfter: after.priority } : {}),
        },
      });
    }, TX));
    return (await this.read(actor, id)) as CaseView; // LEAD / INVESTIGATOR: never the restricted view
  }

  // ------------------------------------------------------------------ helpers

  private async lockCase(tx: Prisma.TransactionClient, id: string): Promise<LockedCase | null> {
    const rows = await tx.$queryRaw<LockedCase[]>`
      SELECT id, owning_department_id, status::text AS status, is_archived, category_id, title, description,
             priority::text AS priority, row_version, reference_number
        FROM cases WHERE id = ${id}::uuid FOR UPDATE`;
    return rows[0] ?? null;
  }

  /** 422 CATEGORY_NOT_FOUND / CATEGORY_INACTIVE; the row stays locked FOR SHARE until commit. */
  private async lockCategory(tx: Prisma.TransactionClient, id: string): Promise<{ id: string; code: string; name: string }> {
    const rows = await tx.$queryRaw<Array<{ id: string; code: string; name: string; is_active: boolean }>>`
      SELECT id, code, name, is_active FROM case_categories WHERE id = ${id}::uuid FOR SHARE`;
    if (!rows.length) throw new UnprocessableError('CATEGORY_NOT_FOUND', 'The category does not exist.');
    if (!rows[0].is_active) throw new UnprocessableError('CATEGORY_INACTIVE', 'The category is inactive and cannot be used.');
    return { id: rows[0].id, code: rows[0].code, name: rows[0].name };
  }
}
