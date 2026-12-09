// Request DTOs for /cases and /case-categories (API_DESIGN §5, §7; Phase 7 M1 design §2).
// Unknown properties → 400 (global ValidationPipe: whitelist + forbidNonWhitelisted), so
// server-controlled fields (referenceNumber, status, createdBy, rowVersion, leadUserId…)
// can never be supplied (Q-01, T-AUTHZ-16). Text limits are counted in Unicode code points,
// as PostgreSQL counts them (BL-P6-01); U+0000 is refused (text and jsonb cannot store it).
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsIn, IsInt, IsISO8601, IsOptional, IsString, IsUUID, Matches, Max, Min, MinLength, ValidateIf } from 'class-validator';
import { SearchQueryDto } from '../../platform/common/http/paging';
import { MaxCodePoints } from '../../platform/common/validation/max-code-points';
import { CanonicalUuid } from '../../platform/common/validation/uuid';

export const CASE_STATUSES = ['NEW', 'UNDER_INVESTIGATION', 'UNDER_REVIEW', 'PENDING', 'CLOSED'] as const;
export type CaseStatusValue = (typeof CASE_STATUSES)[number];
export const CASE_PRIORITIES = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'] as const;
export type CasePriorityValue = (typeof CASE_PRIORITIES)[number];

export const NOT_BLANK = /\S/;
export const NO_NUL = /^[^\u0000]*$/;

// ---------------------------------------------------------------- cases

export class CreateCaseDto {
  @ApiProperty({ minLength: 1, maxLength: 300 })
  @IsString() @MinLength(1) @MaxCodePoints(300) @Matches(NOT_BLANK) @Matches(NO_NUL, { message: 'must not contain U+0000' })
  title!: string;

  @ApiPropertyOptional({ maxLength: 10_000 })
  @IsOptional() @IsString() @MaxCodePoints(10_000) @Matches(NO_NUL, { message: 'must not contain U+0000' })
  description?: string;

  @ApiProperty({ format: 'uuid' })
  @CanonicalUuid() @IsUUID('all')
  categoryId!: string;

  @ApiProperty({ format: 'uuid' })
  @CanonicalUuid() @IsUUID('all')
  owningDepartmentId!: string;

  @ApiPropertyOptional({ enum: CASE_PRIORITIES, default: 'MEDIUM' })
  @IsOptional() @IsIn([...CASE_PRIORITIES])
  priority?: CasePriorityValue;
}

/** null is refused for the NOT NULL fields (ValidateIf instead of IsOptional); description: null clears it. */
export class UpdateCaseDto {
  @ApiPropertyOptional({ minLength: 1, maxLength: 300 })
  @ValidateIf((o: UpdateCaseDto) => o.title !== undefined)
  @IsString() @MinLength(1) @MaxCodePoints(300) @Matches(NOT_BLANK) @Matches(NO_NUL, { message: 'must not contain U+0000' })
  title?: string;

  @ApiPropertyOptional({ maxLength: 10_000, nullable: true, type: String })
  @IsOptional() @IsString() @MaxCodePoints(10_000) @Matches(NO_NUL, { message: 'must not contain U+0000' })
  description?: string | null;

  @ApiPropertyOptional({ format: 'uuid' })
  @ValidateIf((o: UpdateCaseDto) => o.categoryId !== undefined)
  @CanonicalUuid() @IsUUID('all')
  categoryId?: string;

  @ApiPropertyOptional({ enum: CASE_PRIORITIES })
  @ValidateIf((o: UpdateCaseDto) => o.priority !== undefined)
  @IsIn([...CASE_PRIORITIES])
  priority?: CasePriorityValue;
}

/** `?status=NEW&status=CLOSED` and `?status=NEW,CLOSED` both give ['NEW', 'CLOSED']. */
export const multi = ({ value }: { value: unknown }): unknown => {
  if (value === undefined) return undefined;
  const list = (Array.isArray(value) ? value : [value]).flatMap((v) => (typeof v === 'string' ? v.split(',') : [v]));
  return list.map((v) => (typeof v === 'string' ? v.trim() : v)).filter((v) => v !== '');
};

export class CaseListQueryDto extends SearchQueryDto {
  @ApiPropertyOptional({ enum: CASE_STATUSES, isArray: true })
  @IsOptional() @Transform(multi) @IsArray() @ArrayMaxSize(5) @IsIn([...CASE_STATUSES], { each: true })
  status?: CaseStatusValue[];

  @ApiPropertyOptional({ enum: CASE_PRIORITIES, isArray: true })
  @IsOptional() @Transform(multi) @IsArray() @ArrayMaxSize(4) @IsIn([...CASE_PRIORITIES], { each: true })
  priority?: CasePriorityValue[];

  @ApiPropertyOptional({ format: 'uuid' })
  @CanonicalUuid() @IsOptional() @IsUUID('all')
  categoryId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @CanonicalUuid() @IsOptional() @IsUUID('all')
  owningDepartmentId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @CanonicalUuid() @IsOptional() @IsUUID('all')
  leadUserId?: string;

  @ApiPropertyOptional({ description: 'ISO date or date-time; inclusive' })
  @IsOptional() @IsISO8601({ strict: true })
  createdFrom?: string;

  @ApiPropertyOptional({ description: 'ISO date (the whole day, UTC) or date-time; inclusive' })
  @IsOptional() @IsISO8601({ strict: true })
  createdTo?: string;

  @ApiPropertyOptional({ enum: ['false', 'true', 'any'], default: 'false' })
  @IsOptional() @IsIn(['false', 'true', 'any'])
  archived?: 'false' | 'true' | 'any';

  @ApiPropertyOptional({ enum: ['true', 'false'] })
  @IsOptional() @IsIn(['true', 'false'])
  assignedToMe?: 'true' | 'false';
}

// ---------------------------------------------------------------- categories

export class CategoryListQueryDto {
  @ApiPropertyOptional({ enum: ['true', 'false'], description: 'Honoured for holders of category:manage (Super Admin) only' })
  @IsOptional() @IsIn(['true', 'false'])
  includeInactive?: 'true' | 'false';
}

export class CreateCategoryDto {
  @ApiProperty({ pattern: '^[A-Z][A-Z0-9_]{1,39}$', example: 'CYBER_FRAUD' })
  @IsString() @Matches(/^[A-Z][A-Z0-9_]{1,39}$/)
  code!: string;

  @ApiProperty({ minLength: 1, maxLength: 100 })
  @IsString() @MinLength(1) @MaxCodePoints(100) @Matches(NOT_BLANK) @Matches(NO_NUL, { message: 'must not contain U+0000' })
  name!: string;

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional() @IsString() @MaxCodePoints(500) @Matches(NO_NUL, { message: 'must not contain U+0000' })
  description?: string;

  @ApiPropertyOptional({ minimum: 0, maximum: 100_000, default: 0 })
  @IsOptional() @IsInt() @Min(0) @Max(100_000)
  sortOrder?: number;
}

export class UpdateCategoryDto {
  @ApiPropertyOptional({ minLength: 1, maxLength: 100 })
  @ValidateIf((o: UpdateCategoryDto) => o.name !== undefined)
  @IsString() @MinLength(1) @MaxCodePoints(100) @Matches(NOT_BLANK) @Matches(NO_NUL, { message: 'must not contain U+0000' })
  name?: string;

  @ApiPropertyOptional({ maxLength: 500, nullable: true, type: String })
  @IsOptional() @IsString() @MaxCodePoints(500) @Matches(NO_NUL, { message: 'must not contain U+0000' })
  description?: string | null;

  @ApiPropertyOptional({ minimum: 0, maximum: 100_000 })
  @ValidateIf((o: UpdateCategoryDto) => o.sortOrder !== undefined)
  @IsInt() @Min(0) @Max(100_000)
  sortOrder?: number;

  @ApiPropertyOptional()
  @ValidateIf((o: UpdateCategoryDto) => o.isActive !== undefined)
  @IsIn([true, false])
  isActive?: boolean;
}

// ---------------------------------------------------------------- lifecycle (Phase 7 M5)

/**
 * A lifecycle reason (API_DESIGN §7: status, archive, reopen). Up to 1,000 code points, no U+0000.
 * It is optional HERE on purpose: whether it is required depends on the operation (always for
 * archive and reopen, only for newStatus CLOSED on a status change), and a missing or blank reason
 * is answered by the service as 422 REASON_REQUIRED after the authorization and state checks
 * (M1 design §5 step 8; T-CASE-14), not as a 400 that would answer before them.
 */
const REASON_MAX = 1000;

export class ChangeStatusDto {
  @ApiProperty({ enum: CASE_STATUSES, description: 'The status you last saw; a different current status → 409 STATUS_CHANGED_CONCURRENTLY' })
  @IsIn([...CASE_STATUSES])
  expectedStatus!: CaseStatusValue;

  @ApiProperty({ enum: CASE_STATUSES, description: 'Q-04 state machine; leaving CLOSED is possible only through POST /reopen' })
  @IsIn([...CASE_STATUSES])
  newStatus!: CaseStatusValue;

  @ApiPropertyOptional({ maxLength: REASON_MAX, description: 'Required when newStatus is CLOSED (422 REASON_REQUIRED)' })
  @IsOptional() @IsString() @MaxCodePoints(REASON_MAX) @Matches(NO_NUL, { message: 'must not contain U+0000' })
  reason?: string;
}

/** POST /cases/{id}/archive and /reopen: `reason` is required (422 REASON_REQUIRED when missing or blank). */
export class LifecycleReasonDto {
  @ApiProperty({ minLength: 1, maxLength: REASON_MAX, description: 'Required (422 REASON_REQUIRED when missing or blank)' })
  @IsOptional() @IsString() @MaxCodePoints(REASON_MAX) @Matches(NO_NUL, { message: 'must not contain U+0000' })
  reason?: string;
}
