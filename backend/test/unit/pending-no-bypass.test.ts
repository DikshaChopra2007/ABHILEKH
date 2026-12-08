// T-AUTHZ-U22 (Phase 6 final verification, 2026-12-07): the approved M5/M6 acceptance criterion
// "a code check that the PENDING refusal has no bypass parameter" (R-11a, R-13; rules 14 and 15).
//
//   1. Behaviour: every rule that refuses a PENDING_PROVISIONING target does so for EVERY actor
//      (a Super Admin included) and every other argument value.
//   2. Shape: the rule functions keep their fixed parameter lists, so no optional flag can be added
//      silently, and no identifier anywhere in src/ looks like a PENDING bypass.
//   3. Writers: memberships and grants are written only by the two narrow PENDING writers
//      (provisioning TX1 and the Super Admin bootstrap, both in user-provisioning.service.ts) and by
//      the two guarded services, which call the refusing rule before writing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import {
  canAddExistingMember, canChangeAccountStatus, canEndMembership, canGrantRole, canRevokeRole, type TargetSnapshot,
} from '../../src/security/authorization/admin-rules';
import { ROLE_CODES } from '../../src/security/authorization/roles';
import type { AuthorizationSubject } from '../../src/security/authorization/subject';

const D1 = 'd1';
const SA: AuthorizationSubject = { userId: 'actor', platformRoles: new Set(['SUPER_ADMIN']), departmentRoles: new Map([[D1, new Set(['DEPARTMENT_ADMIN'])]]), readOnlyDepartmentRoles: new Map() };
const DA: AuthorizationSubject = { userId: 'actor', platformRoles: new Set(), departmentRoles: new Map([[D1, new Set(['DEPARTMENT_ADMIN'])]]), readOnlyDepartmentRoles: new Map() };
const PENDING: TargetSnapshot = { userId: 'target', status: 'PENDING_PROVISIONING', activeGrants: [], activeMembershipDepartmentIds: [D1] };
const refusedNotActive = (d: { kind: string; reason?: string }) => d.kind !== 'ALLOW';

test('T-AUTHZ-U22a a PENDING target is refused by every write rule, for every actor and argument (no bypass)', () => {
  for (const actor of [SA, DA]) {
    for (const deptActive of [true, false]) {
      for (const role of ROLE_CODES) {
        for (const dept of [null, D1]) {
          assert.ok(refusedNotActive(canGrantRole(actor, PENDING, role, dept, deptActive)), `canGrantRole ${role}@${dept}`);
          assert.ok(refusedNotActive(canRevokeRole(actor, PENDING, role, dept)), `canRevokeRole ${role}@${dept}`);
        }
      }
      assert.ok(refusedNotActive(canAddExistingMember(actor, PENDING, deptActive)), 'canAddExistingMember');
    }
    assert.ok(refusedNotActive(canEndMembership(actor, PENDING, D1)), 'canEndMembership');
    assert.ok(refusedNotActive(canChangeAccountStatus(actor, PENDING, 'DEACTIVATED')), 'deactivate');
    assert.ok(refusedNotActive(canChangeAccountStatus(actor, PENDING, 'ACTIVE')), 'activate');
  }
  // For a Super Admin (who passes every authority check) the refusal is exactly the R-11a code.
  assert.deepEqual(canGrantRole(SA, PENDING, 'POLICE_OFFICER', D1, true), { kind: 'CONFLICT', reason: 'NOT_ACTIVE' });
  assert.deepEqual(canAddExistingMember(SA, PENDING, true), { kind: 'CONFLICT', reason: 'NOT_ACTIVE' });
});

test('T-AUTHZ-U22b the rule signatures are fixed: no optional bypass parameter can be passed', () => {
  // Function.length counts declared parameters (before the first default); a new flag changes it.
  assert.equal(canGrantRole.length, 5);
  assert.equal(canRevokeRole.length, 4);
  assert.equal(canAddExistingMember.length, 3);
  assert.equal(canEndMembership.length, 3);
  assert.equal(canChangeAccountStatus.length, 3);
});

const SRC = join(__dirname, '..', '..', '..', 'src');
function sources(): Array<{ file: string; text: string }> {
  const out: Array<{ file: string; text: string }> = [];
  const walk = (d: string) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else if (p.endsWith('.ts')) out.push({ file: relative(SRC, p).replace(/\\/g, '/'), text: readFileSync(p, 'utf8') }); } };
  walk(SRC);
  return out;
}

test('T-AUTHZ-U22c no identifier in src/ looks like a PENDING bypass', () => {
  const pattern = /\b(allow|skip|ignore|bypass|force|permit)_?(pending|status)\w*|\bbypass\w*\s*[:=?]/i;
  const hits = sources().flatMap(({ file, text }) => text.split('\n').map((l, i) => ({ file, line: i + 1, l }))
    .filter(({ l }) => !/^\s*(\/\/|\*)/.test(l) && pattern.test(l)));
  assert.deepEqual(hits, [], 'no bypass-like identifier outside comments');
});

test('T-AUTHZ-U22d memberships and grants are written only by the narrow PENDING writers and the guarded services', () => {
  const writers = /\b(departmentMembership|userRoleAssignment)\.create\(|\bdepartmentMembership\.update\(\{[^}]*status: 'ACTIVE'/;
  const files = sources().filter(({ text }) => text.split('\n').some((l) => writers.test(l))).map((f) => f.file).sort();
  assert.deepEqual(files, [
    'modules/departments/memberships.service.ts', // addExisting: canAddExistingMember first (rule 15)
    'modules/users/role-assignment.service.ts', // grant: canGrantRole first (rule 15)
    'modules/users/user-provisioning.service.ts', // TX1 and bootstrap: the two narrow PENDING writers (R-11a)
  ]);
  const text = (f: string) => sources().find((x) => x.file === f)!.text;
  assert.match(text('modules/departments/memberships.service.ts'), /requireAllowed\(canAddExistingMember\(/);
  assert.match(text('modules/users/role-assignment.service.ts'), /requireAllowed\(canGrantRole\(/);
});
