// Request DTOs for /departments (API_DESIGN §6). Unknown properties → 400
// (global ValidationPipe: whitelist + forbidNonWhitelisted). Server-controlled
// fields (status, createdBy, addedBy, rowVersion…) are never accepted (rule 9).
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength } from 'class-validator';
import { SearchQueryDto } from '../../platform/common/http/paging';
import { ROLE_CODES } from '../../security/authorization/roles';

const NOT_BLANK = /\S/;

export class CreateDepartmentDto {
  @ApiProperty({ pattern: '^[A-Z][A-Z0-9]{1,15}$', example: 'CYB' })
  @IsString() @Matches(/^[A-Z][A-Z0-9]{1,15}$/)
  code!: string;

  @ApiProperty({ minLength: 1, maxLength: 200 })
  @IsString() @MinLength(1) @MaxLength(200) @Matches(NOT_BLANK)
  name!: string;

  @ApiPropertyOptional({ maxLength: 2000 })
  @IsOptional() @IsString() @MaxLength(2000)
  description?: string;
}

export class UpdateDepartmentDto {
  @ApiPropertyOptional({ minLength: 1, maxLength: 200 })
  @IsOptional() @IsString() @MinLength(1) @MaxLength(200) @Matches(NOT_BLANK)
  name?: string;

  @ApiPropertyOptional({ maxLength: 2000, nullable: true, type: String })
  @IsOptional() @IsString() @MaxLength(2000)
  description?: string | null;
}

export class ReasonDto {
  @ApiProperty({ minLength: 1, maxLength: 500 })
  @IsString() @MinLength(1) @MaxLength(500) @Matches(NOT_BLANK)
  reason!: string;
}

export class AddMemberDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('all')
  userId!: string;
}

export class DepartmentListQueryDto extends SearchQueryDto {
  @ApiPropertyOptional({ enum: ['ACTIVE', 'INACTIVE'] })
  @IsOptional() @IsIn(['ACTIVE', 'INACTIVE'])
  status?: 'ACTIVE' | 'INACTIVE';
}

export class MembershipListQueryDto extends SearchQueryDto {
  @ApiPropertyOptional({ enum: ['ACTIVE', 'ENDED'], default: 'ACTIVE' })
  @IsOptional() @IsIn(['ACTIVE', 'ENDED'])
  status?: 'ACTIVE' | 'ENDED';

  @ApiPropertyOptional({ enum: ROLE_CODES })
  @IsOptional() @IsIn([...ROLE_CODES])
  role?: string;
}
