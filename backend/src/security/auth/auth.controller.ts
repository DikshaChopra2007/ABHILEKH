// Current user and session endpoints (API_DESIGN §3). Authenticated by the
// global guards; no permission beyond "ACTIVE user" (self:read, self:logout).
import { Body, Controller, Get, HttpCode, Patch, Post, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiForbiddenResponse, ApiNoContentResponse, ApiOkResponse, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags, ApiUnauthorizedResponse, ApiUnprocessableEntityResponse } from '@nestjs/swagger';
import { IsUUID, ValidateIf } from 'class-validator';
import type { Response } from 'express';
import { AllowEndedSession } from '../../platform/common/http/public.decorator';
import { RequirePermission } from '../authorization/require-permission.decorator';
import { CurrentActor, type Actor } from './actor';
import { AuthSessionService } from './auth-session.service';
import { CanonicalUuid } from '../../platform/common/validation/uuid';

class MeDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() username!: string;
  @ApiProperty() email!: string;
  @ApiProperty() fullName!: string;
  @ApiPropertyOptional({ nullable: true, type: String }) designation!: string | null;
  @ApiPropertyOptional({ nullable: true, type: String }) serviceNumber!: string | null;
  @ApiProperty({ nullable: true, description: "Display default only (D-14); one of the caller's ACTIVE memberships", type: Object }) primaryDepartment!: { id: string; code: string; name: string } | null;
  @ApiProperty({ type: [Object], description: 'ACTIVE memberships (D-4)' }) memberships!: Array<{ departmentId: string; code: string; name: string; status: 'ACTIVE'; departmentStatus: 'ACTIVE' | 'INACTIVE' }>;
  @ApiProperty({ type: [Object], description: 'Active grants; readOnly = held in an INACTIVE department (D-3)' }) roles!: Array<{ role: string; departmentId: string | null; readOnly: boolean }>;
  @ApiProperty({ type: [String], description: 'UI hint only: "perm", "perm@<departmentId>" or "perm@*"' }) capabilities!: string[];
}

/** PATCH /me (D-20): only the primary department; any other field → 400. */
export class UpdateMeDto {
  @ApiProperty({ format: 'uuid', nullable: true, type: String })
  @ValidateIf((_o, v) => v !== null)
  @CanonicalUuid() @IsUUID('all')
  primaryDepartmentId!: string | null;
}

@ApiTags('auth')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'AUTH_TOKEN_MISSING / AUTH_TOKEN_INVALID / AUTH_TOKEN_EXPIRED' })
@ApiForbiddenResponse({ description: 'USER_NOT_PROVISIONED / USER_NOT_ACTIVE / SESSION_ENDED' })
@Controller({ version: '1' })
export class AuthController {
  constructor(private readonly sessions: AuthSessionService) {}

  @Get('me')
  @RequirePermission('self:read')
  @ApiOperation({ summary: 'The current user (for the UI; not a security control)' })
  @ApiOkResponse({ type: MeDto })
  me(@CurrentActor() actor: Actor): Promise<MeDto> {
    return this.sessions.me(actor);
  }

  @Patch('me')
  @RequirePermission('self:update-preferences')
  @ApiOperation({ summary: 'Change your own primary department (a display preference, D-20)' })
  @ApiOkResponse({ type: MeDto })
  @ApiUnprocessableEntityResponse({ description: 'NOT_A_MEMBER' })
  updateMe(@CurrentActor() actor: Actor, @Body() body: UpdateMeDto): Promise<MeDto> {
    return this.sessions.setOwnPrimaryDepartment(actor, body.primaryDepartmentId);
  }

  @Post('auth/logout')
  @RequirePermission('self:logout')
  @HttpCode(204)
  @AllowEndedSession()
  @ApiOperation({ summary: 'End the current session (idempotent)' })
  @ApiNoContentResponse({ description: 'Logged out. A Warning header means the identity provider could not be told; the session is still ended in ABHILEKH.' })
  async logout(@CurrentActor() actor: Actor, @Res({ passthrough: true }) res: Response): Promise<void> {
    const { idpSessionEnded } = await this.sessions.logout(actor);
    if (!idpSessionEnded) res.setHeader('Warning', '199 abhilekh "identity provider session not ended"');
  }
}
