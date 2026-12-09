// /cases and /case-categories (API_DESIGN §5, §7, §8). Phase 7 M2: create, view, list, update;
// categories. M3: members, eligible members, lead swap, history. M5: status, archive, reopen. Every handler declares one permission (P-12). Routes naming one case pass
// caseParam, so a caller whose roles can never carry the permission (SA, AUDITOR) gets the
// same 404 as for a case that does not exist (T-AUTHZ-11, 12, 23). The service's CasePolicy
// decides the rest after loading the case.
import { Body, Controller, Get, Headers, HttpCode, Param, Patch, Post, Query, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { ValidationError } from '../../platform/common/errors/domain-error';
import { etag } from '../../platform/common/http/if-match';
import { UuidParamPipe } from '../../platform/common/validation/uuid';
import { CurrentActor, type Actor } from '../../security/auth/actor';
import { RequirePermission } from '../../security/authorization/require-permission.decorator';
import { CaseCategoriesService } from './case-categories.service';
import { AddMemberDto, AssignLeadDto, ChangeMemberDto, EligibleMembersQueryDto, HistoryQueryDto, MemberListQueryDto, RemoveMemberDto } from './case-members.dto';
import { CaseMembersService } from './case-members.service';
import { CaseListQueryDto, CategoryListQueryDto, ChangeStatusDto, CreateCaseDto, CreateCategoryDto, LifecycleReasonDto, UpdateCaseDto, UpdateCategoryDto } from './cases.dto';
import { CasesService } from './cases.service';

// Any UUID version, as the PermissionGuard accepts (D-M2-4): a malformed id is the same 400 for
// every caller, and a well-formed one goes to the guard and the policy (404 when unknown).
// Returned in canonical lowercase form (remediation F-1: ids are compared as strings).
const UUID = new UuidParamPipe();

function requireSomeField(dto: object): void {
  if (!Object.values(dto).some((v) => v !== undefined)) {
    throw new ValidationError([{ field: 'body', code: 'NO_FIELDS', message: 'name at least one field to change' }]);
  }
}

@ApiTags('cases')
@ApiBearerAuth()
@Controller({ path: 'cases', version: '1' })
export class CasesController {
  constructor(private readonly cases: CasesService, private readonly members: CaseMembersService) {}

  @Get()
  @RequirePermission('case:read', { audit: 'case.read' })
  @ApiOperation({ summary: 'List the cases you may see (your own case memberships; DA: cases owned by departments you administer)' })
  list(@CurrentActor() actor: Actor, @Query() q: CaseListQueryDto) {
    return this.cases.list(actor, q);
  }

  @Post()
  @RequirePermission('case:create', { audit: 'case.create' })
  @ApiOperation({ summary: 'Create a case (Investigating Officer of the owning department); you become its Lead Investigator' })
  async create(@CurrentActor() actor: Actor, @Body() dto: CreateCaseDto, @Res({ passthrough: true }) res: Response) {
    const c = await this.cases.create(actor, dto);
    res.setHeader('Location', `/api/v1/cases/${c.id}`).setHeader('ETag', etag(c.rowVersion));
    return c;
  }

  @Get(':caseId')
  @RequirePermission('case:read', { audit: 'case.read', caseParam: 'caseId' })
  @ApiOperation({ summary: 'View a case (404 when it does not exist or you may not see it)' })
  async get(@CurrentActor() actor: Actor, @Param('caseId', UUID) id: string, @Res({ passthrough: true }) res: Response) {
    const c = await this.cases.get(actor, id);
    if ('rowVersion' in c) res.setHeader('ETag', etag(c.rowVersion));
    return c;
  }

  @Patch(':caseId')
  @RequirePermission('case:update', { audit: 'case.update', caseParam: 'caseId' })
  @ApiOperation({ summary: 'Update title, description, category or priority (Lead or Investigator; If-Match required)' })
  async update(@CurrentActor() actor: Actor, @Param('caseId', UUID) id: string, @Body() dto: UpdateCaseDto, @Headers('if-match') ifMatch: string | undefined, @Res({ passthrough: true }) res: Response) {
    requireSomeField(dto);
    const c = await this.cases.update(actor, id, dto, ifMatch);
    res.setHeader('ETag', etag(c.rowVersion));
    return c;
  }

  // Lifecycle (M5, Q-04). Concurrency: the case row is locked and `expectedStatus` guards a status
  // change (409 STATUS_CHANGED_CONCURRENTLY); no If-Match on these routes (API_DESIGN §1, §7).

  @Post(':caseId/status')
  @HttpCode(200)
  @RequirePermission('case:change-status', { audit: 'case.status_change', caseParam: 'caseId' })
  @ApiOperation({ summary: 'Change the case status (Lead only; Q-04 state machine; reason required to close)' })
  async changeStatus(@CurrentActor() actor: Actor, @Param('caseId', UUID) id: string, @Body() dto: ChangeStatusDto, @Res({ passthrough: true }) res: Response) {
    const c = await this.cases.changeStatus(actor, id, dto);
    res.setHeader('ETag', etag(c.rowVersion));
    return c;
  }

  @Post(':caseId/archive')
  @HttpCode(200)
  @RequirePermission('case:archive', { audit: 'case.archive', caseParam: 'caseId' })
  @ApiOperation({ summary: "Archive a CLOSED case with a reason (Lead or the owning department's Department Admin); nothing is deleted" })
  async archive(@CurrentActor() actor: Actor, @Param('caseId', UUID) id: string, @Body() dto: LifecycleReasonDto, @Res({ passthrough: true }) res: Response) {
    const c = await this.cases.archive(actor, id, dto);
    res.setHeader('ETag', etag(c.rowVersion));
    return c;
  }

  @Post(':caseId/reopen')
  @HttpCode(200)
  @RequirePermission('case:reopen', { audit: 'case.reopen', caseParam: 'caseId' })
  @ApiOperation({ summary: "Reopen a CLOSED or archived case to UNDER_INVESTIGATION with a reason (owning department's Department Admin only)" })
  async reopen(@CurrentActor() actor: Actor, @Param('caseId', UUID) id: string, @Body() dto: LifecycleReasonDto, @Res({ passthrough: true }) res: Response) {
    const c = await this.cases.reopen(actor, id, dto);
    res.setHeader('ETag', etag(c.rowVersion));
    return c;
  }

  // ---------------------------------------------------------------- history (M3)

  @Get(':caseId/history')
  @RequirePermission('case.history:read', { audit: 'case.read', caseParam: 'caseId' })
  @ApiOperation({ summary: 'Case history, newest first (cursor pagination; RESTRICTED_VIEWER: 403)' })
  history(@CurrentActor() actor: Actor, @Param('caseId', UUID) id: string, @Query() q: HistoryQueryDto) {
    return this.members.history(actor, id, q);
  }

  // ---------------------------------------------------------------- members (M3)

  @Get(':caseId/members')
  @RequirePermission('case.member:read', { audit: 'case.read', caseParam: 'caseId' })
  @ApiOperation({ summary: 'Case members (includeRemoved=true: closed rows too); effective = the row grants access now' })
  listMembers(@CurrentActor() actor: Actor, @Param('caseId', UUID) id: string, @Query() q: MemberListQueryDto) {
    return this.members.list(actor, id, q.includeRemoved === 'true');
  }

  @Get(':caseId/eligible-members')
  @RequirePermission('case.member:manage', { audit: 'case.read', caseParam: 'caseId' })
  @ApiOperation({ summary: 'Users eligible for a case role on this case, with the department they qualify through' })
  eligibleMembers(@CurrentActor() actor: Actor, @Param('caseId', UUID) id: string, @Query() q: EligibleMembersQueryDto) {
    return this.members.eligible(actor, id, q);
  }

  @Post(':caseId/members')
  @RequirePermission('case.member:manage', { audit: 'case.member_add', caseParam: 'caseId' })
  @ApiOperation({ summary: 'Assign a member (Lead or DA of the owning department; not LEAD_INVESTIGATOR)' })
  addMember(@CurrentActor() actor: Actor, @Param('caseId', UUID) id: string, @Body() dto: AddMemberDto) {
    return this.members.add(actor, id, dto);
  }

  @Patch(':caseId/members/:memberId')
  @RequirePermission('case.member:manage', { audit: 'case.member_role_change', caseParam: 'caseId' })
  @ApiOperation({ summary: 'Change the case role and/or responsibility (closes the row, returns the new one)' })
  changeMember(@CurrentActor() actor: Actor, @Param('caseId', UUID) id: string, @Param('memberId', UUID) memberId: string, @Body() dto: ChangeMemberDto) {
    requireSomeField(dto);
    return this.members.change(actor, id, memberId, dto);
  }

  @Post(':caseId/members/:memberId/remove')
  @HttpCode(204)
  @RequirePermission('case.member:manage', { audit: 'case.member_remove', caseParam: 'caseId' })
  @ApiOperation({ summary: 'Remove a member with a reason (also on CLOSED and archived cases; never the lead)' })
  async removeMember(@CurrentActor() actor: Actor, @Param('caseId', UUID) id: string, @Param('memberId', UUID) memberId: string, @Body() dto: RemoveMemberDto): Promise<void> {
    await this.members.remove(actor, id, memberId, dto);
  }

  @Post(':caseId/lead')
  @HttpCode(200)
  @RequirePermission('case.lead:assign', { audit: 'case.lead_assign', caseParam: 'caseId' })
  @ApiOperation({ summary: 'Assign a new Lead Investigator (DA of the owning department); the previous lead becomes INVESTIGATOR or is removed' })
  assignLead(@CurrentActor() actor: Actor, @Param('caseId', UUID) id: string, @Body() dto: AssignLeadDto) {
    return this.members.assignLead(actor, id, dto);
  }
}

@ApiTags('reference')
@ApiBearerAuth()
@Controller({ path: 'case-categories', version: '1' })
export class CaseCategoriesController {
  constructor(private readonly categories: CaseCategoriesService) {}

  @Get()
  @RequirePermission('reference:read')
  @ApiOperation({ summary: 'Active case categories (includeInactive=true: Super Admin only)' })
  list(@CurrentActor() actor: Actor, @Query() q: CategoryListQueryDto) {
    return this.categories.list(actor, q.includeInactive === 'true');
  }

  @Post()
  @RequirePermission('category:manage', { audit: 'category.create' })
  @ApiOperation({ summary: 'Create a case category (Super Admin)' })
  async create(@CurrentActor() actor: Actor, @Body() dto: CreateCategoryDto, @Res({ passthrough: true }) res: Response) {
    const c = await this.categories.create(actor, dto);
    res.setHeader('Location', `/api/v1/case-categories/${c.id}`);
    return c;
  }

  @Patch(':categoryId')
  @RequirePermission('category:manage', { audit: 'category.update' })
  @ApiOperation({ summary: 'Update name, description, sort order or active flag (Super Admin; code is immutable; OTHER stays active)' })
  update(@CurrentActor() actor: Actor, @Param('categoryId', UUID) id: string, @Body() dto: UpdateCategoryDto) {
    requireSomeField(dto);
    return this.categories.update(actor, id, dto);
  }
}
