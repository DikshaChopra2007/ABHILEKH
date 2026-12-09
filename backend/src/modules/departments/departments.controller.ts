// /departments and /departments/{id}/memberships (API_DESIGN §6). Every handler
// declares one permission; department-scoped ones name the route's department
// so the PermissionGuard checks THAT department (P-13) and answers 404 otherwise.
import { Body, Controller, Get, Headers, HttpCode, Param, Patch, Post, Query, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { etag, parseIfMatch } from '../../platform/common/http/if-match';
import { CurrentActor, type Actor } from '../../security/auth/actor';
import { RequirePermission } from '../../security/authorization/require-permission.decorator';
import { AddMemberDto, CreateDepartmentDto, DepartmentListQueryDto, MembershipListQueryDto, ReasonDto, UpdateDepartmentDto } from './departments.dto';
import { DepartmentsService } from './departments.service';
import { MembershipsService } from './memberships.service';
import { UuidParamPipe } from '../../platform/common/validation/uuid';

// Canonical lowercase form (remediation F-2: ids are compared as strings in the policies).
const UUID = new UuidParamPipe({ version: '4' });

@ApiTags('departments')
@ApiBearerAuth()
@Controller({ path: 'departments', version: '1' })
export class DepartmentsController {
  constructor(private readonly departments: DepartmentsService, private readonly memberships: MembershipsService) {}

  @Get()
  @RequirePermission('department:read', { audit: 'department.read' })
  @ApiOperation({ summary: 'List departments visible to you' })
  list(@CurrentActor() actor: Actor, @Query() q: DepartmentListQueryDto) {
    return this.departments.list(actor, q);
  }

  @Post()
  @RequirePermission('department:create', { audit: 'department.create' })
  @ApiOperation({ summary: 'Create a department (Super Admin)' })
  async create(@CurrentActor() actor: Actor, @Body() dto: CreateDepartmentDto, @Res({ passthrough: true }) res: Response) {
    const d = await this.departments.create(actor, dto);
    res.setHeader('Location', `/api/v1/departments/${d.id}`).setHeader('ETag', etag(d.rowVersion));
    return d;
  }

  @Get(':departmentId')
  @RequirePermission('department:read', { audit: 'department.read', departmentParam: 'departmentId' })
  @ApiOperation({ summary: 'View a department' })
  async get(@CurrentActor() actor: Actor, @Param('departmentId', UUID) id: string, @Res({ passthrough: true }) res: Response) {
    const d = await this.departments.get(actor, id);
    if ('rowVersion' in d) res.setHeader('ETag', etag(d.rowVersion));
    return d;
  }

  @Patch(':departmentId')
  @RequirePermission('department:update', { audit: 'department.update' })
  @ApiOperation({ summary: 'Update name or description (Super Admin; If-Match required; code is immutable)' })
  async update(@CurrentActor() actor: Actor, @Param('departmentId', UUID) id: string, @Body() dto: UpdateDepartmentDto, @Headers('if-match') ifMatch: string | undefined, @Res({ passthrough: true }) res: Response) {
    const d = await this.departments.update(actor, id, dto, parseIfMatch(ifMatch));
    res.setHeader('ETag', etag(d.rowVersion));
    return d;
  }

  @Post(':departmentId/deactivate')
  @HttpCode(200)
  @RequirePermission('department:deactivate', { audit: 'department.deactivate' })
  @ApiOperation({ summary: 'Deactivate (Super Admin). Memberships and grants are kept (§6.5)' })
  deactivate(@CurrentActor() actor: Actor, @Param('departmentId', UUID) id: string, @Body() dto: ReasonDto) {
    return this.departments.setStatus(actor, id, 'INACTIVE', dto.reason.trim());
  }

  @Post(':departmentId/reactivate')
  @HttpCode(200)
  @RequirePermission('department:deactivate', { audit: 'department.reactivate' })
  @ApiOperation({ summary: 'Reactivate (Super Admin)' })
  reactivate(@CurrentActor() actor: Actor, @Param('departmentId', UUID) id: string, @Body() dto: ReasonDto) {
    return this.departments.setStatus(actor, id, 'ACTIVE', dto.reason.trim());
  }

  @Get(':departmentId/memberships')
  @RequirePermission('department.member:read', { audit: 'department.read', departmentParam: 'departmentId' })
  @ApiOperation({ summary: 'List members of a department' })
  listMembers(@Param('departmentId', UUID) id: string, @Query() q: MembershipListQueryDto) {
    return this.memberships.list(id, q);
  }

  @Post(':departmentId/memberships')
  @RequirePermission('department.member:add-existing', { audit: 'department.membership_add' })
  @ApiOperation({ summary: 'Add an existing user, or reinstate an ENDED membership (Super Admin, D-5, D-5a)' })
  async addMember(@CurrentActor() actor: Actor, @Param('departmentId', UUID) id: string, @Body() dto: AddMemberDto, @Res({ passthrough: true }) res: Response) {
    const r = await this.memberships.addExisting(actor, id, dto.userId);
    res.status(r.reinstated ? 200 : 201);
    return r.membership;
  }

  @Post(':departmentId/memberships/:membershipId/end')
  @HttpCode(200)
  @RequirePermission('department.member:manage', { audit: 'department.membership_end', departmentParam: 'departmentId' })
  @ApiOperation({ summary: 'End a membership (reason mandatory, D-8). Revokes that department\'s roles only' })
  end(@CurrentActor() actor: Actor, @Param('departmentId', UUID) id: string, @Param('membershipId', UUID) membershipId: string, @Body() dto: ReasonDto) {
    return this.memberships.end(actor, id, membershipId, dto.reason.trim());
  }
}
