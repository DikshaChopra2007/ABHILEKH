// Current user and session endpoints (API_DESIGN §3). Authenticated by the
// global guards; no permission beyond "ACTIVE user" (self:read, self:logout).
import { Controller, Get, HttpCode, Post, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiForbiddenResponse, ApiNoContentResponse, ApiOkResponse, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags, ApiUnauthorizedResponse } from '@nestjs/swagger';
import type { Response } from 'express';
import { AllowEndedSession } from '../../platform/common/http/public.decorator';
import { CurrentActor, type Actor } from './actor';
import { AuthSessionService } from './auth-session.service';

class MeDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() username!: string;
  @ApiProperty() email!: string;
  @ApiProperty() fullName!: string;
  @ApiPropertyOptional({ nullable: true, type: String }) designation!: string | null;
  @ApiPropertyOptional({ nullable: true, type: String }) serviceNumber!: string | null;
  @ApiProperty({ nullable: true, description: 'Set from Phase 6 (departments)', type: Object }) primaryDepartment!: null;
  @ApiProperty({ type: [Object], description: 'Set from Phase 6' }) memberships!: never[];
  @ApiProperty({ type: [Object], description: 'Set from Phase 6' }) roles!: never[];
  @ApiProperty({ type: [String], description: 'Set from Phase 6' }) capabilities!: never[];
}

@ApiTags('auth')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'AUTH_TOKEN_MISSING / AUTH_TOKEN_INVALID / AUTH_TOKEN_EXPIRED' })
@ApiForbiddenResponse({ description: 'USER_NOT_PROVISIONED / USER_NOT_ACTIVE / SESSION_ENDED' })
@Controller({ version: '1' })
export class AuthController {
  constructor(private readonly sessions: AuthSessionService) {}

  @Get('me')
  @ApiOperation({ summary: 'The current user (for the UI; not a security control)' })
  @ApiOkResponse({ type: MeDto })
  me(@CurrentActor() actor: Actor): Promise<MeDto> {
    return this.sessions.me(actor);
  }

  @Post('auth/logout')
  @HttpCode(204)
  @AllowEndedSession()
  @ApiOperation({ summary: 'End the current session (idempotent)' })
  @ApiNoContentResponse({ description: 'Logged out. A Warning header means the identity provider could not be told; the session is still ended in ABHILEKH.' })
  async logout(@CurrentActor() actor: Actor, @Res({ passthrough: true }) res: Response): Promise<void> {
    const { idpSessionEnded } = await this.sessions.logout(actor);
    if (!idpSessionEnded) res.setHeader('Warning', '199 abhilekh "identity provider session not ended"');
  }
}
