// /users (API_DESIGN §4) and /roles (§5). Every handler declares one permission.
// The guard's check is coarse (it only refuses); the services decide per target,
// under the target's row lock (§6.2, P-14). Department-scoped visibility is the
// service's job here: the department is not in the route (P-13, 404).
import { Body, Controller, Get, Headers, HttpCode, Param, Patch, Post, Query, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { etag, parseIfMatch } from '../../platform/common/http/if-match';
import { CurrentActor, type Actor } from '../../security/auth/actor';
import { RequirePermission } from '../../security/authorization/require-permission.decorator';
import { ROLE_CODES, ROLES } from '../../security/authorization/roles';
import { GrantRoleDto, ProvisionUserDto, UpdateUserDto, UserListQueryDto, UserReasonDto } from './users.dto';
import { UsersService } from './users.service';
import { UuidParamPipe } from '../../platform/common/validation/uuid';

// Canonical lowercase form (remediation F-2: ids are compared as strings in the policies).
const UUID = new UuidParamPipe({ version: '4' });

@ApiTags('users')
@ApiBearerAuth()
@Controller({ path: 'users', version: '1' })
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Get()
  @RequirePermission('user:read', { audit: 'user.read' })
  @ApiOperation({ summary: 'List users (SA all; DA users in departments they administer; AUDITOR none)' })
  list(@CurrentActor() actor: Actor, @Query() q: UserListQueryDto) {
    return this.users.list(actor, q);
  }

  @Post()
  @RequirePermission('user:provision', { audit: 'user.provision' })
  @ApiOperation({ summary: 'Provision a user (Workflow A). 201 ACTIVE, or 202 PENDING_PROVISIONING when the Keycloak step is pending' })
  async provision(@CurrentActor() actor: Actor, @Body() dto: ProvisionUserDto, @Res({ passthrough: true }) res: Response) {
    const r = await this.users.provision(actor, dto);
    res.status(r.pending ? 202 : 201).setHeader('Location', `/api/v1/users/${r.user.id}`).setHeader('ETag', etag(r.user.rowVersion));
    return r.user;
  }

  @Get(':userId')
  @RequirePermission('user:read', { audit: 'user.read' })
  @ApiOperation({ summary: 'View a user (D-18: a DA sees memberships and roles in own departments only)' })
  async get(@CurrentActor() actor: Actor, @Param('userId', UUID) id: string, @Res({ passthrough: true }) res: Response) {
    const u = await this.users.get(actor, id);
    res.setHeader('ETag', etag(u.rowVersion));
    return u;
  }

  @Patch(':userId')
  @RequirePermission('user:update', { audit: 'user.update' })
  @ApiOperation({ summary: 'Update profile fields (P-14; If-Match required; primaryDepartmentId SA only, D-20)' })
  async update(@CurrentActor() actor: Actor, @Param('userId', UUID) id: string, @Body() dto: UpdateUserDto, @Headers('if-match') ifMatch: string | undefined, @Res({ passthrough: true }) res: Response) {
    const u = await this.users.update(actor, id, dto, parseIfMatch(ifMatch));
    res.setHeader('ETag', etag(u.rowVersion));
    return u;
  }

  @Post(':userId/deactivate')
  @HttpCode(200)
  @RequirePermission('user:deactivate', { audit: 'user.deactivate' })
  @ApiOperation({ summary: 'Deactivate (Super Admin, D-8). Ends every membership and revokes every role (D-15)' })
  deactivate(@CurrentActor() actor: Actor, @Param('userId', UUID) id: string, @Body() dto: UserReasonDto) {
    return this.users.deactivate(actor, id, dto.reason.trim());
  }

  @Post(':userId/activate')
  @HttpCode(200)
  @RequirePermission('user:activate', { audit: 'user.activate' })
  @ApiOperation({ summary: 'Reactivate (Super Admin, D-8a). Status only: nothing is restored (D-15)' })
  activate(@CurrentActor() actor: Actor, @Param('userId', UUID) id: string, @Body() dto: UserReasonDto) {
    return this.users.activate(actor, id, dto.reason.trim());
  }

  @Post(':userId/provisioning/retry')
  @RequirePermission('user:update', { audit: 'user.provision_retry' })
  @ApiOperation({ summary: 'Finish a pending provisioning (SA; DA under P-14). Links an existing Keycloak account only on username AND email match (D-12b)' })
  async retry(@CurrentActor() actor: Actor, @Param('userId', UUID) id: string, @Res({ passthrough: true }) res: Response) {
    const r = await this.users.retry(actor, id);
    res.status(r.pending ? 202 : 200);
    return r.user;
  }

  @Post(':userId/credential-reset')
  @HttpCode(202)
  @RequirePermission('user:update', { audit: 'user.credential_reset' })
  @ApiOperation({ summary: 'Keycloak emails an UPDATE_PASSWORD link (D-12). 503 CREDENTIAL_EMAIL_UNAVAILABLE when Keycloak cannot send email; 409 CREDENTIAL_RESET_REJECTED when the Keycloak account has no email or is disabled' })
  async credentialReset(@CurrentActor() actor: Actor, @Param('userId', UUID) id: string) {
    await this.users.credentialReset(actor, id);
    return { requested: true, actions: ['UPDATE_PASSWORD'] };
  }

  @Post(':userId/identity-sync')
  @HttpCode(200)
  @RequirePermission('user:update', { audit: 'user.idp_sync' })
  @ApiOperation({ summary: 'Re-apply the enabled state and email to Keycloak (BL-P5-01); idempotent' })
  identitySync(@CurrentActor() actor: Actor, @Param('userId', UUID) id: string) {
    return this.users.identitySync(actor, id);
  }

  @Get(':userId/role-assignments')
  @RequirePermission('user:read', { audit: 'user.read' })
  @ApiOperation({ summary: 'Active and historical role grants (D-18 filtering)' })
  roleAssignments(@CurrentActor() actor: Actor, @Param('userId', UUID) id: string) {
    return this.users.listRoleAssignments(actor, id);
  }

  @Post(':userId/role-assignments')
  @RequirePermission('role:assign-department', { audit: 'role.assign' })
  @ApiOperation({ summary: 'Grant a role (anti-escalation rules 1–4, 8, 15; R-11a)' })
  async grant(@CurrentActor() actor: Actor, @Param('userId', UUID) id: string, @Body() dto: GrantRoleDto, @Res({ passthrough: true }) res: Response) {
    const a = await this.users.grant(actor, id, dto);
    res.status(201);
    return a;
  }

  @Post(':userId/role-assignments/:assignmentId/revoke')
  @HttpCode(200)
  @RequirePermission('role:assign-department', { audit: 'role.revoke' })
  @ApiOperation({ summary: 'Revoke a role (reason mandatory; last Super Admin protected)' })
  revoke(@CurrentActor() actor: Actor, @Param('userId', UUID) id: string, @Param('assignmentId', UUID) assignmentId: string, @Body() dto: UserReasonDto) {
    return this.users.revoke(actor, id, assignmentId, dto.reason.trim());
  }
}

@ApiTags('reference')
@ApiBearerAuth()
@Controller({ path: 'roles', version: '1' })
export class RolesController {
  @Get()
  @RequirePermission('reference:read')
  @ApiOperation({ summary: 'The eight roles with their scope' })
  list() {
    return { data: ROLE_CODES.map((code) => ({ code, scope: ROLES[code] })) };
  }
}
