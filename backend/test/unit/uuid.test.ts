// T-SEC-UUID-U (security remediation F-1/F-2/F-3, 2026-12-08): canonical UUIDs (no network).
import test from 'node:test';
import assert from 'node:assert/strict';
import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { IsUUID, validateSync } from 'class-validator';
import { CanonicalUuid, canonicalUuid, isUuidShape, sameId, UuidParamPipe } from '../../src/platform/common/validation/uuid';
import { notSelf } from '../../src/security/authorization/admin-rules';
import type { AuthorizationSubject } from '../../src/security/authorization/subject';

const ID = '0f7c1e9a-3b6d-4c2e-9a1f-5d8e7b6a4c3f';
const UPPER = ID.toUpperCase();
const MIXED = [...ID].map((ch, i) => (i % 2 ? ch.toUpperCase() : ch)).join('');

test('T-SEC-UUID-U01 canonicalUuid lowercases UUIDs only; malformed values pass through unchanged', () => {
  for (const v of [ID, UPPER, MIXED]) assert.equal(canonicalUuid(v), ID);
  for (const v of ['NOT-A-UUID', `${UPPER}X`, ` ${UPPER}`, `{${UPPER}}`, UPPER.replace(/-/g, ''), '', 'ABC']) {
    assert.equal(canonicalUuid(v), v, `unchanged: ${v}`);
    assert.equal(isUuidShape(v), false);
  }
  for (const v of [null, undefined, 42, [UPPER], { id: UPPER }]) assert.deepEqual(canonicalUuid(v), v);
});

test('T-SEC-UUID-U02 sameId ignores letter case only', () => {
  assert.ok(sameId(ID, UPPER) && sameId(MIXED, UPPER) && sameId(ID, ID));
  assert.ok(!sameId(ID, '1f7c1e9a-3b6d-4c2e-9a1f-5d8e7b6a4c3f'));
  assert.ok(!sameId(ID, null) && !sameId(undefined, ID) && !sameId(null, null));
  assert.ok(!sameId('abc', 'ABC'), 'non-UUIDs are compared exactly');
});

class Dto {
  @CanonicalUuid() @IsUUID('all')
  userId!: string;
}

test('T-SEC-UUID-U03 @CanonicalUuid: canonical value after transform; malformed still refused by @IsUUID', () => {
  for (const v of [UPPER, MIXED, ID]) {
    const d = plainToInstance(Dto, { userId: v });
    assert.equal(d.userId, ID);
    assert.deepEqual(validateSync(d), []);
  }
  const bad = plainToInstance(Dto, { userId: `${UPPER}Z` });
  assert.equal(bad.userId, `${UPPER}Z`, 'not altered');
  assert.equal(validateSync(bad).length, 1);
});

test('T-SEC-UUID-U04 UuidParamPipe: same 400 as ParseUUIDPipe; returns the canonical form; version option kept', async () => {
  const any = new UuidParamPipe();
  const v4 = new UuidParamPipe({ version: '4' });
  const meta = { type: 'param' as const, data: 'id' };
  assert.equal(await any.transform(UPPER, meta), ID);
  assert.equal(await v4.transform(MIXED, meta), ID);
  await assert.rejects(any.transform('not-a-uuid', meta), (e: { getStatus?: () => number }) => e.getStatus?.() === 400);
  const v1 = 'C232AB00-9414-11EC-B3C8-9F6BDECED846';
  assert.equal(await any.transform(v1, meta), v1.toLowerCase(), 'any version on case routes (D-M2-4)');
  await assert.rejects(v4.transform(v1, meta), (e: { getStatus?: () => number }) => e.getStatus?.() === 400, 'version 4 only on Phase 5/6 routes, as before');
});

test('T-SEC-UUID-U05 rule 1 (notSelf) holds for every spelling of the actor id; another user is allowed', () => {
  const actor = { userId: ID } as AuthorizationSubject;
  for (const t of [ID, UPPER, MIXED]) assert.deepEqual(notSelf(actor, { userId: t }).kind, 'FORBIDDEN', t);
  assert.equal(notSelf(actor, { userId: '1f7c1e9a-3b6d-4c2e-9a1f-5d8e7b6a4c3f' }).kind, 'ALLOW');
  assert.equal(notSelf({ userId: UPPER } as AuthorizationSubject, { userId: ID }).kind, 'FORBIDDEN', 'either side may be non-canonical');
});
