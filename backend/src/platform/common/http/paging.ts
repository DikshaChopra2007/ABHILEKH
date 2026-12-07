// Offset pagination and sorting (API_DESIGN §1.3).
//   ?limit=20&offset=0  limit 1–100 (default 20), offset 0–10 000
//   ?sort=-createdAt,title  allowed fields per endpoint; anything else → 400 INVALID_SORT;
//                            the unique tiebreaker `id` is always appended.
// Response: { data, page: { limit, offset, total } }; total counts only rows the actor may see.
import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { DomainError } from '../errors/domain-error';

export class PageQueryDto {
  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 20 })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100)
  limit?: number;

  @ApiPropertyOptional({ minimum: 0, maximum: 10_000, default: 0 })
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(10_000)
  offset?: number;

  @ApiPropertyOptional({ description: 'Comma-separated fields; prefix - for descending' })
  @IsOptional() @IsString() @Matches(/^-?[a-zA-Z]+(,-?[a-zA-Z]+){0,4}$/)
  sort?: string;
}

/** Text search parameter: 2–100 characters (§1.3). */
export class SearchQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ minLength: 2, maxLength: 100 })
  @IsOptional() @IsString() @MinLength(2) @MaxLength(100)
  q?: string;
}

export interface Page<T> {
  data: T[];
  page: { limit: number; offset: number; total: number };
}

export class InvalidSortError extends DomainError {
  constructor() {
    super('INVALID_SORT', 400, 'Invalid sort', 'The sort parameter names a field that cannot be sorted on.');
  }
}

export function paging(q: PageQueryDto): { take: number; skip: number; limit: number; offset: number } {
  const limit = q.limit ?? 20;
  const offset = q.offset ?? 0;
  return { take: limit, skip: offset, limit, offset };
}

/**
 * Translates `sort` into a Prisma orderBy array. `fields` maps API names to
 * Prisma field names. `fallback` is used when no sort is given.
 */
export function orderBy(sort: string | undefined, fields: Record<string, string>, fallback: string): Array<Record<string, 'asc' | 'desc'>> {
  const spec = (sort ?? fallback).split(',').filter(Boolean);
  const out: Array<Record<string, 'asc' | 'desc'>> = [];
  for (const s of spec) {
    const desc = s.startsWith('-');
    const name = desc ? s.slice(1) : s;
    const field = fields[name];
    if (!field) throw new InvalidSortError();
    out.push({ [field]: desc ? 'desc' : 'asc' });
  }
  out.push({ id: 'asc' });
  return out;
}

export const page = <T>(data: T[], total: number, p: { limit: number; offset: number }): Page<T> =>
  ({ data, page: { limit: p.limit, offset: p.offset, total } });
