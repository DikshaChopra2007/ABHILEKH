// Case categories (API_DESIGN §5; D-16, Q-13; Phase 7 M1 design §2.1).
//
//   list     every ACTIVE user (reference:read): active categories. includeInactive=true is
//            honoured for holders of category:manage only; for anyone else it is ignored.
//   create   category:manage (Super Admin). code is immutable; is_system is never set by the API.
//   update   category:manage: name, description, sortOrder, isActive. OTHER (the system
//            category) can never be deactivated → 409 SYSTEM_CATEGORY_PROTECTED, audited DENIED.
//
// Deactivating a category never changes a case: cases already using it keep it; it just
// can't be put on a new or edited case (422 CATEGORY_INACTIVE, G-4/G-5).
import { Injectable } from '@nestjs/common';
import { Prisma, type CaseCategory } from 'abhilekh-database';
import { ConflictError, NotVisibleError } from '../../platform/common/errors/domain-error';
import { PrismaService } from '../../platform/database/prisma.service';
import { AuditService } from '../../security/audit/audit.service';
import type { Actor } from '../../security/auth/actor';
import { refuse, withDenialAudit } from '../../security/authorization/denial';
import { hasPlatform } from '../../security/authorization/permission-matrix';
import type { CreateCategoryDto, UpdateCategoryDto } from './cases.dto';

export interface CategoryView {
  id: string; code: string; name: string; description: string | null; isActive: boolean;
  sortOrder: number; isSystem: boolean; createdAt: Date; updatedAt: Date;
}

const TX = { timeout: 10_000 } as const;

export const toCategoryView = (c: CaseCategory): CategoryView => ({
  id: c.id, code: c.code, name: c.name, description: c.description, isActive: c.isActive,
  sortOrder: c.sortOrder, isSystem: c.isSystem, createdAt: c.createdAt, updatedAt: c.updatedAt,
});

@Injectable()
export class CaseCategoriesService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  async list(actor: Actor, includeInactive: boolean): Promise<{ data: CategoryView[] }> {
    const all = includeInactive && hasPlatform(actor, 'category:manage');
    const rows = await this.prisma.client.caseCategory.findMany({
      where: all ? {} : { isActive: true },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }, { id: 'asc' }],
      take: 1000, // reference data; bounded anyway
    });
    return { data: rows.map(toCategoryView) };
  }

  async create(actor: Actor, dto: CreateCategoryDto): Promise<CategoryView> {
    const code = dto.code;
    const name = dto.name.trim();
    try {
      const c = await this.prisma.client.$transaction(async (tx) => {
        const created = await tx.caseCategory.create({
          data: { code, name, description: dto.description?.trim() || null, sortOrder: dto.sortOrder ?? 0 },
        });
        await this.audit.record(tx, {
          action: 'category.create', outcome: 'SUCCESS', resourceType: 'CASE_CATEGORY', resourceId: created.id,
          metadata: { code, name },
        });
        return created;
      }, TX);
      return toCategoryView(c);
    } catch (err) {
      throw await this.uniqueConflict(err, code);
    }
  }

  async update(actor: Actor, id: string, dto: UpdateCategoryDto): Promise<CategoryView> {
    const name = dto.name?.trim();
    try {
      return await withDenialAudit(this.audit, async () => {
        const c = await this.prisma.client.$transaction(async (tx) => {
          const rows = await tx.$queryRaw<CaseCategory[]>`SELECT id FROM case_categories WHERE id = ${id}::uuid FOR UPDATE`;
          if (!rows.length) throw new NotVisibleError('CATEGORY_NOT_FOUND');
          const before = await tx.caseCategory.findUniqueOrThrow({ where: { id } });
          if (before.isSystem && dto.isActive === false) {
            refuse(new ConflictError('SYSTEM_CATEGORY_PROTECTED', 'The system category OTHER cannot be deactivated.'), {
              action: 'category.update', resourceType: 'CASE_CATEGORY', resourceId: id, metadata: { permission: 'category:manage' },
            });
          }
          const description = dto.description === undefined ? undefined : dto.description?.trim() || null;
          const next = {
            name: name ?? before.name,
            description: description === undefined ? before.description : description,
            sortOrder: dto.sortOrder ?? before.sortOrder,
            isActive: dto.isActive ?? before.isActive,
          };
          const fields = (['name', 'description', 'sortOrder', 'isActive'] as const).filter((k) => next[k] !== before[k]);
          if (fields.length === 0) return before; // nothing changes: no write, no audit row
          const updated = await tx.caseCategory.update({ where: { id }, data: Object.fromEntries(fields.map((k) => [k, next[k]])) });
          await this.audit.record(tx, {
            action: 'category.update', outcome: 'SUCCESS', resourceType: 'CASE_CATEGORY', resourceId: id,
            metadata: {
              fields,
              ...(fields.includes('name') ? { nameBefore: before.name, nameAfter: updated.name } : {}),
              ...(fields.includes('description') ? { descriptionBefore: before.description, descriptionAfter: updated.description } : {}),
              ...(fields.includes('isActive') ? { isActiveBefore: before.isActive, isActiveAfter: updated.isActive } : {}),
              ...(fields.includes('sortOrder') ? { sortOrderBefore: before.sortOrder, sortOrderAfter: updated.sortOrder } : {}),
            },
          });
          return updated;
        }, TX);
        return toCategoryView(c);
      });
    } catch (err) {
      throw await this.uniqueConflict(err, undefined);
    }
  }

  /** code: Prisma P2002; lower(name): a functional unique index, reported as a raw 23505. */
  private async uniqueConflict(err: unknown, code: string | undefined): Promise<unknown> {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      if (code !== undefined && await this.prisma.client.caseCategory.findUnique({ where: { code }, select: { id: true } })) {
        return new ConflictError('CATEGORY_CODE_TAKEN', 'This category code is already in use.');
      }
      return new ConflictError('CATEGORY_NAME_TAKEN', 'Another category already has this name.');
    }
    const msg = (err as { message?: string })?.message ?? '';
    if (/23505|unique constraint/i.test(msg) && /case_categories_name_lower_uq|lower|name/i.test(msg)) {
      return new ConflictError('CATEGORY_NAME_TAKEN', 'Another category already has this name.');
    }
    return err;
  }
}
