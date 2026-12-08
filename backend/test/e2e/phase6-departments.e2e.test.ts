// T-DEPT-E (Phase 6 M5) over real HTTP on the isolated test stack (test
// PostgreSQL; fake OIDC issuer). Departments, memberships, history and D-15
// account deactivation, verified against database rows:
//   - create / update (If-Match 428 / 412) / deactivate / reactivate: SA only;
//   - list and view: SA all (full), DA own (full), operational own (code and name), AUDITOR 403;
//   - add existing (SA only, D-5) and reinstatement (D-5a: no role restored);
//   - end (reason mandatory, D-8): that department's roles only, history rows, primary cleared;
//   - an INACTIVE department refuses new memberships (G-3) and stops DA powers there (D-3);
//   - D-15: deactivation ends every membership and revokes every grant; reactivation restores nothing;
//   - the last-Super-Admin check and concurrent deactivations serialise on the lock.
import test from 'node:test';
import assert from 'node:assert/strict';
import { UserProvisioningService } from '../../src/modules/users/user-provisioning.service';
import { PrismaService } from '../../src/platform/database/prisma.service';
import { AuditService } from '../../src/security/audit/audit.service';
import type { OperationActor } from '../../src/security/auth/operation-actor';
import { takeSuperAdminLock, wouldRemoveLastSuperAdmin } from '../../src/security/authorization/super-admin-lock';
import { startFakeIssuer, type FakeIssuer } from '../support/fake-issuer';
import { cleanupSyntheticUsers, fixtures, type FxUser } from '../support/fixtures';
import { ensureTestEnvironment, startApp, testConfig, type RunningApp } from '../support/test-app';

let fake: FakeIssuer;
let s: RunningApp;
let db: PrismaService['client'];
let fx: ReturnType<typeof fixtures>;
let sa: FxUser;
const SYSTEM: OperationActor = { type: 'SYSTEM', username: 'test' };

test.before(async () => {
  await ensureTestEnvironment(); // marker check + stubs before anything connects (test-environment.ts)
  fake = await startFakeIssuer();
  s = await startApp(testConfig({ OIDC_ISSUER: fake.issuer, HEALTH_STARTUP_GRACE_MS: '0' }));
  db = s.app.get(PrismaService).client;
  fx = fixtures(db);
  sa = await fx.persona(['SUPER_ADMIN']);
});
test.after(async () => {
  if (db) await cleanupSyntheticUsers(db); // BL-P5-14
  await s.close(); await fake.close();
});

async function call(who: FxUser, path: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}) {
  const token = await fake.token({ sub: who.sub });
  const r = await fetch(s.url(path), {
    method: init.method ?? 'GET',
    headers: { authorization: `Bearer ${token}`, ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}), ...init.headers },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : undefined, etag: r.headers.get('etag'), requestId: r.headers.get('x-request-id')! };
}
const auditFor = (requestId: string) => db.auditEvent.findMany({ where: { requestId, action: { not: 'auth.login' } }, orderBy: { id: 'asc' } });
const history = (membershipId: string) => db.departmentMembershipHistory.findMany({ where: { membershipId }, orderBy: { id: 'asc' } });
const uniq = () => Math.random().toString(16).slice(2, 10).toUpperCase();

test('T-DEPT-E01 create: SA 201 + ETag + audit; duplicate code / name (any case) 409; DA 403 audited; bad body 400', async () => {
  const code = `C${uniq()}`;
  const r = await call(sa, '/api/v1/departments', { method: 'POST', body: { code, name: `Cyber ${code}`, description: 'synthetic' } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.etag, '"1"');
  assert.equal(r.body.status, 'ACTIVE');
  const a = await auditFor(r.requestId);
  assert.deepEqual(a.map((x) => [x.action, x.outcome, x.departmentId]), [['department.create', 'SUCCESS', r.body.id]]);

  assert.equal((await call(sa, '/api/v1/departments', { method: 'POST', body: { code, name: `Other ${code}` } })).body.code, 'DEPARTMENT_CODE_TAKEN');
  const dupName = await call(sa, '/api/v1/departments', { method: 'POST', body: { code: `D${uniq()}`, name: `CYBER ${code}`.toLowerCase() } });
  assert.equal(dupName.status, 409);
  assert.equal(dupName.body.code, 'DEPARTMENT_NAME_TAKEN');

  const d = await fx.department();
  const da = await fx.persona(['DEPARTMENT_ADMIN'], [d.id]);
  const denied = await call(da, '/api/v1/departments', { method: 'POST', body: { code: `E${uniq()}`, name: 'x' } });
  assert.equal(denied.status, 403);
  assert.deepEqual((await auditFor(denied.requestId)).map((x) => [x.action, x.outcome]), [['department.create', 'DENIED']]);

  assert.equal((await call(sa, '/api/v1/departments', { method: 'POST', body: { code: 'lower', name: 'x' } })).status, 400);
  assert.equal((await call(sa, '/api/v1/departments', { method: 'POST', body: { code: `F${uniq()}`, name: 'x', status: 'INACTIVE' } })).status, 400, 'server-controlled field');
});

test('T-DEPT-E02 update: If-Match missing 428, stale 412, current 200 with new ETag; code is immutable', async () => {
  const d = await fx.department();
  const path = `/api/v1/departments/${d.id}`;
  const got = await call(sa, path);
  assert.equal(got.status, 200);
  assert.equal(got.etag, '"1"');
  assert.equal((await call(sa, path, { method: 'PATCH', body: { name: `${d.name} renamed` } })).status, 428);
  assert.equal((await call(sa, path, { method: 'PATCH', body: { name: `${d.name} renamed` }, headers: { 'if-match': '"9"' } })).status, 412);
  const ok = await call(sa, path, { method: 'PATCH', body: { name: `${d.name} renamed` }, headers: { 'if-match': got.etag! } });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.etag, '"2"');
  assert.equal(ok.body.name, `${d.name} renamed`);
  assert.equal((await call(sa, path, { method: 'PATCH', body: { code: 'NEWCODE' }, headers: { 'if-match': '"2"' } })).status, 400);
  const a = await auditFor(ok.requestId);
  assert.deepEqual(a.map((x) => [x.action, x.outcome]), [['department.update', 'SUCCESS']]);
});

test('T-DEPT-E02b department.update audit records the complete descriptionBefore / descriptionAfter (up to 2000 characters) for a description change (approved 2026-12-08)', async () => {
  const d = await fx.department(); // created with no description (null)
  const path = `/api/v1/departments/${d.id}`;
  let version = 1;
  const patch = async (body: Record<string, unknown>) => {
    const r = await call(sa, path, { method: 'PATCH', body, headers: { 'if-match': `"${version}"` } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    version += 1;
    const rows = await auditFor(r.requestId);
    assert.deepEqual(rows.map((x) => [x.action, x.outcome, x.resourceType, x.resourceId, x.departmentId]), [['department.update', 'SUCCESS', 'DEPARTMENT', d.id, d.id]]);
    return { body: r.body, metadata: rows[0].metadata as Record<string, unknown> };
  };

  // 1. null → text
  const set = await patch({ description: 'Cyber crime unit' });
  assert.equal(set.body.description, 'Cyber crime unit');
  assert.deepEqual(set.metadata, { fields: ['description'], nameBefore: d.name, nameAfter: d.name, descriptionBefore: null, descriptionAfter: 'Cyber crime unit' });

  // 2. text → other text, together with a name change; the stored value is trimmed, and so is the audited one
  const both = await patch({ name: `${d.name} B`, description: '  Cyber and forensics unit  ' });
  assert.deepEqual(both.metadata, { fields: ['name', 'description'], nameBefore: d.name, nameAfter: `${d.name} B`, descriptionBefore: 'Cyber crime unit', descriptionAfter: 'Cyber and forensics unit' });

  // 3. text → cleared (null and empty string both clear it)
  const cleared = await patch({ description: null });
  assert.equal(cleared.body.description, null);
  assert.deepEqual(cleared.metadata, { fields: ['description'], nameBefore: `${d.name} B`, nameAfter: `${d.name} B`, descriptionBefore: 'Cyber and forensics unit', descriptionAfter: null });

  // 4. a name-only change records no description keys (unchanged behaviour)
  const nameOnly = await patch({ name: `${d.name} C` });
  assert.deepEqual(nameOnly.metadata, { fields: ['name'], nameBefore: `${d.name} B`, nameAfter: `${d.name} C` });

  // 5. (approved 2026-12-08) full values are audited, not cut to 500: exactly 500, 501–2000, exactly 2000
  const v500 = 'a'.repeat(500); const v1500 = 'b'.repeat(1500); const v2000 = 'c'.repeat(2000);
  const to500 = await patch({ description: v500 });
  assert.deepEqual([to500.metadata.descriptionBefore, to500.metadata.descriptionAfter], [null, v500]);
  const to1500 = await patch({ description: v1500 });
  assert.deepEqual([to1500.metadata.descriptionBefore, to1500.metadata.descriptionAfter], [v500, v1500]);
  const to2000 = await patch({ description: v2000 });
  assert.equal(to2000.body.description, v2000);
  assert.equal((to2000.metadata.descriptionBefore as string).length, 1500);
  assert.equal(to2000.metadata.descriptionBefore, v1500);
  assert.equal((to2000.metadata.descriptionAfter as string).length, 2000);
  assert.equal(to2000.metadata.descriptionAfter, v2000);
  // The stored audit row itself holds the complete values (read back from the table).
  const stored = await db.auditEvent.findFirstOrThrow({ where: { action: 'department.update', resourceId: d.id }, orderBy: { id: 'desc' } });
  assert.equal((stored.metadata as Record<string, string>).descriptionAfter, v2000);

  // 6. above 2000 characters: the API refuses (400), nothing changes, no department.update row
  const over = await call(sa, path, { method: 'PATCH', body: { description: 'd'.repeat(2001) }, headers: { 'if-match': `"${version}"` } });
  assert.equal(over.status, 400);
  assert.equal(over.body.code, 'VALIDATION_FAILED');
  assert.deepEqual((await auditFor(over.requestId)).filter((x) => x.action === 'department.update'), []);
  const unchanged = await call(sa, path);
  assert.equal(unchanged.body.description, v2000);
  assert.equal(unchanged.etag, `"${version}"`);

  // 7. a 2000-character description in a multi-byte script (Devanagari, 3 bytes per character in UTF-8),
  //    changed to another one: both complete values are audited
  const hi1 = 'क'.repeat(2000); const hi2 = 'ख'.repeat(2000);
  const toHi1 = await patch({ description: hi1 });
  assert.equal(toHi1.metadata.descriptionAfter, hi1);
  const toHi2 = await patch({ description: hi2 });
  assert.deepEqual([toHi2.metadata.descriptionBefore, toHi2.metadata.descriptionAfter], [hi1, hi2]);
});

// T-DEPT-E02c (Unicode defect fix, 2026-12-08). "Characters" means Unicode code points, as the
// VARCHAR(2000) column counts them; emoji and other astral characters are 2 UTF-16 units in JS.
test('T-DEPT-E02c department descriptions in Hindi, emoji, astral and mixed scripts up to 2000 characters update and are audited whole; over-limit values get 400, never 500', async (t) => {
  const d = await fx.department();
  const path = `/api/v1/departments/${d.id}`;
  let version = 1;
  let current: string | null = null;
  const cp = (v: string) => [...v].length;
  const patch = async (description: string | null) => {
    const r = await call(sa, path, { method: 'PATCH', body: { description }, headers: { 'if-match': `"${version}"` } });
    assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
    version += 1;
    const rows = await auditFor(r.requestId);
    assert.deepEqual(rows.map((x) => [x.action, x.outcome]), [['department.update', 'SUCCESS']]);
    const m = rows[0].metadata as Record<string, unknown>;
    assert.equal(r.body.description, description);
    assert.equal(m.descriptionBefore, current, 'descriptionBefore is the complete previous value');
    assert.equal(m.descriptionAfter, description, 'descriptionAfter is the complete new value');
    assert.equal((await db.department.findUniqueOrThrow({ where: { id: d.id } })).description, description);
    current = description;
  };
  const refused = async (description: string) => {
    const r = await call(sa, path, { method: 'PATCH', body: { description }, headers: { 'if-match': `"${version}"` } });
    assert.equal(r.status, 400, JSON.stringify(r.body).slice(0, 300));
    assert.equal(r.body.code, 'VALIDATION_FAILED');
    assert.deepEqual((await auditFor(r.requestId)).filter((x) => x.action === 'department.update'), []);
    const row = await db.department.findUniqueOrThrow({ where: { id: d.id } });
    assert.equal(row.description, current);
    assert.equal(row.rowVersion, version);
  };

  const mixed2000 = (() => {
    // Hindi (with combining vowel signs), English, emoji, CJK Ext-B: exactly 2000 code points
    const unit = [...'जाँच case 😀🔍 𠀀 '];
    const out: string[] = [];
    while (out.length < 2000) out.push(unit[out.length % unit.length]);
    out[1999] = '𠀀'; // the API trims descriptions: end on a non-space astral character
    return out.join('');
  })();
  const cases: Array<[string, string]> = [
    ['ASCII 2000', 'a'.repeat(2000)],
    ['Hindi 2000', 'क'.repeat(2000)],
    ['emoji 2000 (4000 UTF-16 units)', '😀'.repeat(2000)],
    ['CJK Ext-B astral 2000', '𠀀'.repeat(2000)],
    ['mixed Hindi / English / emoji / astral 2000', mixed2000],
    ['1999 ASCII + 1 emoji (the 2000th character is astral)', 'a'.repeat(1999) + '🙂'],
    ['emoji with variation selectors, 2000 code points (❤️ ×1000)', '❤️'.repeat(1000)],
    ['flags (regional-indicator pairs), 2000 code points', '🇮🇳'.repeat(1000)],
    ['ZWJ family sequences, 2000 code points', '👨‍👩‍👧'.repeat(400)],
  ];
  for (const [name, v] of cases) {
    assert.equal(cp(v), 2000, `${name}: test value is 2000 code points`);
  }

  await t.test('set from null to an emoji description', () => patch('Cyber 😀 unit'));
  for (const [name, v] of cases) await t.test(`change to ${name}`, () => patch(v));
  await t.test('clear (null) after a 2000-character astral value', async () => { await patch('𠀀'.repeat(2000)); await patch(null); });
  await t.test('set again after clearing, short mixed text', () => patch('जाँच 🔍 unit'));
  await t.test('2001 emoji → 400, nothing changes', () => refused('😀'.repeat(2001)));
  await t.test('2000 ASCII + 1 emoji → 400', () => refused('a'.repeat(2000) + '😀'));
  await t.test('❤️ ×1001 (2002 code points, counted 1001 by @MaxLength) → 400, not a database 500', () => refused('❤️'.repeat(1001)));
  await t.test('mixed 2001 → 400', () => refused(mixed2000 + 'क'));
});

test('T-DEPT-E02d create accepts a 2000-character emoji description and refuses 2002 code points with 400', async () => {
  const code = `U${uniq()}`;
  const ok = await call(sa, '/api/v1/departments', { method: 'POST', body: { code, name: `Unicode ${code}`, description: '😀'.repeat(2000) } });
  assert.equal(ok.status, 201, JSON.stringify(ok.body).slice(0, 300));
  assert.equal(ok.body.description, '😀'.repeat(2000));
  const code2 = `U${uniq()}`;
  const bad = await call(sa, '/api/v1/departments', { method: 'POST', body: { code: code2, name: `Unicode ${code2}`, description: '❤️'.repeat(1001) } });
  assert.equal(bad.status, 400, JSON.stringify(bad.body).slice(0, 300));
  assert.equal(bad.body.code, 'VALIDATION_FAILED');
});

test('T-DEPT-E02e a deactivation reason whose 500th character is an emoji is audited whole (no split surrogate → no 500)', async () => {
  const d = await fx.department();
  const reason = 'a' + '😀'.repeat(499); // 500 code points, 999 UTF-16 units
  const r = await call(sa, `/api/v1/departments/${d.id}/deactivate`, { method: 'POST', body: { reason } });
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
  const rows = await auditFor(r.requestId);
  assert.deepEqual(rows.map((x) => [x.action, x.outcome]), [['department.deactivate', 'SUCCESS']]);
  assert.equal((rows[0].metadata as Record<string, unknown>).reason, reason);
});

test('T-DEPT-E02f a failed audit write rolls the department update back: no partial change, no audit row', async () => {
  const d = await fx.department();
  const audit = s.app.get(AuditService);
  const original = audit.record;
  // Only the department.update write fails (other writes, e.g. the auth.login row for the new session, go through).
  audit.record = async function (this: AuditService, tx, event) {
    if (event.action === 'department.update') throw new Error('forced audit failure (test)');
    return original.call(this, tx, event);
  };
  let r;
  try {
    r = await call(sa, `/api/v1/departments/${d.id}`, { method: 'PATCH', body: { name: `${d.name} X`, description: '😀'.repeat(2000) }, headers: { 'if-match': '"1"' } });
  } finally {
    audit.record = original;
  }
  assert.equal(r.status, 500);
  assert.equal(r.body.code, 'INTERNAL_ERROR');
  const row = await db.department.findUniqueOrThrow({ where: { id: d.id } });
  assert.deepEqual([row.name, row.description, row.rowVersion], [d.name, null, 1], 'the row is untouched');
  assert.deepEqual(await auditFor(r.requestId), []);
  // and the same update succeeds afterwards with its audit row
  const again = await call(sa, `/api/v1/departments/${d.id}`, { method: 'PATCH', body: { name: `${d.name} X`, description: '😀'.repeat(2000) }, headers: { 'if-match': '"1"' } });
  assert.equal(again.status, 200);
  assert.deepEqual((await auditFor(again.requestId)).map((x) => x.action), ['department.update']);
});

test('T-DEPT-E03 visibility: SA all (full), DA own (full), operational own (code + name only), AUDITOR 403, other department 404', async () => {
  const d1 = await fx.department(); const d2 = await fx.department();
  const da = await fx.persona(['DEPARTMENT_ADMIN'], [d1.id]);
  const io = await fx.persona(['INVESTIGATING_OFFICER'], [d1.id]);
  const auditor = await fx.persona(['AUDITOR']);

  const daList = await call(da, '/api/v1/departments?limit=100');
  assert.equal(daList.status, 200);
  assert.deepEqual(daList.body.data.map((x: { id: string }) => x.id), [d1.id]);
  assert.ok('rowVersion' in daList.body.data[0], 'DA sees the full view of its department');

  const ioList = await call(io, '/api/v1/departments');
  assert.deepEqual(ioList.body.data, [{ id: d1.id, code: d1.code, name: d1.name }], 'operational roles see code and name only');
  assert.equal(ioList.body.page.total, 1);

  const other = await call(da, `/api/v1/departments/${d2.id}`);
  assert.equal(other.status, 404);
  assert.deepEqual((await auditFor(other.requestId)).map((x) => [x.action, x.outcome, x.reasonCode]), [['department.read', 'DENIED', 'NOT_VISIBLE']]);

  const aud = await call(auditor, '/api/v1/departments');
  assert.equal(aud.status, 403, 'AUDITOR has no department access (D-2b)');
  assert.equal((await call(sa, `/api/v1/departments?q=${d2.code}`)).body.page.total, 1);
  assert.equal((await call(sa, '/api/v1/departments?sort=password')).body.code, 'INVALID_SORT');
  assert.equal((await call(sa, '/api/v1/departments?limit=101')).status, 400);

  assert.equal((await call(io, `/api/v1/departments/${d1.id}/memberships`)).status, 403, 'members list needs department.member:read');
  const members = await call(da, `/api/v1/departments/${d1.id}/memberships`);
  assert.equal(members.status, 200);
  assert.equal(members.body.page.total, 2);
});

test('T-DEPT-E04 add existing (SA only), duplicate 409, PENDING / DEACTIVATED user 409, INACTIVE department 409, DA 403', async () => {
  const d = await fx.department();
  const u = await fx.user();
  const path = `/api/v1/departments/${d.id}/memberships`;
  const r = await call(sa, path, { method: 'POST', body: { userId: u.id } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.status, 'ACTIVE');
  assert.deepEqual((await history(r.body.id)).map((h) => [h.eventType, h.cause, h.actorType, h.actorUserId]), [['MEMBERSHIP_CREATED', 'MANUAL', 'USER', sa.id]]);

  const again = await call(sa, path, { method: 'POST', body: { userId: u.id } });
  assert.equal(again.status, 409);
  assert.equal(again.body.code, 'MEMBERSHIP_ALREADY_ACTIVE');
  // A state conflict writes no audit row (decision 2026-12-07, final verification).
  assert.deepEqual(await auditFor(again.requestId), []);

  const pending = await fx.user('PENDING_PROVISIONING');
  assert.equal((await call(sa, path, { method: 'POST', body: { userId: pending.id } })).body.code, 'NOT_ACTIVE');
  const gone = await fx.user('DEACTIVATED');
  assert.equal((await call(sa, path, { method: 'POST', body: { userId: gone.id } })).body.code, 'USER_NOT_ACTIVE');

  const da = await fx.persona(['DEPARTMENT_ADMIN'], [d.id]);
  assert.equal((await call(da, path, { method: 'POST', body: { userId: (await fx.user()).id } })).status, 403, 'D-5: only a Super Admin adds existing users');

  const inactive = await fx.department();
  await fx.setDepartmentStatus(inactive.id, 'INACTIVE');
  const ri = await call(sa, `/api/v1/departments/${inactive.id}/memberships`, { method: 'POST', body: { userId: u.id } });
  assert.equal(ri.status, 409);
  assert.equal(ri.body.code, 'DEPARTMENT_INACTIVE');
  assert.equal((await call(sa, path, { method: 'POST', body: { userId: '00000000-0000-4000-8000-000000000000' } })).status, 404);
});

test('T-DEPT-E05 end (DA): reason mandatory; that department\'s roles revoked with history; primary cleared; other memberships untouched; D-5a reinstatement restores no role', async () => {
  const d1 = await fx.department(); const d2 = await fx.department();
  const da = await fx.persona(['DEPARTMENT_ADMIN'], [d1.id]);
  const u = await fx.user();
  const m1 = await fx.member(u.id, d1.id); const m2 = await fx.member(u.id, d2.id);
  await fx.grant(u.id, 'INVESTIGATING_OFFICER', d1.id); await fx.grant(u.id, 'POLICE_OFFICER', d1.id);
  const keep = await fx.grant(u.id, 'PROSECUTOR', d2.id);
  await db.user.update({ where: { id: u.id }, data: { primaryDepartmentId: d1.id } });
  const path = `/api/v1/departments/${d1.id}/memberships/${m1}/end`;

  assert.equal((await call(da, path, { method: 'POST', body: {} })).status, 400, 'D-8: reason is mandatory');
  assert.equal((await call(da, path, { method: 'POST', body: { reason: '   ' } })).status, 400);
  const r = await call(da, path, { method: 'POST', body: { reason: 'transferred' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.rolesRevoked, 2);
  assert.equal(r.body.primaryCleared, true);
  assert.equal(r.body.membership.status, 'ENDED');
  assert.equal(r.body.membership.endCause, 'MANUAL');

  const h = await history(m1);
  assert.deepEqual(h.map((x) => [x.eventType, x.cause, x.reason]).sort(), [
    ['MEMBERSHIP_ENDED', 'MANUAL', 'transferred'], ['ROLE_REVOKED', 'MEMBERSHIP_ENDED', 'transferred'], ['ROLE_REVOKED', 'MEMBERSHIP_ENDED', 'transferred'],
  ].sort());
  const after = await db.user.findUniqueOrThrow({ where: { id: u.id }, include: { roleAssignments: { where: { revokedAt: null } } } });
  assert.equal(after.status, 'ACTIVE', 'ending a membership never changes the account status');
  assert.equal(after.primaryDepartmentId, null);
  assert.deepEqual(after.roleAssignments.map((g) => g.id), [keep]);
  assert.equal((await db.departmentMembership.findUniqueOrThrow({ where: { id: m2 } })).status, 'ACTIVE');
  const a = await auditFor(r.requestId);
  assert.deepEqual(a.map((x) => x.action).sort(), ['department.membership_end', 'role.revoke', 'role.revoke']);

  const endedAgain = await call(da, path, { method: 'POST', body: { reason: 'again' } });
  assert.equal(endedAgain.status, 409);
  assert.equal(endedAgain.body.code, 'MEMBERSHIP_NOT_ACTIVE');
  // A state conflict writes no audit row (decision 2026-12-08, final verification).
  assert.deepEqual(await auditFor(endedAgain.requestId), []);
  assert.equal((await call(da, `/api/v1/departments/${d2.id}/memberships/${m2}/end`, { method: 'POST', body: { reason: 'x' } })).status, 404, 'DA of d1 cannot act in d2');
  assert.equal((await call(da, `/api/v1/departments/${d1.id}/memberships/${m2}/end`, { method: 'POST', body: { reason: 'x' } })).status, 404, 'membership must belong to the URL department');

  // D-5a: reinstatement reuses the row, restores no role.
  const re = await call(sa, `/api/v1/departments/${d1.id}/memberships`, { method: 'POST', body: { userId: u.id } });
  assert.equal(re.status, 200, JSON.stringify(re.body));
  assert.equal(re.body.id, m1);
  assert.deepEqual(re.body.roles, []);
  assert.equal(re.body.endReason, null);
  assert.equal((await history(m1)).at(-1)!.eventType, 'MEMBERSHIP_REINSTATED');
});

test('T-DEPT-E06 R-11a / rule 3: a DA cannot end another administrator\'s membership, nor their own', async () => {
  const d = await fx.department();
  const da1 = await fx.persona(['DEPARTMENT_ADMIN'], [d.id]);
  const da2 = await fx.persona(['DEPARTMENT_ADMIN'], [d.id]);
  const m2 = (await db.departmentMembership.findFirstOrThrow({ where: { userId: da2.id, departmentId: d.id } })).id;
  const m1 = (await db.departmentMembership.findFirstOrThrow({ where: { userId: da1.id, departmentId: d.id } })).id;
  const r = await call(da1, `/api/v1/departments/${d.id}/memberships/${m2}/end`, { method: 'POST', body: { reason: 'x' } });
  assert.equal(r.status, 403);
  assert.equal(r.body.code, 'TARGET_IS_ADMINISTRATOR');
  assert.deepEqual((await auditFor(r.requestId)).map((x) => [x.action, x.outcome]), [['department.membership_end', 'DENIED']]);
  assert.equal((await call(da1, `/api/v1/departments/${d.id}/memberships/${m1}/end`, { method: 'POST', body: { reason: 'x' } })).status, 403, 'not oneself');
  const bySa = await call(sa, `/api/v1/departments/${d.id}/memberships/${m2}/end`, { method: 'POST', body: { reason: 'restructure' } });
  assert.equal(bySa.status, 200);
});

test('T-DEPT-E07 department deactivation (SA): keeps memberships and grants; DA powers stop there; reactivation restores them; reason required', async () => {
  const d = await fx.department();
  const da = await fx.persona(['DEPARTMENT_ADMIN'], [d.id]);
  const u = await fx.user(); const m = await fx.member(u.id, d.id);
  assert.equal((await call(da, `/api/v1/departments/${d.id}/deactivate`, { method: 'POST', body: { reason: 'x' } })).status, 403);
  assert.equal((await call(sa, `/api/v1/departments/${d.id}/deactivate`, { method: 'POST', body: {} })).status, 400);
  const off = await call(sa, `/api/v1/departments/${d.id}/deactivate`, { method: 'POST', body: { reason: 'merged' } });
  assert.equal(off.status, 200, JSON.stringify(off.body));
  assert.equal(off.body.status, 'INACTIVE');
  assert.equal((await call(sa, `/api/v1/departments/${d.id}/deactivate`, { method: 'POST', body: { reason: 'again' } })).body.code, 'ALREADY_INACTIVE');
  assert.equal((await db.departmentMembership.findUniqueOrThrow({ where: { id: m } })).status, 'ACTIVE', '§6.5: memberships kept');
  assert.equal((await db.userRoleAssignment.count({ where: { userId: da.id, departmentId: d.id, revokedAt: null } })), 1, '§6.5: grants kept');
  assert.equal((await call(da, `/api/v1/departments/${d.id}/memberships/${m}/end`, { method: 'POST', body: { reason: 'x' } })).status, 403, 'D-3: read-only in an INACTIVE department');
  const on = await call(sa, `/api/v1/departments/${d.id}/reactivate`, { method: 'POST', body: { reason: 'split again' } });
  assert.equal(on.status, 200);
  assert.deepEqual((await auditFor(on.requestId)).map((x) => [x.action, x.outcome]), [['department.reactivate', 'SUCCESS']]);
  assert.equal((await call(da, `/api/v1/departments/${d.id}/memberships`)).status, 200, 'DA powers return with the department');
});

test('T-DEPT-E08 D-15: deactivation ends every membership and revokes every grant (history, audit, sessions); reactivation restores nothing', async () => {
  const d1 = await fx.department(); const d2 = await fx.department();
  const u = await fx.persona(['INVESTIGATING_OFFICER'], [d1.id, d2.id]);
  await fx.grant(u.id, 'AUDITOR');
  await fx.setDepartmentStatus(d2.id, 'INACTIVE'); // an INACTIVE department's membership ends too
  await db.user.update({ where: { id: u.id }, data: { primaryDepartmentId: d1.id } });
  assert.equal((await call(u, '/api/v1/me')).status, 200); // records a session

  const users = s.app.get(UserProvisioningService);
  const r = await users.deactivate(u.id, 'left the service', SYSTEM);
  assert.equal(r.user.status, 'DEACTIVATED');
  assert.equal(r.membershipsEnded, 2);
  assert.equal(r.rolesRevoked, 3);
  const after = await db.user.findUniqueOrThrow({ where: { id: u.id } });
  assert.equal(after.primaryDepartmentId, null);
  assert.equal(await db.userRoleAssignment.count({ where: { userId: u.id, revokedAt: null } }), 0);
  assert.equal(await db.departmentMembership.count({ where: { userId: u.id, status: 'ACTIVE' } }), 0);
  const ms = await db.departmentMembership.findMany({ where: { userId: u.id } });
  assert.ok(ms.every((m) => m.endCause === 'USER_DEACTIVATED' && m.endReason === 'left the service'));
  const h = await db.departmentMembershipHistory.findMany({ where: { membershipId: { in: ms.map((m) => m.id) } } });
  assert.deepEqual(h.map((x) => `${x.eventType}/${x.cause}/${x.actorType}`).sort(), [
    'MEMBERSHIP_ENDED/USER_DEACTIVATED/SYSTEM', 'MEMBERSHIP_ENDED/USER_DEACTIVATED/SYSTEM',
    'ROLE_REVOKED/USER_DEACTIVATED/SYSTEM', 'ROLE_REVOKED/USER_DEACTIVATED/SYSTEM',
  ]);
  assert.equal(await db.authSession.count({ where: { userId: u.id, endedAt: null } }), 0);
  const blocked = await call(u, '/api/v1/me');
  assert.equal(blocked.status, 403, 'blocked on the next request (actor-resolver: non-ACTIVE user)');
  assert.equal(blocked.body.code, 'USER_NOT_ACTIVE');

  await users.activate(u.id, 'returned', SYSTEM);
  const back = await call(u, '/api/v1/me');
  assert.equal(back.status, 200);
  assert.deepEqual(back.body.roles, []);
  assert.deepEqual(back.body.memberships, []);
  assert.equal(await db.departmentMembership.count({ where: { userId: u.id, status: 'ACTIVE' } }), 0, 'D-15: nothing restored');
});

test('T-DEPT-E09 last Super Admin: the check runs under the lock; concurrent deactivations of two SAs serialise without deadlock', async () => {
  const a = await fx.persona(['SUPER_ADMIN']); const b = await fx.persona(['SUPER_ADMIN']);
  // With several active SAs, removing one is not the last; the helper sees the committed set.
  await db.$transaction(async (tx) => {
    await takeSuperAdminLock(tx);
    assert.equal(await wouldRemoveLastSuperAdmin(tx, a.id), false);
    const plain = await fx.user();
    assert.equal(await wouldRemoveLastSuperAdmin(tx, plain.id), false, 'not an SA: never the last');
  });
  const users = s.app.get(UserProvisioningService);
  const [ra, rb] = await Promise.all([users.deactivate(a.id, 'x', SYSTEM), users.deactivate(b.id, 'y', SYSTEM)]);
  assert.equal(ra.user.status, 'DEACTIVATED');
  assert.equal(rb.user.status, 'DEACTIVATED');
  assert.equal(await db.userRoleAssignment.count({ where: { userId: { in: [a.id, b.id] }, revokedAt: null } }), 0);
  // The 409 LAST_SUPER_ADMIN path itself needs a database holding exactly one active SA:
  // see T-ROLE-E (M6), which proves it inside a rolled-back transaction.
});
