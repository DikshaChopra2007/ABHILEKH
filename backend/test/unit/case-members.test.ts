// T-CASE-U11…U14 (Phase 7 M3): signed cursors, membership DTO rules, the 422 body (no network).
import test from 'node:test';
import assert from 'node:assert/strict';
import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { signCursor, verifyCursor } from '../../src/platform/common/http/cursor';
import { AddMemberDto, AssignLeadDto, ASSIGNABLE_CASE_ROLES, ChangeMemberDto, HistoryQueryDto, RemoveMemberDto } from '../../src/modules/cases/case-members.dto';
import { UserNotEligibleError } from '../../src/modules/cases/case-members.service';
import { CASE_ROLES } from '../../src/security/authorization/case-role-matrix';

const KEY = Buffer.from('unit-test-cursor-key-0123456789abcdef');
const U = '0f7c1e9a-3b6d-4c2e-9a1f-5d8e7b6a4c3f';
const fails = (cls: new () => object, body: object): string[] =>
  validateSync(plainToInstance(cls, body), { whitelist: true, forbidNonWhitelisted: true }).map((e) => e.property);

test('T-CASE-U11 cursors: round trip; tampered body or MAC, another scope or key, malformed → INVALID_CURSOR', () => {
  const c = signCursor(KEY, 'case-history:a', { id: '42' });
  assert.deepEqual(verifyCursor(KEY, 'case-history:a', c), { id: '42' });
  const [body, mac] = c.split('.');
  const forged = `${Buffer.from(JSON.stringify({ id: '1' })).toString('base64url')}.${mac}`;
  for (const [key, scope, cur] of [
    [KEY, 'case-history:a', forged], [KEY, 'case-history:b', c], [Buffer.from('another-key-another-key-another-key'), 'case-history:a', c],
    [KEY, 'case-history:a', body], [KEY, 'case-history:a', `${body}.${mac}.x`], [KEY, 'case-history:a', `${body}.!!`], [KEY, 'case-history:a', ''],
  ] as Array<[Buffer, string, string]>) {
    assert.throws(() => verifyCursor(key, scope, cur), (e: { code?: string; httpStatus?: number }) => e.code === 'INVALID_CURSOR' && e.httpStatus === 400, cur);
  }
});

test('T-CASE-U12 member DTOs: LEAD_INVESTIGATOR never through /members; reasons 1–500 code points, not blank, no NUL', () => {
  assert.deepEqual([...ASSIGNABLE_CASE_ROLES].sort(), CASE_ROLES.filter((r) => r !== 'LEAD_INVESTIGATOR').sort());
  assert.deepEqual(fails(AddMemberDto, { userId: U, caseRole: 'REVIEWER', viaDepartmentId: U }), []);
  assert.deepEqual(fails(AddMemberDto, { userId: U, caseRole: 'LEAD_INVESTIGATOR', viaDepartmentId: U }), ['caseRole']);
  assert.deepEqual(fails(AddMemberDto, { userId: U, caseRole: 'REVIEWER', viaDepartmentId: U, assignedBy: U }), ['assignedBy']);
  assert.deepEqual(fails(AddMemberDto, { userId: U, caseRole: 'REVIEWER', viaDepartmentId: U, responsibility: '😀'.repeat(500) }), []);
  assert.deepEqual(fails(AddMemberDto, { userId: U, caseRole: 'REVIEWER', viaDepartmentId: U, responsibility: '😀'.repeat(501) }), ['responsibility']);
  assert.deepEqual(fails(ChangeMemberDto, { caseRole: 'LEAD_INVESTIGATOR' }), ['caseRole']);
  assert.deepEqual(fails(ChangeMemberDto, { caseRole: null }), ['caseRole']);
  assert.deepEqual(fails(ChangeMemberDto, { responsibility: null }), []);
  for (const reason of ['', '   ', 'a\u0000b', 'x'.repeat(501)]) assert.deepEqual(fails(RemoveMemberDto, { reason }), ['reason'], JSON.stringify(reason));
  assert.deepEqual(fails(RemoveMemberDto, { reason: 'x'.repeat(500) }), []);
  const lead = { newLeadUserId: U, viaDepartmentId: U, previousLeadNewRole: 'INVESTIGATOR', reason: 'Transfer' };
  assert.deepEqual(fails(AssignLeadDto, lead), []);
  assert.deepEqual(fails(AssignLeadDto, { ...lead, previousLeadNewRole: 'CONTRIBUTOR' }), ['previousLeadNewRole']);
  assert.deepEqual(fails(AssignLeadDto, { ...lead, reason: undefined }), ['reason']);
});

test('T-CASE-U13 history query: eventType multi (comma or repeated), known types only; limit 1–200', () => {
  const q = plainToInstance(HistoryQueryDto, { eventType: ['MEMBER_ADDED,LEAD_CHANGED', 'CASE_CREATED'], limit: '200' });
  assert.deepEqual(validateSync(q), []);
  assert.deepEqual(q.eventType, ['MEMBER_ADDED', 'LEAD_CHANGED', 'CASE_CREATED']);
  assert.deepEqual(fails(HistoryQueryDto, { eventType: 'NOPE' }), ['eventType']);
  assert.deepEqual(fails(HistoryQueryDto, { limit: '201' }), ['limit']);
  assert.deepEqual(fails(HistoryQueryDto, { limit: '0' }), ['limit']);
});

test('T-CASE-U14 422 USER_NOT_ELIGIBLE carries the reason code in errors[0].code, naming the field', () => {
  const e = new UserNotEligibleError('CROSS_DEPARTMENT_NOT_ALLOWED', 'userId');
  assert.deepEqual([e.httpStatus, e.code, e.fieldErrors?.[0].field, e.fieldErrors?.[0].code], [422, 'USER_NOT_ELIGIBLE', 'userId', 'CROSS_DEPARTMENT_NOT_ALLOWED']);
});
