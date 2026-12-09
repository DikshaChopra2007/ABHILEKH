// T-GUARD-U (Phase 7 M4; deferred from the M2 acceptance review §5): the PermissionGuard's
// caseParam branch as a unit, without HTTP or a database.
//
//   invalid case id                       400 VALIDATION_FAILED for every caller, before any
//                                         authorization answer, nothing audited
//   no role could carry the permission    404 CASE_NOT_FOUND (the answer for a missing case),
//     NOR case:read (SA, AUDITOR, none)   audited DENIED PERMISSION_DENIED with the canonical id
//   anyone who could read some case       passes to the service's CasePolicy (no audit here)
//   caseParam on a non-CASE permission,   403 (declaration error), nothing audited
//     or together with departmentParam
// And, for contrast, the plain branch: a permission no role could carry → 403 audited;
// a handler without @RequirePermission → 403 (deny by default, P-12).
import test from 'node:test';
import assert from 'node:assert/strict';
import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { AuditEventInput, AuditService } from '../../src/security/audit/audit.service';
import { PermissionGuard } from '../../src/security/authorization/permission.guard';
import { RequirePermission } from '../../src/security/authorization/require-permission.decorator';
import type { RoleCode } from '../../src/security/authorization/roles';

const D1 = '11111111-1111-4111-8111-111111111111';
const CASE_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

class Routes {
  @RequirePermission('case:read', { audit: 'case.read', caseParam: 'caseId' }) read() {}
  @RequirePermission('case:update', { audit: 'case.update', caseParam: 'caseId' }) update() {}
  @RequirePermission('case.lead:assign', { audit: 'case.lead_assign', caseParam: 'caseId' }) lead() {}
  @RequirePermission('case.member:manage', { audit: 'case.member_add', caseParam: 'caseId' }) addMember() {}
  @RequirePermission('case:read', { audit: 'case.read' }) list() {}
  @RequirePermission('department:read', { audit: 'department.read', caseParam: 'caseId' }) misdeclared() {}
  @RequirePermission('case:read', { audit: 'case.read', caseParam: 'caseId', departmentParam: 'departmentId' }) both() {}
  undeclared() {}
}

type Handler = keyof Routes;

function actor(spec: { platform?: RoleCode[]; dept?: Record<string, RoleCode[]>; readOnly?: Record<string, RoleCode[]> } = {}) {
  const map = (o: Record<string, RoleCode[]> = {}) => new Map(Object.entries(o).map(([k, v]) => [k, new Set(v)]));
  return { userId: 'u1', platformRoles: new Set(spec.platform ?? []), departmentRoles: map(spec.dept), readOnlyDepartmentRoles: map(spec.readOnly) };
}

function harness() {
  const recorded: AuditEventInput[] = [];
  const audit = { recordOutsideTransaction: async (e: AuditEventInput) => { recorded.push(e); return true; } } as unknown as AuditService;
  const guard = new PermissionGuard(new Reflector(), audit);
  const run = (handler: Handler, who: ReturnType<typeof actor>, params: Record<string, string> = { caseId: CASE_ID }) => {
    const ctx = {
      getHandler: () => Routes.prototype[handler],
      getClass: () => Routes,
      switchToHttp: () => ({ getRequest: () => ({ actor: who, params }) }),
    } as unknown as ExecutionContext;
    return guard.canActivate(ctx);
  };
  return { recorded, run };
}

const SA = actor({ platform: ['SUPER_ADMIN'] });
const AUD = actor({ platform: ['AUDITOR'] });
const NONE = actor();
const PO = actor({ dept: { [D1]: ['POLICE_OFFICER'] } });
const DA = actor({ dept: { [D1]: ['DEPARTMENT_ADMIN'] } });
const PO_READ_ONLY = actor({ readOnly: { [D1]: ['POLICE_OFFICER'] } }); // D-3: department INACTIVE

const is = (status: number, code: string) => (e: { httpStatus?: number; code?: string }) => e.httpStatus === status && e.code === code;

test('T-GUARD-U1 caseParam: SA, AUDITOR and a role-less user get 404 CASE_NOT_FOUND on every case route, audited with the canonical id', async () => {
  for (const [name, who] of [['SA', SA], ['AUDITOR', AUD], ['no role', NONE]] as const) {
    for (const handler of ['read', 'update', 'lead', 'addMember'] as const) {
      const h = harness();
      await assert.rejects(h.run(handler, who, { caseId: CASE_ID.toUpperCase() }), is(404, 'CASE_NOT_FOUND'), `${name} ${handler}`);
      assert.equal(h.recorded.length, 1, `${name} ${handler}: one DENIED row`);
      const e = h.recorded[0];
      assert.equal(e.outcome, 'DENIED');
      assert.equal(e.reasonCode, 'PERMISSION_DENIED');
      assert.equal(e.caseId, CASE_ID, 'canonical (lowercase) id, as the route pipe passes it on (F-1)');
      assert.equal(e.resourceType, 'CASE');
      assert.equal(e.resourceId, CASE_ID);
      assert.equal((e.metadata as Record<string, unknown>).permission, Reflect.getMetadata('abhilekh:required-permission', Routes.prototype[handler]).permission);
    }
  }
});

test('T-GUARD-U2 caseParam: a malformed id is 400 for every caller, before any authorization answer; nothing audited', async () => {
  for (const who of [SA, AUD, NONE, PO, DA]) {
    for (const bad of ['not-a-uuid', `${CASE_ID}x`, '', '123']) {
      const h = harness();
      await assert.rejects(h.run('read', who, { caseId: bad }), is(400, 'VALIDATION_FAILED'));
      assert.equal(h.recorded.length, 0);
    }
    const h = harness();
    await assert.rejects(h.run('read', who, {}), is(400, 'VALIDATION_FAILED'), 'missing parameter');
  }
});

test('T-GUARD-U3 caseParam: anyone who could read some case reaches the CasePolicy, even without the route permission; nothing audited', async () => {
  // The guard never authorizes a case action: it only refuses callers no case could ever admit.
  const cases: Array<[string, ReturnType<typeof actor>, Handler]> = [
    ['PO on case:read', PO, 'read'],
    ['PO on case:update (only a LEAD/INVESTIGATOR row grants it: the policy decides)', PO, 'update'],
    ['PO on case.lead:assign (no member role carries it; PO could still read a case → 403 from the policy)', PO, 'lead'],
    ['DA on case.member:manage', DA, 'addMember'],
    ['DA on case.lead:assign', DA, 'lead'],
    ['D-3 read-only PO on case:read', PO_READ_ONLY, 'read'],
    ['D-3 read-only PO on case:update (→ 409 DEPARTMENT_INACTIVE from the policy, U-1)', PO_READ_ONLY, 'update'],
  ];
  for (const [name, who, handler] of cases) {
    const h = harness();
    assert.equal(await h.run(handler, who), true, name);
    assert.equal(h.recorded.length, 0, name);
  }
});

test('T-GUARD-U4 declaration errors are refused (403), never decided: caseParam on a non-CASE permission, or with departmentParam', async () => {
  for (const handler of ['misdeclared', 'both'] as const) {
    for (const who of [SA, PO, DA]) {
      const h = harness();
      await assert.rejects(h.run(handler, who, { caseId: CASE_ID, departmentId: D1 }), is(403, 'PERMISSION_DENIED'), handler);
      assert.equal(h.recorded.length, 0);
    }
  }
});

test('T-GUARD-U5 without caseParam: a permission no role could carry → 403 audited (SA lists cases); undeclared handler → 403', async () => {
  const h = harness();
  await assert.rejects(h.run('list', SA, {}), is(403, 'PERMISSION_DENIED'));
  assert.deepEqual(h.recorded.map((e) => [e.action, e.outcome, e.reasonCode, e.caseId ?? null]), [['case.read', 'DENIED', 'PERMISSION_DENIED', null]]);
  const ok = harness();
  assert.equal(await ok.run('list', PO, {}), true);
  const none = harness();
  await assert.rejects(none.run('undeclared', SA, {}), is(403, 'PERMISSION_DENIED'));
  assert.equal(none.recorded.length, 0);
});
