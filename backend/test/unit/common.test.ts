// B-COMMON-U (Phase 6 M5): If-Match parsing and paging/sorting helpers (no network).
import test from 'node:test';
import assert from 'node:assert/strict';
import { etag, parseIfMatch } from '../../src/platform/common/http/if-match';
import { orderBy, paging } from '../../src/platform/common/http/paging';

test('B-COMMON-U01 If-Match: missing → 428, malformed → 412, quoted, weak and bare numbers parse', () => {
  const code = (h: string | undefined) => { try { return parseIfMatch(h); } catch (e) { return (e as { httpStatus: number }).httpStatus; } };
  assert.equal(code(undefined), 428);
  assert.equal(code(''), 428);
  assert.equal(code('"abc"'), 412);
  assert.equal(code('*'), 412, 'a wildcard is not a version');
  assert.equal(code('"3"'), 3);
  assert.equal(code('W/"7"'), 7);
  assert.equal(code('12'), 12);
  assert.equal(etag(4), '"4"');
});

test('B-COMMON-U02 sorting: allowed fields only, descending prefix, id tiebreaker; paging defaults', () => {
  assert.deepEqual(orderBy('-name,code', { name: 'name', code: 'code' }, 'code'), [{ name: 'desc' }, { code: 'asc' }, { id: 'asc' }]);
  assert.deepEqual(orderBy(undefined, { code: 'code' }, 'code'), [{ code: 'asc' }, { id: 'asc' }]);
  assert.throws(() => orderBy('password', { code: 'code' }, 'code'), (e: { code: string }) => e.code === 'INVALID_SORT');
  assert.deepEqual(paging({}), { take: 20, skip: 0, limit: 20, offset: 0 });
});
