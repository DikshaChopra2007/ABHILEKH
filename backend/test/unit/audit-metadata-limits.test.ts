// B-AUD-U01…U05 (Phase 6 final verification, approved 2026-12-08): the global 500-character
// limit on audit metadata strings, and its single narrow exception: department.update
// descriptionBefore / descriptionAfter are kept whole up to 2000 characters (the API maximum
// for a department description) and refused above it, never cut.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { CreateDepartmentDto, UpdateDepartmentDto } from '../../src/modules/departments/departments.dto';
import { AuditMetadataTooLongError, LONG_STRING_LIMITS, sanitizeMetadata } from '../../src/security/audit/audit.service';

const desc = (n: number, ch = 'd') => ch.repeat(n);

test('B-AUD-U01 department.update descriptionBefore / descriptionAfter are kept whole at 500, 501–2000 and exactly 2000 characters', () => {
  for (const n of [1, 499, 500, 501, 1000, 1999, 2000]) {
    const m = sanitizeMetadata('department.update', { fields: ['description'], descriptionBefore: desc(n, 'b'), descriptionAfter: desc(n, 'a') }) as Record<string, string>;
    assert.equal(m.descriptionBefore, desc(n, 'b'), `before, ${n} characters`);
    assert.equal(m.descriptionAfter, desc(n, 'a'), `after, ${n} characters`);
  }
  // Characters, not bytes: 2000 Devanagari characters are kept whole too.
  const hindi = 'अ'.repeat(2000);
  assert.equal((sanitizeMetadata('department.update', { descriptionAfter: hindi }) as Record<string, string>).descriptionAfter, hindi);
});

test('B-AUD-U02 a description value above 2000 characters is refused, not cut', () => {
  for (const key of ['descriptionBefore', 'descriptionAfter']) {
    assert.throws(() => sanitizeMetadata('department.update', { [key]: desc(2001) }), (e: unknown) =>
      e instanceof AuditMetadataTooLongError && e.action === 'department.update' && e.key === key && e.limit === 2000);
    assert.throws(() => sanitizeMetadata('department.update', { [key]: desc(5000) }), AuditMetadataTooLongError);
  }
});

test('B-AUD-U03 null is kept for a description that was or becomes empty', () => {
  assert.deepEqual(sanitizeMetadata('department.update', { fields: ['description'], descriptionBefore: null, descriptionAfter: 'Cyber unit' }),
    { fields: ['description'], descriptionBefore: null, descriptionAfter: 'Cyber unit' });
  assert.deepEqual(sanitizeMetadata('department.update', { fields: ['description'], descriptionBefore: 'Cyber unit', descriptionAfter: null }),
    { fields: ['description'], descriptionBefore: 'Cyber unit', descriptionAfter: null });
});

test('B-AUD-U04 every other string stays limited to 500 characters: other keys of department.update, other actions, the same key names elsewhere, array elements', () => {
  const long = desc(2000);
  // Other keys of the same action.
  const du = sanitizeMetadata('department.update', { nameBefore: long, nameAfter: long, fields: [long] }) as { nameBefore: string; nameAfter: string; fields: string[] };
  assert.equal(du.nameBefore.length, 500);
  assert.equal(du.nameAfter.length, 500);
  assert.equal(du.fields[0].length, 500, 'array elements keep the global limit');
  // Other actions, including department ones with free text.
  for (const [action, key] of [['department.deactivate', 'reason'], ['department.reactivate', 'reason'], ['department.create', 'name'], ['user.deactivate', 'reason'], ['department.membership_end', 'reason'], ['role.revoke', 'reason']] as const) {
    const m = sanitizeMetadata(action, { [key]: long }) as Record<string, string>;
    assert.equal(m[key].length, 500, `${action}.${key}`);
  }
  // The exception key names are not allow-listed for any other action, so they are dropped there.
  assert.equal(sanitizeMetadata('department.create', { descriptionAfter: long }), undefined);
  assert.equal(sanitizeMetadata('user.update', { descriptionBefore: long, descriptionAfter: long }), undefined);
  // An unknown key gets no exception either (and is dropped by the allow-list).
  assert.equal(sanitizeMetadata('department.update', { description: long }), undefined);
});

test('B-AUD-U05 the exception list is exactly department.update descriptionBefore / descriptionAfter at 2000', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(LONG_STRING_LIMITS)), { 'department.update': { descriptionBefore: 2000, descriptionAfter: 2000 } });
});

// B-AUD-U06…U08 (Unicode defect fix, 2026-12-08): limits count Unicode code points — what the
// API validator and the VARCHAR columns count — not UTF-16 code units (JS `.length`), and a cut
// never splits a surrogate pair (a lone surrogate is invalid in jsonb → the audit insert fails).
const cps = (v: string) => [...v].length;
const hasLoneSurrogate = (v: string) => /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(v);

test('B-AUD-U06 department.update descriptions of 2000 emoji / astral / mixed characters are kept whole (4000 UTF-16 units)', () => {
  const values = ['😀'.repeat(2000), '𠀀'.repeat(2000), 'a'.repeat(1999) + '🙂', '❤️'.repeat(1000), '🇮🇳'.repeat(1000), '👨‍👩‍👧'.repeat(400),
    [...'जाँच case 😀🔍 𠀀 '.repeat(200)].slice(0, 2000).join('')];
  for (const v of values) {
    assert.equal(cps(v), 2000);
    const m = sanitizeMetadata('department.update', { descriptionBefore: v, descriptionAfter: v }) as Record<string, string>;
    assert.equal(m.descriptionBefore, v);
    assert.equal(m.descriptionAfter, v);
  }
});

test('B-AUD-U07 above 2000 code points is still refused for emoji / astral values', () => {
  for (const v of ['😀'.repeat(2001), 'a'.repeat(2000) + '😀', '❤️'.repeat(1001)]) {
    assert.throws(() => sanitizeMetadata('department.update', { descriptionAfter: v }), AuditMetadataTooLongError);
  }
});

test('B-AUD-U08 the global 500 limit cuts at 500 code points and never leaves a lone surrogate', () => {
  const cases = ['a' + '😀'.repeat(499), '😀'.repeat(600), 'a' + '😀'.repeat(600), '𠀀'.repeat(501), 'x'.repeat(499) + '😀😀'];
  for (const v of cases) {
    const m = sanitizeMetadata('department.deactivate', { reason: v }) as Record<string, string>;
    assert.equal(cps(m.reason), Math.min(500, cps(v)));
    assert.ok(v.startsWith(m.reason));
    assert.ok(!hasLoneSurrogate(m.reason), 'no split surrogate pair');
  }
  // a 500-code-point emoji reason (999 UTF-16 units) is kept whole
  const whole = 'a' + '😀'.repeat(499);
  assert.equal((sanitizeMetadata('department.deactivate', { reason: whole }) as Record<string, string>).reason, whole);
  // array elements too
  const arr = sanitizeMetadata('department.update', { fields: ['😀'.repeat(600)] }) as { fields: string[] };
  assert.equal(cps(arr.fields[0]), 500);
  assert.ok(!hasLoneSurrogate(arr.fields[0]));
});

test('B-AUD-U09 department description validation counts code points like VARCHAR(2000): 2000 emoji / ❤️×1000 pass, 2001 or ❤️×1001 fail with MAX_LENGTH', async () => {
  const errs = async (description: unknown) => {
    const u = await validate(plainToInstance(UpdateDepartmentDto, { description }));
    const c = await validate(plainToInstance(CreateDepartmentDto, { code: 'CYB', name: 'Cyber', description }));
    return [u, c].map((e) => e.flatMap((x) => Object.keys(x.constraints ?? {})));
  };
  for (const ok of ['a'.repeat(2000), 'क'.repeat(2000), '😀'.repeat(2000), '❤️'.repeat(1000), 'a'.repeat(1999) + '🙂']) {
    assert.deepEqual(await errs(ok), [[], []]);
  }
  for (const bad of ['a'.repeat(2001), '😀'.repeat(2001), '❤️'.repeat(1001), 'a'.repeat(2000) + '🙂']) {
    assert.deepEqual(await errs(bad), [['maxLength'], ['maxLength']]);
  }
  assert.deepEqual(await errs(null), [[], []], 'null is skipped by @IsOptional on both, as before');
});
