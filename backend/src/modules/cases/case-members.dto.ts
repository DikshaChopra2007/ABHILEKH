// Request DTOs for case membership and case history (API_DESIGN §7 history, §8; Phase 7 M3).
// Unknown properties → 400 (global ValidationPipe), so assignedBy, removedAt, endCause and
// similar server-controlled fields can never be supplied. Text limits count Unicode code
// points (BL-P6-01); U+0000 is refused.
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsIn, IsInt, IsISO8601, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength, ValidateIf } from 'class-validator';
import { CASE_ROLES, type CaseRole } from '../../security/authorization/case-role-matrix';
import { MaxCodePoints } from '../../platform/common/validation/max-code-points';
import { NO_NUL, NOT_BLANK, multi } from './cases.dto';
import { CanonicalUuid } from '../../platform/common/validation/uuid';

/** Roles that POST /members and PATCH /members/{id} may give: the lead changes only through POST /lead. */
export const ASSIGNABLE_CASE_ROLES = CASE_ROLES.filter((r) => r !== 'LEAD_INVESTIGATOR') as Exclude<CaseRole, 'LEAD_INVESTIGATOR'>[];
export type AssignableCaseRole = (typeof ASSIGNABLE_CASE_ROLES)[number];

export const CASE_EVENT_TYPES = [
  'CASE_CREATED', 'CASE_UPDATED', 'STATUS_CHANGED', 'MEMBER_ADDED', 'MEMBER_REMOVED', 'MEMBER_ROLE_CHANGED',
  'LEAD_CHANGED', 'CASE_ARCHIVED', 'CASE_REOPENED',
] as const;
export type CaseEventType = (typeof CASE_EVENT_TYPES)[number];

export class MemberListQueryDto {
  @ApiPropertyOptional({ enum: ['true', 'false'], default: 'false', description: 'true: closed rows too (assignment history)' })
  @IsOptional() @IsIn(['true', 'false'])
  includeRemoved?: 'true' | 'false';
}

/** Page size cap of GET /eligible-members (F-5): a search for one person to assign, never a directory. */
export const ELIGIBLE_MEMBERS_MAX_LIMIT = 20;

/**
 * GET /cases/{caseId}/eligible-members (F-5, data minimisation; D-2b, D-18): `q` is REQUIRED and
 * trimmed before it is checked (2–100 characters, no U+0000), so a missing, empty or whitespace-only
 * search is 400 and the route cannot list every eligible user; at most 20 rows per page. Offset
 * paging as API §1.3 otherwise; no `sort` (the order is fixed: owning department first, then name).
 */
export class EligibleMembersQueryDto {
  @ApiProperty({ enum: CASE_ROLES })
  @IsIn([...CASE_ROLES])
  caseRole!: CaseRole;

  @ApiProperty({ minLength: 2, maxLength: 100, description: 'Required. Username, full name or designation contains (trimmed)' })
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString() @MinLength(2) @MaxCodePoints(100) @Matches(NO_NUL, { message: 'must not contain U+0000' })
  q!: string;

  @ApiPropertyOptional({ minimum: 1, maximum: ELIGIBLE_MEMBERS_MAX_LIMIT, default: 20 })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(ELIGIBLE_MEMBERS_MAX_LIMIT)
  limit?: number;

  @ApiPropertyOptional({ minimum: 0, maximum: 10_000, default: 0 })
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(10_000)
  offset?: number;
}

export class AddMemberDto {
  @ApiProperty({ format: 'uuid' })
  @CanonicalUuid() @IsUUID('all')
  userId!: string;

  @ApiProperty({ enum: ASSIGNABLE_CASE_ROLES })
  @IsIn([...ASSIGNABLE_CASE_ROLES], { message: 'caseRole must be one of the assignable roles (the lead changes through POST /cases/{caseId}/lead)' })
  caseRole!: AssignableCaseRole;

  @ApiProperty({ format: 'uuid', description: 'The department through which the user is eligible (§6.3)' })
  @CanonicalUuid() @IsUUID('all')
  viaDepartmentId!: string;

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional() @IsString() @MaxCodePoints(500) @Matches(NO_NUL, { message: 'must not contain U+0000' })
  responsibility?: string;
}

/** responsibility: null clears it. caseRole must not be null. */
export class ChangeMemberDto {
  @ApiPropertyOptional({ enum: ASSIGNABLE_CASE_ROLES })
  @ValidateIf((o: ChangeMemberDto) => o.caseRole !== undefined)
  @IsIn([...ASSIGNABLE_CASE_ROLES], { message: 'caseRole must be one of the assignable roles (the lead changes through POST /cases/{caseId}/lead)' })
  caseRole?: AssignableCaseRole;

  @ApiPropertyOptional({ maxLength: 500, nullable: true, type: String })
  @IsOptional() @IsString() @MaxCodePoints(500) @Matches(NO_NUL, { message: 'must not contain U+0000' })
  responsibility?: string | null;
}

export class RemoveMemberDto {
  @ApiProperty({ minLength: 1, maxLength: 500 })
  @IsString() @MinLength(1) @MaxCodePoints(500) @Matches(NOT_BLANK) @Matches(NO_NUL, { message: 'must not contain U+0000' })
  reason!: string;
}

export class AssignLeadDto {
  @ApiProperty({ format: 'uuid' })
  @CanonicalUuid() @IsUUID('all')
  newLeadUserId!: string;

  @ApiProperty({ format: 'uuid', description: 'Must be the owning department (LEAD_INVESTIGATOR is a same-department role, §6.3)' })
  @CanonicalUuid() @IsUUID('all')
  viaDepartmentId!: string;

  @ApiProperty({ enum: ['INVESTIGATOR', 'REMOVE'] })
  @IsIn(['INVESTIGATOR', 'REMOVE'])
  previousLeadNewRole!: 'INVESTIGATOR' | 'REMOVE';

  @ApiProperty({ minLength: 1, maxLength: 500 })
  @IsString() @MinLength(1) @MaxCodePoints(500) @Matches(NOT_BLANK) @Matches(NO_NUL, { message: 'must not contain U+0000' })
  reason!: string;
}

export class HistoryQueryDto {
  @ApiPropertyOptional({ enum: CASE_EVENT_TYPES, isArray: true })
  @IsOptional() @Transform(multi) @IsArray() @ArrayMaxSize(CASE_EVENT_TYPES.length) @IsIn([...CASE_EVENT_TYPES], { each: true })
  eventType?: CaseEventType[];

  @ApiPropertyOptional({ description: 'ISO date or date-time; inclusive' })
  @IsOptional() @IsISO8601({ strict: true })
  from?: string;

  @ApiPropertyOptional({ description: 'ISO date (the whole day, UTC) or date-time; inclusive' })
  @IsOptional() @IsISO8601({ strict: true })
  to?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 200, default: 50 })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200)
  limit?: number;

  @ApiPropertyOptional({ description: 'Opaque cursor from page.nextCursor' })
  @IsOptional() @IsString() @MaxLength(512)
  cursor?: string;
}
