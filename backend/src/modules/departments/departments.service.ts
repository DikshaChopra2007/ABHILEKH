// Departments (API_DESIGN §6; AUTHORIZATION_DESIGN §6.1, §6.5; DEPT-001…006, D-17).
//
//   list / get     SA: every department, full view. A DA: departments they administer,
//                  full view. Operational roles: their own ACTIVE departments, name and
//                  code only (§6.1 department:read OWN). AUDITOR: none (D-2b, refused by
//                  the PermissionGuard).
//   create / update / deactivate / reactivate   SA only (PLATFORM permissions).
//
// Deactivation keeps every membership and grant (§6.5); the Actor then moves the
// department's roles to readOnlyDepartmentRoles, so DA powers there stop on the
// next request. G-3 refuses new memberships and grants in an INACTIVE department.
import { Injectable } from '@nestjs/common';
import { Prisma, type Department } from 'abhilekh-database';
import { ConflictError, NotVisibleError, PreconditionFailedError } from '../../platform/common/errors/domain-error';
import { orderBy, page, paging, type Page } from '../../platform/common/http/paging';
import { PrismaService } from '../../platform/database/prisma.service';
import { AuditService } from '../../security/audit/audit.service';
import type { Actor } from '../../security/auth/actor';
import { departmentsWith, hasEverywhere, hasInDepartment } from '../../security/authorization/permission-matrix';
import type { CreateDepartmentDto, DepartmentListQueryDto, UpdateDepartmentDto } from './departments.dto';

export interface DepartmentView {
  id: string; code: string; name: string; description: string | null; status: 'ACTIVE' | 'INACTIVE';
  statusReason: string | null; createdAt: Date; updatedAt: Date; rowVersion: number;
}
/** §6.1: an operational role sees its own ACTIVE departments' name and code only. */
export interface DepartmentSummaryView { id: string; code: string; name: string }

const TX = { timeout: 10_000 } as const;
const SORT = { code: 'code', name: 'name', createdAt: 'createdAt' };

export const toDepartmentView = (d: Department): DepartmentView => ({
  id: d.id, code: d.code, name: d.name, description: d.description, status: d.status, statusReason: d.statusReason,
  createdAt: d.createdAt, updatedAt: d.updatedAt, rowVersion: d.rowVersion,
});

@Injectable()
export class DepartmentsService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  /** Full view where the actor holds department.member:read there (SA, DA); otherwise name and code. */
  private fullViewIn(actor: Actor, departmentId: string): boolean {
    return hasInDepartment(actor, 'department.member:read', departmentId);
  }

  async list(actor: Actor, q: DepartmentListQueryDto): Promise<Page<DepartmentView | DepartmentSummaryView>> {
    const p = paging(q);
    const where: Prisma.DepartmentWhereInput = {};
    if (!hasEverywhere(actor, 'department:read')) where.id = { in: departmentsWith(actor, 'department:read') };
    if (q.status) where.status = q.status;
    if (q.q) where.OR = [{ code: { contains: q.q, mode: 'insensitive' } }, { name: { contains: q.q, mode: 'insensitive' } }];
    const [rows, total] = await this.prisma.client.$transaction([
      this.prisma.client.department.findMany({ where, orderBy: orderBy(q.sort, SORT, 'code'), take: p.take, skip: p.skip }),
      this.prisma.client.department.count({ where }),
    ]);
    return page(rows.map((d) => this.project(actor, d)), total, p);
  }

  /** Visibility is checked by the PermissionGuard (departmentParam); a missing row is 404 too. */
  async get(actor: Actor, id: string): Promise<DepartmentView | DepartmentSummaryView> {
    const d = await this.prisma.client.department.findUnique({ where: { id } });
    if (!d) throw new NotVisibleError('DEPARTMENT_NOT_FOUND');
    return this.project(actor, d);
  }

  private project(actor: Actor, d: Department): DepartmentView | DepartmentSummaryView {
    return this.fullViewIn(actor, d.id) ? toDepartmentView(d) : { id: d.id, code: d.code, name: d.name };
  }

  async create(actor: Actor, dto: CreateDepartmentDto): Promise<DepartmentView> {
    const code = dto.code.trim();
    const name = dto.name.trim();
    try {
      const d = await this.prisma.client.$transaction(async (tx) => {
        const created = await tx.department.create({ data: { code, name, description: dto.description?.trim() || null, createdById: actor.userId } });
        await this.audit.record(tx, { action: 'department.create', outcome: 'SUCCESS', resourceType: 'DEPARTMENT', resourceId: created.id, departmentId: created.id, metadata: { code, name } });
        return created;
      }, TX);
      return toDepartmentView(d);
    } catch (err) {
      throw await this.uniqueConflict(err, code, name);
    }
  }

  async update(actor: Actor, id: string, dto: UpdateDepartmentDto, expectedVersion: number): Promise<DepartmentView> {
    const name = dto.name?.trim();
    try {
      const d = await this.prisma.client.$transaction(async (tx) => {
        const before = await this.lockForUpdate(tx, id);
        if (before.rowVersion !== expectedVersion) throw new PreconditionFailedError();
        const fields = Object.keys(dto).filter((k) => (dto as Record<string, unknown>)[k] !== undefined);
        const updated = await tx.department.update({
          where: { id },
          data: { ...(name !== undefined ? { name } : {}), ...(dto.description !== undefined ? { description: dto.description?.trim() || null } : {}), rowVersion: { increment: 1 } },
        });
        await this.audit.record(tx, {
          action: 'department.update', outcome: 'SUCCESS', resourceType: 'DEPARTMENT', resourceId: id, departmentId: id,
          metadata: {
            fields, nameBefore: before.name, nameAfter: updated.name,
            // Approved 2026-12-08: a description change records both values (null when empty).
            // Kept whole up to 2000 characters (LONG_STRING_LIMITS in audit.service.ts), not cut to 500.
            ...(dto.description !== undefined ? { descriptionBefore: before.description, descriptionAfter: updated.description } : {}),
          },
        });
        return updated;
      }, TX);
      return toDepartmentView(d);
    } catch (err) {
      throw await this.uniqueConflict(err, undefined, name);
    }
  }

  async setStatus(actor: Actor, id: string, to: 'ACTIVE' | 'INACTIVE', reason: string): Promise<DepartmentView> {
    const d = await this.prisma.client.$transaction(async (tx) => {
      const before = await this.lockForUpdate(tx, id);
      if (before.status === to) throw new ConflictError(to === 'INACTIVE' ? 'ALREADY_INACTIVE' : 'ALREADY_ACTIVE', to === 'INACTIVE' ? 'The department is already inactive.' : 'The department is already active.');
      const updated = await tx.department.update({
        where: { id },
        data: { status: to, statusReason: reason, statusChangedAt: new Date(), statusChangedById: actor.userId, rowVersion: { increment: 1 } },
      });
      await this.audit.record(tx, {
        action: to === 'INACTIVE' ? 'department.deactivate' : 'department.reactivate', outcome: 'SUCCESS',
        resourceType: 'DEPARTMENT', resourceId: id, departmentId: id, metadata: { reason },
      });
      return updated;
    }, TX);
    return toDepartmentView(d);
  }

  private async lockForUpdate(tx: Prisma.TransactionClient, id: string): Promise<{ name: string; description: string | null; status: string; rowVersion: number }> {
    const rows = await tx.$queryRaw<Array<{ name: string; description: string | null; status: string; row_version: number }>>`
      SELECT name, description, status::text AS status, row_version FROM departments WHERE id = ${id}::uuid FOR UPDATE`;
    if (!rows.length) throw new NotVisibleError('DEPARTMENT_NOT_FOUND');
    return { name: rows[0].name, description: rows[0].description, status: rows[0].status, rowVersion: rows[0].row_version };
  }

  private async uniqueConflict(err: unknown, code: string | undefined, name: string | undefined): Promise<unknown> {
    if (!(err instanceof Prisma.PrismaClientKnownRequestError) || err.code !== 'P2002') {
      // lower(name) is a functional unique index: Prisma reports it as a raw database error (23505).
      const msg = (err as { message?: string })?.message ?? '';
      if (/23505|unique constraint/i.test(msg) && /lower|name/i.test(msg)) return new ConflictError('DEPARTMENT_NAME_TAKEN', 'Another department already has this name.');
      return err;
    }
    if (code !== undefined && await this.prisma.client.department.findUnique({ where: { code }, select: { id: true } })) {
      return new ConflictError('DEPARTMENT_CODE_TAKEN', 'This department code is already in use.');
    }
    return new ConflictError('DEPARTMENT_NAME_TAKEN', 'Another department already has this name.');
  }
}
