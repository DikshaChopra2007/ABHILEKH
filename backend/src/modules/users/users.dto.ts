// Request DTOs for /users (API_DESIGN §4). Unknown properties → 400 (global
// ValidationPipe: whitelist + forbidNonWhitelisted). Server-controlled fields
// (status, keycloakSubject, createdBy, grantedBy, rowVersion…) are never accepted (rule 9).
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsEmail, IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength, ValidateIf } from 'class-validator';
import { SearchQueryDto } from '../../platform/common/http/paging';
import { ROLE_CODES, type RoleCode } from '../../security/authorization/roles';
import { CanonicalUuid } from '../../platform/common/validation/uuid';

const NOT_BLANK = /\S/;

export class ProvisionUserDto {
  @ApiProperty({ pattern: '^[a-z0-9][a-z0-9._-]{2,63}$' })
  @IsString() @Matches(/^[a-z0-9][a-z0-9._-]{2,63}$/)
  username!: string;

  @ApiProperty({ maxLength: 320 })
  @IsString() @MaxLength(320) @IsEmail()
  email!: string;

  @ApiProperty({ minLength: 1, maxLength: 200 })
  @IsString() @MinLength(1) @MaxLength(200) @Matches(NOT_BLANK)
  fullName!: string;

  @ApiPropertyOptional({ maxLength: 120 })
  @IsOptional() @IsString() @MaxLength(120)
  designation?: string;

  @ApiPropertyOptional({ maxLength: 64 })
  @IsOptional() @IsString() @MaxLength(64)
  serviceNumber?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'Omitted only by a Super Admin provisioning a platform-only user (D-10)' })
  @CanonicalUuid() @IsOptional() @IsUUID('all')
  departmentId?: string;

  @ApiProperty({ enum: ROLE_CODES, isArray: true })
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(8) @IsIn([...ROLE_CODES], { each: true })
  roles!: RoleCode[];
}

export class UpdateUserDto {
  @ApiPropertyOptional({ minLength: 1, maxLength: 200 })
  @IsOptional() @IsString() @MinLength(1) @MaxLength(200) @Matches(NOT_BLANK)
  fullName?: string;

  @ApiPropertyOptional({ maxLength: 120, nullable: true, type: String })
  @IsOptional() @IsString() @MaxLength(120)
  designation?: string | null;

  @ApiPropertyOptional({ maxLength: 64, nullable: true, type: String })
  @IsOptional() @IsString() @MaxLength(64)
  serviceNumber?: string | null;

  @ApiPropertyOptional({ maxLength: 320 })
  @IsOptional() @IsString() @MaxLength(320) @IsEmail()
  email?: string;

  @ApiPropertyOptional({ format: 'uuid', nullable: true, type: String, description: 'Super Admin only (D-20)' })
  @CanonicalUuid() @IsOptional() @ValidateIf((_, v) => v !== null) @IsUUID('all')
  primaryDepartmentId?: string | null;
}

export class UserReasonDto {
  @ApiProperty({ minLength: 1, maxLength: 500 })
  @IsString() @MinLength(1) @MaxLength(500) @Matches(NOT_BLANK)
  reason!: string;
}

export class GrantRoleDto {
  @ApiProperty({ enum: ROLE_CODES })
  @IsIn([...ROLE_CODES])
  role!: RoleCode;

  @ApiPropertyOptional({ format: 'uuid', nullable: true, type: String, description: 'Required for department roles; null for platform roles' })
  @CanonicalUuid() @IsOptional() @ValidateIf((_, v) => v !== null) @IsUUID('all')
  departmentId?: string | null;
}

export class UserListQueryDto extends SearchQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @CanonicalUuid() @IsOptional() @IsUUID('all')
  departmentId?: string;

  @ApiPropertyOptional({ enum: ['PENDING_PROVISIONING', 'ACTIVE', 'DEACTIVATED'] })
  @IsOptional() @IsIn(['PENDING_PROVISIONING', 'ACTIVE', 'DEACTIVATED'])
  status?: 'PENDING_PROVISIONING' | 'ACTIVE' | 'DEACTIVATED';

  @ApiPropertyOptional({ enum: ROLE_CODES })
  @IsOptional() @IsIn([...ROLE_CODES])
  role?: RoleCode;
}
