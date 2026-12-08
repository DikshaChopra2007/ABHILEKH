// T-AUTHZ-20 and T-MATRIX-E (Phase 6 M8) on the isolated test stack.
//
// T-AUTHZ-20 route coverage: every route of the APPLICATION (no test modules) is
// either @Public() or declares exactly one known permission with an audit action
// (SELF permissions excepted, AUTHORIZATION_DESIGN §9). A new undeclared route fails this test.
//
// T-MATRIX-E: the persona × endpoint table below is the expected answer for nine
// personas against every Phase 6 administration route, over real HTTP. Request
// bodies are deliberately incomplete so an ALLOWED call stops at validation (400)
// or the If-Match check (428) and changes nothing; a refused call stops at the
// guard (403) or at the department / user visibility check (404).
import test from 'node:test';
import assert from 'node:assert/strict';
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { ModulesContainer } from '@nestjs/core';
import { PrismaService } from '../../src/platform/database/prisma.service';
import { IS_PUBLIC } from '../../src/platform/common/http/public.decorator';
import { REQUIRED_PERMISSION, type PermissionRequirement } from '../../src/security/authorization/require-permission.decorator';
import { isPermission, scopeOf } from '../../src/security/authorization/permissions';
import type { RoleCode } from '../../src/security/authorization/roles';
import { startFakeIssuer, type FakeIssuer } from '../support/fake-issuer';
import { cleanupSyntheticUsers, fixtures, type FxUser } from '../support/fixtures';
import { ensureTestEnvironment, startApp, testConfig, type RunningApp } from '../support/test-app';

let fake: FakeIssuer;
let s: RunningApp;
let db: PrismaService['client'];

test.before(async () => {
  await ensureTestEnvironment(); // marker check + stubs before anything connects (test-environment.ts)
  fake = await startFakeIssuer();
  s = await startApp(testConfig({ OIDC_ISSUER: fake.issuer, HEALTH_STARTUP_GRACE_MS: '0' }));
  db = s.app.get(PrismaService).client;
});
test.after(async () => {
  if (db) await cleanupSyntheticUsers(db); // BL-P5-14
  await s.close(); await fake.close();
});

test('T-AUTHZ-20 every application route is @Public() or declares one known permission (+ audit action unless SELF)', () => {
  const routes: string[] = [];
  for (const mod of s.app.get(ModulesContainer).values()) {
    for (const wrapper of mod.controllers.values()) {
      const ctrl = wrapper.metatype as (new (...a: unknown[]) => unknown) | undefined;
      if (!ctrl) continue;
      const base = String(Reflect.getMetadata(PATH_METADATA, ctrl) ?? '');
      const classPublic = Reflect.getMetadata(IS_PUBLIC, ctrl) === true;
      for (const name of Object.getOwnPropertyNames(ctrl.prototype)) {
        const handler: unknown = (ctrl.prototype as Record<string, unknown>)[name];
        if (name === 'constructor' || typeof handler !== 'function') continue;
        const method = Reflect.getMetadata(METHOD_METADATA, handler as object) as RequestMethod | undefined;
        if (method === undefined) continue;
        const route: string = `${RequestMethod[method]} /${base}/${String(Reflect.getMetadata(PATH_METADATA, handler as object) ?? '')}`.replace(/\/+/g, '/').replace(/\/$/, '');
        routes.push(route);
        if (classPublic || Reflect.getMetadata(IS_PUBLIC, handler as object) === true) continue;
        const req = Reflect.getMetadata(REQUIRED_PERMISSION, handler as object) as PermissionRequirement | undefined;
        assert.ok(req && isPermission(req.permission), `${route} (${ctrl.name}.${name}) declares no known permission (P-12)`);
        if (scopeOf(req.permission) !== 'SELF') assert.ok(req.audit, `${route} needs an audit action for its DENIED rows`);
        if (req.departmentParam) assert.equal(scopeOf(req.permission), 'DEPARTMENT', `${route}: departmentParam needs a DEPARTMENT permission`);
      }
    }
  }
  // The Phase 6 administration surface (API_DESIGN §4–§6) is all registered.
  for (const r of ['GET /users', 'POST /users', 'GET /users/:userId', 'PATCH /users/:userId', 'POST /users/:userId/deactivate',
    'POST /users/:userId/activate', 'POST /users/:userId/provisioning/retry', 'POST /users/:userId/credential-reset',
    'POST /users/:userId/identity-sync', 'GET /users/:userId/role-assignments', 'POST /users/:userId/role-assignments',
    'POST /users/:userId/role-assignments/:assignmentId/revoke', 'GET /roles', 'GET /departments', 'POST /departments',
    'GET /departments/:departmentId', 'PATCH /departments/:departmentId', 'POST /departments/:departmentId/deactivate',
    'POST /departments/:departmentId/reactivate', 'GET /departments/:departmentId/memberships',
    'POST /departments/:departmentId/memberships', 'POST /departments/:departmentId/memberships/:membershipId/end']) {
    assert.ok(routes.includes(r), `missing route ${r}`);
  }
});

type Persona = 'SA' | 'AUD' | 'DA' | 'DA_OTHER' | 'IO' | 'PO' | 'FE' | 'PR' | 'CA';
const PERSONAS: Persona[] = ['SA', 'AUD', 'DA', 'DA_OTHER', 'IO', 'PO', 'FE', 'PR', 'CA'];
const OPS: Persona[] = ['IO', 'PO', 'FE', 'PR', 'CA'];
const OPS_ROLE: Record<string, RoleCode> = { IO: 'INVESTIGATING_OFFICER', PO: 'POLICE_OFFICER', FE: 'FORENSIC_EXPERT', PR: 'PROSECUTOR', CA: 'COURT_AUTHORITY' };

/** Expected status per persona; `ops` sets the five operational personas at once. */
const row = (e: Partial<Record<Persona | 'ops', number>>): Record<Persona, number> =>
  Object.fromEntries(PERSONAS.map((p) => [p, e[p] ?? (OPS.includes(p) ? e.ops : undefined) ?? 403])) as Record<Persona, number>;

test('T-MATRIX-E persona × endpoint: 9 personas × 21 Phase 6 routes', async () => {
  const fx = fixtures(db);
  const d = await fx.department(); const dOther = await fx.department();
  const who: Record<Persona, FxUser> = {
    SA: await fx.persona(['SUPER_ADMIN']),
    AUD: await fx.persona(['AUDITOR']),
    DA: await fx.persona(['DEPARTMENT_ADMIN'], [d.id]),
    DA_OTHER: await fx.persona(['DEPARTMENT_ADMIN'], [dOther.id]),
    ...Object.fromEntries(await Promise.all(OPS.map(async (p) => [p, await fx.persona([OPS_ROLE[p]], [d.id])]))),
  } as Record<Persona, FxUser>;
  const target = await fx.persona(['POLICE_OFFICER'], [d.id]);
  const membership = (await db.departmentMembership.findFirstOrThrow({ where: { userId: target.id, departmentId: d.id } })).id;
  const grant = (await db.userRoleAssignment.findFirstOrThrow({ where: { userId: target.id } })).id;
  const D = `/api/v1/departments/${d.id}`;
  const U = `/api/v1/users/${target.id}`;

  const table: Array<{ m: string; path: string; body?: unknown; expect: Record<Persona, number> }> = [
    { m: 'GET', path: '/api/v1/me', expect: row({ SA: 200, AUD: 200, DA: 200, DA_OTHER: 200, ops: 200 }) },
    { m: 'GET', path: '/api/v1/roles', expect: row({ SA: 200, AUD: 200, DA: 200, DA_OTHER: 200, ops: 200 }) },
    { m: 'GET', path: '/api/v1/departments', expect: row({ SA: 200, DA: 200, DA_OTHER: 200, ops: 200 }) },
    { m: 'POST', path: '/api/v1/departments', body: {}, expect: row({ SA: 400 }) },
    { m: 'GET', path: D, expect: row({ SA: 200, DA: 200, DA_OTHER: 404, ops: 200 }) },
    { m: 'PATCH', path: D, body: {}, expect: row({ SA: 428 }) },
    { m: 'POST', path: `${D}/deactivate`, body: {}, expect: row({ SA: 400 }) },
    { m: 'POST', path: `${D}/reactivate`, body: {}, expect: row({ SA: 400 }) },
    { m: 'GET', path: `${D}/memberships`, expect: row({ SA: 200, DA: 200, DA_OTHER: 404 }) },
    { m: 'POST', path: `${D}/memberships`, body: {}, expect: row({ SA: 400 }) },
    { m: 'POST', path: `${D}/memberships/${membership}/end`, body: {}, expect: row({ SA: 400, DA: 400, DA_OTHER: 404 }) },
    { m: 'GET', path: '/api/v1/users', expect: row({ SA: 200, DA: 200, DA_OTHER: 200 }) },
    { m: 'POST', path: '/api/v1/users', body: {}, expect: row({ SA: 400, DA: 400, DA_OTHER: 400 }) },
    { m: 'GET', path: U, expect: row({ SA: 200, DA: 200, DA_OTHER: 404 }) },
    { m: 'PATCH', path: U, body: {}, expect: row({ SA: 428, DA: 428, DA_OTHER: 428 }) },
    { m: 'POST', path: `${U}/deactivate`, body: {}, expect: row({ SA: 400 }) },
    { m: 'POST', path: `${U}/activate`, body: {}, expect: row({ SA: 400 }) },
    { m: 'POST', path: `${U}/provisioning/retry`, expect: row({ SA: 409, DA: 409, DA_OTHER: 404 }) },
    { m: 'GET', path: `${U}/role-assignments`, expect: row({ SA: 200, DA: 200, DA_OTHER: 404 }) },
    { m: 'POST', path: `${U}/role-assignments`, body: {}, expect: row({ SA: 400, DA: 400, DA_OTHER: 400 }) },
    { m: 'POST', path: `${U}/role-assignments/${grant}/revoke`, body: {}, expect: row({ SA: 400, DA: 400, DA_OTHER: 400 }) },
  ];

  const mismatches: string[] = [];
  for (const t of table) {
    for (const p of PERSONAS) {
      const token = await fake.token({ sub: who[p].sub });
      const r = await fetch(s.url(t.path), {
        method: t.m,
        headers: { authorization: `Bearer ${token}`, ...(t.body !== undefined ? { 'content-type': 'application/json' } : {}) },
        body: t.body !== undefined ? JSON.stringify(t.body) : undefined,
      });
      await r.arrayBuffer();
      if (r.status !== t.expect[p]) mismatches.push(`${p.padEnd(8)} ${t.m} ${t.path.replace(d.id, ':d').replace(target.id, ':u')} → ${r.status}, expected ${t.expect[p]}`);
    }
  }
  assert.deepEqual(mismatches, [], `persona × endpoint mismatches:\n${mismatches.join('\n')}`);
  // Nothing changed for the target: allowed calls stopped at validation or If-Match.
  assert.equal(await db.userRoleAssignment.count({ where: { userId: target.id, revokedAt: null } }), 1);
  assert.equal((await db.user.findUniqueOrThrow({ where: { id: target.id } })).rowVersion, 1);
});
