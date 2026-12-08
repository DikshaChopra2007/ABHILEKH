// T-ACC (Phase 6 final verification, 2026-12-07) over real HTTP on the isolated test stack
// (test PostgreSQL; fake OIDC issuer; the TEST-ONLY fake Keycloak admin API, whose answers
// mirror Keycloak 26.8.2 as characterised on the test realm). Never touches a real Keycloak.
//
// Covers approved M5–M8 acceptance criteria that had no test, and regression tests for the
// corrections approved on 2026-12-07:
//   T-ACC-01  B-1   D-15 membership ends write department.membership_end with cause
//   T-ACC-02  decision: "already in that state" conflicts write NO audit row
//   T-ACC-03  BL-P5-10  two concurrent deactivations of the same user: exactly one succeeds
//   T-ACC-04  C-1 / BL-P5-01  idpSyncPending derived from audit on every read; re-sync clears it
//   T-ACC-05  C-2   credential-reset error mapping (409 for Keycloak 400s, 503 otherwise)
//   T-ACC-06  MULTI persona: a DA of every department of the target can manage it
//   T-ACC-07  changing the primary department changes no authorization decision
//   T-ACC-08  M8: list `total` equals the rows the persona can page through
// (A-1 and A-2 are asserted in T-USER-E04.)
import test from 'node:test';
import assert from 'node:assert/strict';
import { UserProvisioningService } from '../../src/modules/users/user-provisioning.service';
import { PrismaService } from '../../src/platform/database/prisma.service';
import { startFakeIssuer, type FakeIssuer } from '../support/fake-issuer';
import { cleanupSyntheticUsers, fixtures, type FxUser } from '../support/fixtures';
import { ensureTestEnvironment, startApp, testConfig, type RunningApp } from '../support/test-app';

let fake: FakeIssuer;
let s: RunningApp;
let db: PrismaService['client'];
let fx: ReturnType<typeof fixtures>;
let sa: FxUser;
let sa2: FxUser;

test.before(async () => {
  await ensureTestEnvironment(); // marker check + stubs before anything connects (test-environment.ts)
  fake = await startFakeIssuer();
  fake.kc.enabled = true;
  // A synthetic secret for the fake admin API only (never a development credential).
  s = await startApp(testConfig({ OIDC_ISSUER: fake.issuer, HEALTH_STARTUP_GRACE_MS: '0', KC_BACKEND_ADMIN_CLIENT_SECRET: 'fake-admin-secret-for-tests-only' }));
  db = s.app.get(PrismaService).client;
  fx = fixtures(db);
  sa = await fx.persona(['SUPER_ADMIN']);
  sa2 = await fx.persona(['SUPER_ADMIN']);
});
test.after(async () => {
  if (db) await cleanupSyntheticUsers(db); // BL-P5-14
  await s.close(); await fake.close();
});

type Who = { sub: string };
async function call(who: Who, path: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}) {
  const token = await fake.token({ sub: who.sub });
  const r = await fetch(s.url(path), {
    method: init.method ?? 'GET',
    headers: { authorization: `Bearer ${token}`, ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}), ...init.headers },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : undefined, etag: r.headers.get('etag'), requestId: r.headers.get('x-request-id')! };
}
const post = (who: Who, path: string, body: unknown = {}) => call(who, path, { method: 'POST', body });
const auditFor = (requestId: string) => db.auditEvent.findMany({ where: { requestId, action: { not: 'auth.login' } }, orderBy: { id: 'asc' } });
const tag = () => Math.random().toString(16).slice(2, 10);
const newUser = (extra: Record<string, unknown> = {}, label = tag()) => ({ username: `t-p6a-${label}-${tag()}`, email: `t-p6a-${tag()}@example.test`, fullName: `Synthetic ${label}`, ...extra });
/** Provisions through the API (fake Keycloak) and returns the user with its Keycloak subject as `sub`. */
async function provisioned(by: Who, departmentId: string, roles: string[], label?: string) {
  const r = await post(by, '/api/v1/users', newUser({ departmentId, roles }, label));
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const u = await db.user.findUniqueOrThrow({ where: { id: r.body.id } });
  return { id: u.id, sub: u.keycloakSubject!, username: u.username, email: u.email, rowVersion: u.rowVersion };
}
async function etagOf(userId: string) { return `"${(await db.user.findUniqueOrThrow({ where: { id: userId } })).rowVersion}"`; }

test('T-ACC-01 B-1 (D-15): account deactivation writes one department.membership_end per ended membership, cause USER_DEACTIVATED; a manual end, cause MANUAL', async () => {
  const d1 = await fx.department(); const d2 = await fx.department();
  const u = await provisioned(sa, d1.id, ['POLICE_OFFICER']);
  await fx.member(u.id, d2.id);
  await fx.grant(u.id, 'POLICE_OFFICER', d2.id);
  const r = await post(sa, `/api/v1/users/${u.id}/deactivate`, { reason: 'left the service (synthetic)' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.membershipsEnded, 2);
  const ends = (await auditFor(r.requestId)).filter((x) => x.action === 'department.membership_end');
  assert.equal(ends.length, 2);
  for (const e of ends) {
    const m = e.metadata as { cause: string; reason: string; departmentId: string; userId: string; rolesRevoked: number };
    assert.equal(e.outcome, 'SUCCESS');
    assert.equal(m.cause, 'USER_DEACTIVATED');
    assert.equal(m.reason, 'left the service (synthetic)');
    assert.equal(m.userId, u.id);
    assert.equal(m.departmentId, e.departmentId, 'department context column set');
    assert.equal(m.rolesRevoked, 1);
  }
  assert.deepEqual(ends.map((e) => e.departmentId).sort(), [d1.id, d2.id].sort());

  const v = await provisioned(sa, d1.id, ['POLICE_OFFICER']);
  const mid = (await db.departmentMembership.findFirstOrThrow({ where: { userId: v.id, departmentId: d1.id } })).id;
  const end = await post(sa, `/api/v1/departments/${d1.id}/memberships/${mid}/end`, { reason: 'transferred (synthetic)' });
  assert.equal(end.status, 200, JSON.stringify(end.body));
  const manual = (await auditFor(end.requestId)).filter((x) => x.action === 'department.membership_end');
  assert.deepEqual(manual.map((x) => (x.metadata as { cause: string }).cause), ['MANUAL']);
});

test('T-ACC-02 decision 2026-12-07: "already in that state" conflicts return 409 and write NO audit row', async () => {
  const d = await fx.department();
  const u = await provisioned(sa, d.id, ['POLICE_OFFICER']);
  assert.equal((await post(sa, `/api/v1/users/${u.id}/deactivate`, { reason: 'synthetic' })).status, 200);
  const again = await post(sa, `/api/v1/users/${u.id}/deactivate`, { reason: 'synthetic' });
  assert.deepEqual([again.status, again.body.code], [409, 'ALREADY_DEACTIVATED']);
  assert.deepEqual(await auditFor(again.requestId), [], 'ALREADY_DEACTIVATED: no audit row');
  assert.equal((await post(sa, `/api/v1/users/${u.id}/activate`, { reason: 'synthetic' })).status, 200);
  const twice = await post(sa, `/api/v1/users/${u.id}/activate`, { reason: 'synthetic' });
  assert.deepEqual([twice.status, twice.body.code], [409, 'ALREADY_ACTIVE']);
  assert.deepEqual(await auditFor(twice.requestId), [], 'ALREADY_ACTIVE: no audit row');

  const retry = await post(sa, `/api/v1/users/${u.id}/provisioning/retry`);
  assert.deepEqual([retry.status, retry.body.code], [409, 'NOT_PENDING_PROVISIONING']);
  assert.deepEqual(await auditFor(retry.requestId), [], 'NOT_PENDING_PROVISIONING: no audit row');

  const dd = await fx.department();
  const dv = `"${(await db.department.findUniqueOrThrow({ where: { id: dd.id } })).rowVersion}"`;
  assert.equal((await call(sa, `/api/v1/departments/${dd.id}/deactivate`, { method: 'POST', body: { reason: 'synthetic' }, headers: { 'if-match': dv } })).status, 200);
  const dv2 = `"${(await db.department.findUniqueOrThrow({ where: { id: dd.id } })).rowVersion}"`;
  const dAgain = await call(sa, `/api/v1/departments/${dd.id}/deactivate`, { method: 'POST', body: { reason: 'synthetic' }, headers: { 'if-match': dv2 } });
  assert.deepEqual([dAgain.status, dAgain.body.code], [409, 'ALREADY_INACTIVE']);
  assert.deepEqual(await auditFor(dAgain.requestId), [], 'ALREADY_INACTIVE: no audit row');

  // A policy refusal is still DENIED (AS §2.4): PENDING target → 409 NOT_ACTIVE, audited.
  const p = await fx.user('PENDING_PROVISIONING');
  const pend = await post(sa, `/api/v1/users/${p.id}/deactivate`, { reason: 'synthetic' });
  assert.deepEqual([pend.status, pend.body.code], [409, 'NOT_ACTIVE']);
  assert.deepEqual((await auditFor(pend.requestId)).map((x) => [x.action, x.outcome, x.reasonCode]), [['user.deactivate', 'DENIED', 'NOT_ACTIVE']]);
});

test('T-ACC-03 BL-P5-10: two concurrent deactivations of the same user: exactly one succeeds, one audit SUCCESS row, nothing ended twice', async () => {
  for (let round = 0; round < 3; round++) {
    const d = await fx.department();
    const u = await provisioned(sa, d.id, ['POLICE_OFFICER', 'INVESTIGATING_OFFICER']);
    const [a, b] = await Promise.all([
      post(sa, `/api/v1/users/${u.id}/deactivate`, { reason: `race ${round} a` }),
      post(sa2, `/api/v1/users/${u.id}/deactivate`, { reason: `race ${round} b` }),
    ]);
    const statuses = [a.status, b.status].sort();
    assert.deepEqual(statuses, [200, 409], JSON.stringify([a.body, b.body]));
    const loser = a.status === 409 ? a : b;
    assert.equal(loser.body.code, 'ALREADY_DEACTIVATED');
    const rows = await db.auditEvent.findMany({ where: { resourceId: u.id, action: { in: ['user.deactivate', 'department.membership_end', 'role.revoke'] } } });
    assert.equal(rows.filter((x) => x.action === 'user.deactivate').length, 1, 'one user.deactivate row');
    assert.equal(rows.filter((x) => x.action === 'department.membership_end').length, 1, 'membership ended once');
    assert.equal(rows.filter((x) => x.action === 'role.revoke').length, 2, 'each grant revoked once');
    assert.equal((await db.user.findUniqueOrThrow({ where: { id: u.id } })).status, 'DEACTIVATED');
  }
});

test('T-ACC-04 C-1 / BL-P5-01: a failed Keycloak sync shows idpSyncPending on later reads until identity re-sync succeeds', async () => {
  const users = s.app.get(UserProvisioningService);
  const d = await fx.department();
  const u = await provisioned(sa, d.id, ['POLICE_OFFICER']);
  const before = await call(sa, `/api/v1/users/${u.id}`);
  assert.equal(before.body.idpSyncPending, false);

  fake.kc.down = true;
  let r;
  try {
    r = await post(sa, `/api/v1/users/${u.id}/deactivate`, { reason: 'synthetic' });
  } finally { fake.kc.down = false; }
  assert.equal(r.status, 200, 'the database status is authoritative (deactivation succeeds)');
  assert.equal(r.body.status, 'DEACTIVATED');
  assert.equal(r.body.idpSyncPending, true);
  assert.deepEqual((await auditFor(r.requestId)).filter((x) => x.action === 'user.idp_sync_failed').map((x) => [x.outcome, (x.metadata as { operation: string }).operation]), [['FAILURE', 'deactivate']]);
  assert.equal(fake.kc.users.get(u.sub)!.enabled, true, 'Keycloak was not updated');

  // Later reads report it (derived from audit, no column).
  assert.equal((await call(sa, `/api/v1/users/${u.id}`)).body.idpSyncPending, true, 'view');
  const listed = await call(sa, `/api/v1/users?q=${encodeURIComponent(u.username)}&status=DEACTIVATED`);
  assert.equal(listed.body.data.find((x: { id: string }) => x.id === u.id).idpSyncPending, true, 'list');
  assert.ok((await users.listOutOfSync()).some((x) => x.id === u.id), 'BL-P5-01 list');

  const sync = await post(sa, `/api/v1/users/${u.id}/identity-sync`);
  assert.equal(sync.status, 200, JSON.stringify(sync.body));
  assert.equal(sync.body.idpSyncPending, false);
  assert.equal(fake.kc.users.get(u.sub)!.enabled, false, 're-sync disabled the Keycloak account');
  assert.equal((await call(sa, `/api/v1/users/${u.id}`)).body.idpSyncPending, false, 'cleared on read');
  assert.ok(!(await users.listOutOfSync()).some((x) => x.id === u.id), 'off the BL-P5-01 list');

  // A second failure after the success makes it pending again (latest failure wins).
  fake.kc.down = true;
  try {
    assert.equal((await post(sa, `/api/v1/users/${u.id}/identity-sync`)).status, 503);
  } finally { fake.kc.down = false; }
  // identity-sync failures are audited user.idp_sync FAILURE, not idp_sync_failed: only the saga writes that.
  assert.equal((await call(sa, `/api/v1/users/${u.id}`)).body.idpSyncPending, false, 'a failed manual re-sync does not create a new saga failure');
});

test('T-ACC-05 C-2: credential reset maps Keycloak answers: 400 → 409 CREDENTIAL_RESET_REJECTED; cannot send → 503 CREDENTIAL_EMAIL_UNAVAILABLE; outage → 503 IDP_UNAVAILABLE; each audited FAILURE', async () => {
  const d = await fx.department();
  const u = await provisioned(sa, d.id, ['POLICE_OFFICER']);
  const kcUser = fake.kc.users.get(u.sub)!;
  const reset = () => post(sa, `/api/v1/users/${u.id}/credential-reset`);
  const audited = async (r: { requestId: string }) => (await auditFor(r.requestId)).map((x) => [x.action, x.outcome, x.reasonCode, (x.metadata as { idpError?: string }).idpError]);

  const savedEmail = kcUser.email;
  kcUser.email = undefined; // Keycloak: 400 "User email missing"
  const noEmail = await reset();
  kcUser.email = savedEmail;
  assert.deepEqual([noEmail.status, noEmail.body.code], [409, 'CREDENTIAL_RESET_REJECTED']);
  assert.deepEqual(await audited(noEmail), [['user.credential_reset', 'FAILURE', 'CREDENTIAL_RESET_REJECTED', 'REJECTED']]);

  kcUser.enabled = false; // Keycloak: 400 "User is disabled" (drift: ABHILEKH says ACTIVE)
  const disabled = await reset();
  kcUser.enabled = true;
  assert.deepEqual([disabled.status, disabled.body.code], [409, 'CREDENTIAL_RESET_REJECTED']);

  fake.kc.smtp = false; // Keycloak: 500 "Failed to send execute actions email: …"
  const noMail = await reset();
  assert.deepEqual([noMail.status, noMail.body.code], [503, 'CREDENTIAL_EMAIL_UNAVAILABLE']);
  assert.match(noMail.body.detail, /could not send the email/);
  assert.deepEqual(await audited(noMail), [['user.credential_reset', 'FAILURE', 'CREDENTIAL_EMAIL_UNAVAILABLE', 'EMAIL_UNAVAILABLE']]);

  fake.kc.down = true;
  let down;
  try { down = await reset(); } finally { fake.kc.down = false; }
  assert.deepEqual([down.status, down.body.code], [503, 'IDP_UNAVAILABLE']);
  assert.deepEqual(await audited(down), [['user.credential_reset', 'FAILURE', 'IDP_UNAVAILABLE', 'UNAVAILABLE']]);
  for (const r of [noEmail, disabled, noMail, down]) assert.ok(!JSON.stringify(r.body).includes('Invalid sender'), 'the Keycloak body is never returned');
});

test('T-ACC-06 MULTI persona: a DA of BOTH departments of a two-department user can update, reset credentials and re-sync; a DA of one cannot (P-14)', async () => {
  const d1 = await fx.department(); const d2 = await fx.department();
  const da12 = await fx.persona(['DEPARTMENT_ADMIN'], [d1.id, d2.id]);
  const da1 = await fx.persona(['DEPARTMENT_ADMIN'], [d1.id]);
  const u = await provisioned(sa, d1.id, ['POLICE_OFFICER']);
  await fx.member(u.id, d2.id);
  await fx.grant(u.id, 'FORENSIC_EXPERT', d2.id);

  const one = await call(da1, `/api/v1/users/${u.id}`, { method: 'PATCH', body: { fullName: 'Not allowed' }, headers: { 'if-match': await etagOf(u.id) } });
  assert.deepEqual([one.status, one.body.code], [403, 'CROSS_DEPARTMENT_USER']);
  assert.equal((await post(da1, `/api/v1/users/${u.id}/credential-reset`)).body.code, 'CROSS_DEPARTMENT_USER');
  assert.equal((await post(da1, `/api/v1/users/${u.id}/identity-sync`)).body.code, 'CROSS_DEPARTMENT_USER');

  const upd = await call(da12, `/api/v1/users/${u.id}`, { method: 'PATCH', body: { fullName: 'Renamed by DA12' }, headers: { 'if-match': await etagOf(u.id) } });
  assert.equal(upd.status, 200, JSON.stringify(upd.body));
  fake.kc.smtp = true;
  try {
    assert.equal((await post(da12, `/api/v1/users/${u.id}/credential-reset`)).status, 202);
  } finally { fake.kc.smtp = false; }
  assert.equal((await post(da12, `/api/v1/users/${u.id}/identity-sync`)).status, 200);
  const view = await call(da12, `/api/v1/users/${u.id}`);
  assert.deepEqual(view.body.memberships.map((m: { departmentId: string }) => m.departmentId).sort(), [d1.id, d2.id].sort(), 'DA12 sees both memberships');
  assert.equal(view.body.roles.length, 2);
  // DA12 still cannot do what only a Super Admin may (D-8, D-20).
  assert.equal((await post(da12, `/api/v1/users/${u.id}/deactivate`, { reason: 'x' })).status, 403);
  const prim = await call(da12, `/api/v1/users/${u.id}`, { method: 'PATCH', body: { primaryDepartmentId: d2.id }, headers: { 'if-match': await etagOf(u.id) } });
  assert.deepEqual([prim.status, prim.body.code], [403, 'PERMISSION_DENIED']);
});

test('T-ACC-07 changing the primary department (PATCH /me) changes no authorization decision', async () => {
  const d1 = await fx.department(); const d2 = await fx.department(); const d3 = await fx.department();
  const x = await fx.persona(['DEPARTMENT_ADMIN'], [d1.id]); // DA in d1 ...
  await fx.member(x.id, d2.id); // ... and an ordinary member of d2 with an operational role
  await fx.grant(x.id, 'POLICE_OFFICER', d2.id);
  const t1 = await fx.persona(['POLICE_OFFICER'], [d1.id]);
  const t2 = await fx.persona(['POLICE_OFFICER'], [d2.id]);
  const t3 = await fx.persona(['POLICE_OFFICER'], [d3.id]);
  const probes = [
    '/api/v1/users?limit=100', `/api/v1/users?departmentId=${d1.id}`, `/api/v1/users?departmentId=${d2.id}`,
    `/api/v1/users/${t1.id}`, `/api/v1/users/${t2.id}`, `/api/v1/users/${t3.id}`,
    '/api/v1/departments?limit=100', `/api/v1/departments/${d1.id}`, `/api/v1/departments/${d2.id}`, `/api/v1/departments/${d3.id}`,
    `/api/v1/departments/${d1.id}/memberships`, `/api/v1/departments/${d2.id}/memberships`, '/api/v1/roles',
  ];
  const snapshot = async () => {
    const out: Array<[string, number, string]> = [];
    for (const p of probes) {
      const r = await call(x, p);
      // Status and WHICH rows are visible; the caller's own primaryDepartmentId field is the one thing expected to change.
      const ids = Array.isArray(r.body?.data) ? r.body.data.map((e: { id: string }) => e.id).sort().join(',') + `|total=${r.body.page?.total}` : (r.body?.code ?? r.body?.id ?? '');
      out.push([p, r.status, ids]);
    }
    return out;
  };
  const none = await snapshot();
  for (const primary of [d1.id, d2.id, null]) {
    const me = await call(x, '/api/v1/me', { method: 'PATCH', body: { primaryDepartmentId: primary } });
    assert.equal(me.status, 200, JSON.stringify(me.body));
    assert.deepEqual(await snapshot(), none, `primary ${primary}`);
  }
  // Sanity: the probes do distinguish what x may and may not see.
  assert.deepEqual(none.find(([p]) => p.endsWith(t3.id))!.slice(1, 2), [404]);
  assert.deepEqual(none.find(([p]) => p.endsWith(t1.id))!.slice(1, 2), [200]);
});

test('T-ACC-08 M8: `total` equals the rows each persona can page through (users and departments), and every row is visible to it', async () => {
  const d1 = await fx.department(); const d2 = await fx.department(); const d3 = await fx.department();
  const label = tag();
  const placed: Array<[string, string[]]> = [];
  for (const depts of [[d1.id], [d1.id], [d2.id], [d1.id, d2.id], [d3.id], [d3.id], [d2.id, d3.id]]) {
    const u = await provisioned(sa, depts[0], ['POLICE_OFFICER'], label);
    for (const extra of depts.slice(1)) await fx.member(u.id, extra);
    placed.push([u.id, depts]);
  }
  const da1 = await fx.persona(['DEPARTMENT_ADMIN'], [d1.id]);
  const da12 = await fx.persona(['DEPARTMENT_ADMIN'], [d1.id, d2.id]);
  const visible = (depts: string[]) => placed.filter(([, ds]) => ds.some((d) => depts.includes(d))).map(([id]) => id).sort();
  const pageAll = async (who: Who, base: string, limit: number) => {
    const seen: string[] = []; let total = -1;
    for (let offset = 0; ; offset += limit) {
      const r = await call(who, `${base}${base.includes('?') ? '&' : '?'}limit=${limit}&offset=${offset}`);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      if (total === -1) total = r.body.page.total; else assert.equal(r.body.page.total, total, 'total stable across pages');
      seen.push(...r.body.data.map((e: { id: string }) => e.id));
      if (r.body.data.length < limit) break;
    }
    assert.equal(new Set(seen).size, seen.length, 'no row twice');
    return { total, ids: seen.sort() };
  };
  const q = `/api/v1/users?q=${label}`;
  for (const [who, expected] of [[sa, visible([d1.id, d2.id, d3.id])], [da1, visible([d1.id])], [da12, visible([d1.id, d2.id])]] as const) {
    for (const limit of [1, 2, 3, 100]) {
      const r = await pageAll(who, q, limit);
      assert.equal(r.total, r.ids.length, `total = rows (limit ${limit})`);
      assert.deepEqual(r.ids, expected, `exactly the visible rows (limit ${limit})`);
    }
  }
  const status = await pageAll(da12, `${q}&status=ACTIVE&departmentId=${d2.id}`, 2);
  assert.deepEqual(status.ids, visible([d2.id]));
  // Departments: a DA sees exactly the departments they administer.
  const deps = await pageAll(da12, '/api/v1/departments', 1);
  assert.deepEqual(deps.ids, [d1.id, d2.id].sort());
  assert.equal(deps.total, 2);
});
