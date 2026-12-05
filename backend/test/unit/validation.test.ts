// B-VAL: mapping of class-validator errors to Problem Details field errors (no network).
import test from 'node:test';
import assert from 'node:assert/strict';
import { flattenValidationErrors } from '../../src/platform/common/validation/validation-pipe';
import { problemType } from '../../src/platform/common/errors/problem';

test('B-VAL-01 field errors: stable codes, nested paths, unknown fields, no values', () => {
  const errors = flattenValidationErrors([
    { property: 'title', constraints: { maxLength: 'title must be shorter than or equal to 20 characters' }, children: [] },
    { property: 'extra', constraints: { whitelistValidation: 'property extra should not exist' }, children: [] },
    { property: 'nested', children: [{ property: 'label', constraints: { isString: 'label must be a string' }, children: [] }] },
  ]);
  assert.deepEqual(errors, [
    { field: 'title', code: 'MAX_LENGTH', message: 'title must be shorter than or equal to 20 characters' },
    { field: 'extra', code: 'UNKNOWN_FIELD', message: 'is not allowed' },
    { field: 'nested.label', code: 'IS_STRING', message: 'label must be a string' },
  ]);
});

test('B-VAL-02 problem type URIs are stable URNs derived from the code', () => {
  assert.equal(problemType('VALIDATION_FAILED'), 'urn:abhilekh:problem:validation-failed');
  assert.equal(problemType('NOT_FOUND'), 'urn:abhilekh:problem:not-found');
});

// B-RES-U: which readiness failures are retried (transient) and which fail immediately.
import { isTransient } from '../../src/platform/health/health.service';

test('B-RES-U01 transient vs genuine failure classification', () => {
  const fetchFailed = (code: string) => Object.assign(new TypeError('fetch failed'), { cause: { code } });
  for (const e of [{ code: 'ECONNREFUSED' }, fetchFailed('UND_ERR_SOCKET'), fetchFailed('ECONNRESET'), { code: 'HTTP_503' }, { name: 'StorageError', code: 'UNAVAILABLE' }, Object.assign(new Error('t'), { name: 'TimeoutError' }), { code: 'EMPTY_REPLY' }]) {
    assert.equal(isTransient(e), true, JSON.stringify(e));
  }
  for (const e of [{ name: 'CheckError', code: 'HTTP_404' }, { name: 'CheckError', code: 'NO_KEYS' }, { name: 'CheckError', code: 'UNEXPECTED_REPLY' }, { name: 'StorageError', code: 'DENIED' }, { name: 'StorageError', code: 'INTEGRITY' }, { code: '28P01' }]) {
    assert.equal(isTransient(e), false, JSON.stringify(e));
  }
});
