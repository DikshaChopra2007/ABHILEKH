// T-DB-18..33: Phase 6 schema (PHASE_6_M0B_SCHEMA_DESIGN.md §12), on the
// isolated test server only, as the runtime role abhilekh_app unless marked
// (owner). Synthetic data only. Rows can't be deleted (I-12), so every test
// creates its own uniquely named users and departments.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { pool, sqlError } from './helpers.ts';
import { createAppPrismaClient } from '../src/db.ts';

const app = pool('app');
const owner = pool('owner');
test.after(async () => { await app.end(); await owner.end(); });

const uniq = () => randomUUID().replace(/-/g, '').slice(0, 10);
const deptCode = () => `T${uniq().toUpperCase().replace(/[^A-Z0-9]/g, 'X').slice(0, 9)}`;

async function user(status: 'PENDING_PROVISIONING' | 'ACTIVE' = 'ACTIVE'): Promise<string> {
  const u = uniq();
  const { rows: [r] } = await app.query(
    `insert into users (username, email, full_name, status, keycloak_subject) values ($1, $2, 'Synthetic User', $3, $4) returning id`,
    [`t6-${u}`, `t6-${u}@example.test`, status, status === 'ACTIVE' ? `kc-${randomUUID()}` : null]);
  return r.id;
}
async function dept(status: 'ACTIVE' | 'INACTIVE' = 'ACTIVE'): Promise<string> {
  const { rows: [r] } = await app.query(`insert into departments (code, name) values ($1, $2) returning id`, [deptCode(), `Dept ${uniq()}`]);
  if (status === 'INACTIVE') await app.query(`update departments set status = 'INACTIVE', status_reason = 'test' where id = $1`, [r.id]);
  return r.id;
}
async function member(userId: string, departmentId: string): Promise<string> {
  const { rows: [r] } = await app.query(`insert into department_memberships (user_id, department_id) values ($1, $2) returning id`, [userId, departmentId]);
  return r.id;
}
async function grant(userId: string, role: string, departmentId: string | null): Promise<string> {
  const { rows: [r] } = await app.query(
    `insert into user_role_assignments (user_id, role_code, role_scope, department_id) values ($1, $2, $3, $4) returning id`,
    [userId, role, departmentId ? 'DEPARTMENT' : 'PLATFORM', departmentId]);
  return r.id;
}
/** Runs statements in one transaction on a dedicated client; returns the SQLSTATE of the first failure (or of COMMIT). */
async function tx(p: pg.Pool, statements: Array<[string, unknown[]?]>): Promise<string> {
  const c = await p.connect();
  try {
    await c.query('begin');
    for (const [sql, params] of statements) await c.query(sql, params ?? []);
    await c.query('commit');
    return 'OK';
  } catch (e: any) {
    await c.query('rollback').catch(() => undefined);
    return e.code ?? 'ERR';
  } finally {
    c.release();
  }
}
const endSql = `update department_memberships set status = 'ENDED', ended_at = now(), end_reason = 'test end', end_cause = 'MANUAL' where id = $1`;

test('T-DB-18 Phase 6 objects exist: CHECKs, indexes, triggers, guards, seed (M0b §10.3)', async () => {
  const q = async (sql: string) => (await owner.query(sql)).rows;
  const checks = (await q(`select conname from pg_constraint where contype = 'c' and conrelid in
    ('departments'::regclass,'department_memberships'::regclass,'roles'::regclass,'user_role_assignments'::regclass,'department_membership_history'::regclass) order by 1`)).map((r) => r.conname);
  assert.deepEqual(checks, [
    'department_membership_history_actor_ck', 'department_membership_history_cause_ck', 'department_membership_history_reason_ck',
    'department_membership_history_role_code_ck', 'department_membership_history_role_event_ck',
    'department_memberships_end_cause_ck', 'department_memberships_end_reason_ck', 'department_memberships_ended_by_ck', 'department_memberships_ended_ck',
    'departments_code_ck', 'departments_inactive_reason_ck', 'departments_name_ck', 'departments_row_version_ck',
    'roles_code_ck',
    'user_role_assignments_revoke_cause_ck', 'user_role_assignments_revoke_reason_ck', 'user_role_assignments_revoked_after_ck',
    'user_role_assignments_revoked_by_ck', 'user_role_assignments_revoked_ck', 'user_role_assignments_scope_ck',
  ]);
  const idx = (await q(`select indexname from pg_indexes where indexname in ('departments_name_lower_uq','user_role_assignments_active_uq',
    'user_role_assignments_user_active_idx','user_role_assignments_department_active_idx','user_role_assignments_platform_active_idx') order by 1`)).map((r) => r.indexname);
  assert.equal(idx.length, 5);
  assert.match((await q(`select indexdef from pg_indexes where indexname = 'user_role_assignments_active_uq'`))[0].indexdef, /NULLS NOT DISTINCT WHERE \(revoked_at IS NULL\)/);
  // Scoped to the Phase 6 tables: Phase 7 adds its own (G-7, checked by T-DB-31).
  const constraintTriggers = (await q(`select tgname from pg_trigger where tgconstraint <> 0 and tgname not like 'RI_%'
    and tgrelid in ('users'::regclass, 'department_memberships'::regclass, 'user_role_assignments'::regclass) order by 1`)).map((r) => r.tgname);
  assert.deepEqual(constraintTriggers, ['department_memberships_deactivated_user', 'department_memberships_primary_active',
    'user_role_assignments_deactivated_user', 'users_deactivated_holds_nothing', 'users_primary_department_active']);
  const seed = await q(`select code, scope from roles order by code`);
  assert.deepEqual(seed.map((r) => `${r.code}:${r.scope}`), ['AUDITOR:PLATFORM', 'COURT_AUTHORITY:DEPARTMENT', 'DEPARTMENT_ADMIN:DEPARTMENT',
    'FORENSIC_EXPERT:DEPARTMENT', 'INVESTIGATING_OFFICER:DEPARTMENT', 'POLICE_OFFICER:DEPARTMENT', 'PROSECUTOR:DEPARTMENT', 'SUPER_ADMIN:PLATFORM']);
});

test('T-DB-19 grants: no DELETE/TRUNCATE; roles read-only; immutable columns refused (42501)', async () => {
  const { rows } = await owner.query(`select table_name, privilege_type from information_schema.role_table_grants where grantee = 'abhilekh_app'
    and table_name in ('departments','department_memberships','roles','user_role_assignments','department_membership_history') order by 1, 2`);
  assert.deepEqual(rows.map((r) => `${r.table_name}:${r.privilege_type}`), [
    'department_membership_history:SELECT', 'department_memberships:INSERT', 'department_memberships:SELECT',
    'departments:INSERT', 'departments:SELECT', 'roles:SELECT', 'user_role_assignments:INSERT', 'user_role_assignments:SELECT']);
  const d = await dept(); const u = await user(); const m = await member(u, d); const g = await grant(u, 'POLICE_OFFICER', d);
  for (const sql of [
    `update departments set code = 'ZZZ' where id = '${d}'`,
    `update department_memberships set user_id = '${u}' where id = '${m}'`,
    `update department_memberships set department_id = '${d}' where id = '${m}'`,
    `update user_role_assignments set role_code = 'PROSECUTOR' where id = '${g}'`,
    `update user_role_assignments set department_id = null where id = '${g}'`,
    `insert into roles (code, name, scope) values ('X_ROLE', 'x', 'PLATFORM')`,
    `delete from departments where id = '${d}'`, `truncate department_membership_history`,
    `update department_membership_history set reason = 'x'`,
    `select nextval('department_membership_history_id_seq')`,
  ]) assert.equal((await sqlError(app, sql)).code, '42501', sql);
});

test('T-DB-20 departments: code pattern, code immutable for the owner, lower(name) unique, blank name, INACTIVE needs a reason', async () => {
  assert.equal((await sqlError(app, `insert into departments (code, name) values ('bad', 'x ${uniq()}')`)).code, '23514');
  const name = `Unique ${uniq()}`;
  await app.query(`insert into departments (code, name) values ($1, $2)`, [deptCode(), name]);
  assert.equal((await sqlError(app, `insert into departments (code, name) values ($1, $2)`, [deptCode(), name.toUpperCase()])).code, '23505');
  assert.equal((await sqlError(app, `insert into departments (code, name) values ($1, '   ')`, [deptCode()])).code, '23514');
  const d = await dept();
  assert.equal((await sqlError(app, `update departments set status = 'INACTIVE' where id = $1`, [d])).code, '23514');
  const e = await sqlError(owner, `update departments set code = 'ZZZ1' where id = $1`, [d]);
  assert.equal(e.code, 'P0001');
});

test('T-DB-21 memberships: many departments per user, one row per pair, ended CHECKs, identity immutable (owner), reinstatement', async () => {
  const u = await user(); const d1 = await dept(); const d2 = await dept();
  const m1 = await member(u, d1); await member(u, d2);
  assert.equal((await sqlError(app, `insert into department_memberships (user_id, department_id) values ($1, $2)`, [u, d1])).code, '23505');
  assert.equal((await sqlError(app, `update department_memberships set status = 'ENDED' where id = $1`, [m1])).code, '23514');
  assert.equal((await sqlError(app, `update department_memberships set status = 'ENDED', ended_at = now(), end_cause = 'MANUAL' where id = $1`, [m1])).code, '23514', 'no reason');
  assert.equal((await sqlError(app, `update department_memberships set status = 'ENDED', ended_at = now(), end_reason = 'r', end_cause = 'BOGUS' where id = $1`, [m1])).code, '23514');
  assert.equal((await sqlError(owner, `update department_memberships set department_id = $2 where id = $1`, [m1, d2])).code, 'P0001');
  await app.query(endSql, [m1]);
  await app.query(`update department_memberships set status = 'ACTIVE', ended_at = null, ended_by = null, end_reason = null, end_cause = null, started_at = now() where id = $1`, [m1]);
  const { rows: [r] } = await app.query(`select status from department_memberships where id = $1`, [m1]);
  assert.equal(r.status, 'ACTIVE');
});

test('T-DB-22 role assignments: F-8, scope CHECK, F-6, same role in two departments, duplicates, re-grant, revoke-once', async () => {
  const u = await user(); const d1 = await dept(); const d2 = await dept();
  // No membership: guard G-3 (BEFORE INSERT) refuses first (23514); F-8 (23503) is the backstop and must exist.
  assert.ok(['23503', '23514'].includes((await sqlError(app, `insert into user_role_assignments (user_id, role_code, role_scope, department_id) values ($1, 'POLICE_OFFICER', 'DEPARTMENT', $2)`, [u, d1])).code), 'no membership');
  assert.equal((await owner.query(`select count(*)::int n from pg_constraint where conname = 'user_role_assignments_user_id_department_id_fkey'`)).rows[0].n, 1, 'F-8 exists');
  await member(u, d1); await member(u, d2);
  assert.equal((await sqlError(app, `insert into user_role_assignments (user_id, role_code, role_scope, department_id) values ($1, 'SUPER_ADMIN', 'PLATFORM', $2)`, [u, d1])).code, '23514');
  assert.equal((await sqlError(app, `insert into user_role_assignments (user_id, role_code, role_scope, department_id) values ($1, 'SUPER_ADMIN', 'DEPARTMENT', $2)`, [u, d1])).code, '23503', 'wrong scope');
  const g1 = await grant(u, 'POLICE_OFFICER', d1); await grant(u, 'POLICE_OFFICER', d2);
  assert.equal((await sqlError(app, `insert into user_role_assignments (user_id, role_code, role_scope, department_id) values ($1, 'POLICE_OFFICER', 'DEPARTMENT', $2)`, [u, d1])).code, '23505');
  await grant(u, 'AUDITOR', null);
  assert.equal((await sqlError(app, `insert into user_role_assignments (user_id, role_code, role_scope) values ($1, 'AUDITOR', 'PLATFORM')`, [u])).code, '23505', 'NULLS NOT DISTINCT');
  assert.equal((await sqlError(app, `update user_role_assignments set revoked_at = now(), revoke_cause = 'MANUAL' where id = $1`, [g1])).code, '23514', 'manual needs reason');
  await app.query(`update user_role_assignments set revoked_at = now(), revoke_cause = 'MANUAL', revoke_reason = 'test' where id = $1`, [g1]);
  await grant(u, 'POLICE_OFFICER', d1); // re-grant after revoke
  for (const p of [app, owner]) {
    assert.equal((await sqlError(p, `update user_role_assignments set revoke_reason = 'changed' where id = $1`, [g1])).code, 'P0001');
    assert.equal((await sqlError(p, `update user_role_assignments set revoked_at = null, revoke_cause = null where id = $1`, [g1])).code, 'P0001');
  }
  const active = await grant(u, 'PROSECUTOR', d1);
  assert.equal((await sqlError(owner, `update user_role_assignments set role_code = 'COURT_AUTHORITY' where id = $1`, [active])).code, 'P0001');
  await app.query(`update user_role_assignments set revoked_at = now(), revoke_cause = 'USER_DEACTIVATED' where id = $1`, [active]); // SYSTEM, no reason
});

test('T-DB-23 primary department: F-10 own membership only; G-1 refuses an ENDED one at commit; clear + end in one transaction is ok', async () => {
  const u = await user(); const other = await user(); const d = await dept();
  const m = await member(u, d); await member(other, (await dept()));
  const otherDept = (await app.query(`select department_id from department_memberships where user_id = $1`, [other])).rows[0].department_id;
  assert.equal((await sqlError(app, `update users set primary_department_id = $2 where id = $1`, [u, otherDept])).code, '23503');
  await app.query(`update users set primary_department_id = $2 where id = $1`, [u, d]);
  assert.equal(await tx(app, [[endSql, [m]]]), '23514', 'ending the primary membership without clearing it');
  assert.equal(await tx(app, [[endSql, [m]], [`update users set primary_department_id = null where id = $1`, [u]]]), 'OK');
  assert.equal(await tx(app, [[`update users set primary_department_id = $2 where id = $1`, [u, d]]]), '23514', 'pointing at an ENDED membership');
});

test('T-DB-24 history: append-only for app and owner; occurred_at set by the database; consistency and CHECKs', async () => {
  const u = await user(); const d = await dept(); const m = await member(u, d); const g = await grant(u, 'POLICE_OFFICER', d);
  const { rows: [h] } = await app.query(`insert into department_membership_history (membership_id, event_type, cause, actor_type, occurred_at)
    values ($1, 'MEMBERSHIP_CREATED', 'MANUAL', 'SYSTEM', now() - interval '1 year') returning id, occurred_at`, [m]);
  assert.ok(Math.abs(Date.now() - new Date(h.occurred_at).getTime()) < 60000, 'occurred_at overridden');
  await app.query(`insert into department_membership_history (membership_id, event_type, role_assignment_id, role_code, cause, actor_type)
    values ($1, 'ROLE_GRANTED', $2, 'POLICE_OFFICER', 'MANUAL', 'SYSTEM')`, [m, g]);
  for (const sql of [`update department_membership_history set reason = 'x' where id = ${h.id}`, `delete from department_membership_history where id = ${h.id}`, 'truncate department_membership_history']) {
    assert.equal((await sqlError(owner, sql)).code, 'P0001', `owner: ${sql}`);
  }
  const ins = (cols: string, vals: string, params: unknown[]) => sqlError(app, `insert into department_membership_history (${cols}) values (${vals})`, params);
  assert.equal((await ins('membership_id, event_type, cause, actor_type', `$1, 'ROLE_GRANTED', 'MANUAL', 'SYSTEM'`, [m])).code, '23514', 'role event without grant');
  const u2 = await user(); const d2 = await dept(); await member(u2, d2); const g2 = await grant(u2, 'POLICE_OFFICER', d2);
  assert.equal((await ins('membership_id, event_type, role_assignment_id, role_code, cause, actor_type', `$1, 'ROLE_GRANTED', $2, 'POLICE_OFFICER', 'MANUAL', 'SYSTEM'`, [m, g2])).code, 'P0001', 'grant of another membership');
  const pg2 = await grant(u, 'AUDITOR', null);
  assert.equal((await ins('membership_id, event_type, role_assignment_id, role_code, cause, actor_type', `$1, 'ROLE_GRANTED', $2, 'AUDITOR', 'MANUAL', 'SYSTEM'`, [m, pg2])).code, 'P0001', 'platform grant');
  assert.equal((await ins('membership_id, event_type, cause, actor_type', `$1, 'MEMBERSHIP_ENDED', 'MANUAL', 'SYSTEM'`, [m])).code, '23514', 'manual end without reason');
  assert.equal((await ins('membership_id, event_type, cause, actor_type, actor_user_id', `$1, 'MEMBERSHIP_CREATED', 'MANUAL', 'SYSTEM', $2`, [m, u])).code, '23514');
  assert.equal((await ins('membership_id, event_type, cause, actor_type', `$1, 'MEMBERSHIP_CREATED', 'MANUAL', 'ANONYMOUS'`, [m])).code, '23514');
});

test('T-DB-25 G-2 (D-15): full deactivation cascade commits; a partial one fails at commit; nothing granted to a DEACTIVATED user', async () => {
  const u = await user(); const d = await dept(); const m = await member(u, d); const g = await grant(u, 'POLICE_OFFICER', d);
  const p = await grant(u, 'AUDITOR', null);
  await app.query(`update users set primary_department_id = $2 where id = $1`, [u, d]);
  const deactivate = [`update users set status = 'DEACTIVATED', status_reason = 'test', primary_department_id = null where id = $1`, [u]] as [string, unknown[]];
  assert.equal(await tx(app, [deactivate, [endSql.replace("'MANUAL'", "'USER_DEACTIVATED'"), [m]]]), '23514', 'grants left');
  assert.equal(await tx(app, [deactivate,
    [endSql.replace("'MANUAL'", "'USER_DEACTIVATED'"), [m]],
    [`update user_role_assignments set revoked_at = now(), revoke_cause = 'USER_DEACTIVATED' where id = any($1)`, [[g, p]]]]), 'OK');
  assert.equal((await sqlError(app, `insert into user_role_assignments (user_id, role_code, role_scope) values ($1, 'AUDITOR', 'PLATFORM')`, [u])).code, '23514');
  assert.equal((await sqlError(app, `update department_memberships set status = 'ACTIVE', ended_at = null, end_reason = null, end_cause = null where id = $1`, [m])).code, '23514', 'reinstate for DEACTIVATED');
  // Reactivation restores nothing (D-8a): only the users row changes.
  const before = (await app.query(`select (select count(*) from department_membership_history where membership_id = $2)::int h,
    (select count(*) from department_memberships where user_id = $1 and status = 'ACTIVE')::int m,
    (select count(*) from user_role_assignments where user_id = $1 and revoked_at is null)::int g`, [u, m])).rows[0];
  await app.query(`update users set status = 'ACTIVE', status_reason = 'back' where id = $1`, [u]);
  const after = (await app.query(`select (select count(*) from department_membership_history where membership_id = $2)::int h,
    (select count(*) from department_memberships where user_id = $1 and status = 'ACTIVE')::int m,
    (select count(*) from user_role_assignments where user_id = $1 and revoked_at is null)::int g,
    (select primary_department_id from users where id = $1) p`, [u, m])).rows[0];
  assert.deepEqual(after, { ...before, m: 0, g: 0, p: null });
  // PENDING users are unaffected by G-2.
  const pending = await user('PENDING_PROVISIONING'); await member(pending, d);
});

test('T-DB-26 G-3: no grant or membership in an INACTIVE department; ending and revoking there still works', async () => {
  const u = await user(); const d = await dept(); const m = await member(u, d); const g = await grant(u, 'POLICE_OFFICER', d);
  await app.query(`update departments set status = 'INACTIVE', status_reason = 'test' where id = $1`, [d]);
  assert.equal((await sqlError(app, `insert into user_role_assignments (user_id, role_code, role_scope, department_id) values ($1, 'PROSECUTOR', 'DEPARTMENT', $2)`, [u, d])).code, '23514');
  const u2 = await user();
  assert.equal((await sqlError(app, `insert into department_memberships (user_id, department_id) values ($1, $2)`, [u2, d])).code, '23514');
  await app.query(`update user_role_assignments set revoked_at = now(), revoke_cause = 'MANUAL', revoke_reason = 'x' where id = $1`, [g]);
  await app.query(endSql, [m]);
  assert.equal((await sqlError(app, `update department_memberships set status = 'ACTIVE', ended_at = null, end_reason = null, end_cause = null where id = $1`, [m])).code, '23514');
  const d2 = await dept(); const m2 = await member(u, d2);
  await app.query(endSql, [m2]);
  assert.equal((await sqlError(app, `insert into user_role_assignments (user_id, role_code, role_scope, department_id) values ($1, 'PROSECUTOR', 'DEPARTMENT', $2)`, [u, d2])).code, '23514', 'ENDED membership');
  await grant(u, 'AUDITOR', null); // platform grant unaffected
});

test('T-DB-27 concurrency G-2: deactivation and a concurrent grant never both commit', async (t) => {
  const u = await user(); const d = await dept(); const m = await member(u, d);
  const a = await app.connect(); const b = await app.connect();
  try {
    await a.query('begin'); await b.query('begin');
    // A blocked side must fail safe (55P03), never hang: a lock timeout on both sessions.
    await a.query("set local lock_timeout = '5s'"); await b.query("set local lock_timeout = '5s'");
    await a.query(`update users set status = 'DEACTIVATED', status_reason = 'race' where id = $1`, [u]);
    await a.query(endSql.replace("'MANUAL'", "'USER_DEACTIVATED'"), [m]);
    const t0 = Date.now();
    const bInsert = b.query(`insert into user_role_assignments (user_id, role_code, role_scope) values ($1, 'AUDITOR', 'PLATFORM')`, [u])
      .then(() => b.query('commit')).then(() => 'OK', async (e) => { await b.query('rollback').catch(() => undefined); return e.code; });
    const aCommit = await a.query('commit').then(() => 'OK', async (e) => { await a.query('rollback').catch(() => undefined); return e.code; });
    const bResult = await bInsert;
    t.diagnostic(`deactivation commit: ${aCommit}; concurrent grant: ${bResult}; ${Date.now() - t0} ms`);
    assert.ok(!(aCommit === 'OK' && bResult === 'OK'), `both committed (a=${aCommit}, b=${bResult})`);
    // Use a checked-out client: the pool (max 2) has no free connection while a and b are held.
    const { rows: [s] } = await a.query(`select u.status, (select count(*) from user_role_assignments where user_id = u.id and revoked_at is null)::int g from users u where id = $1`, [u]);
    assert.ok(s.status !== 'DEACTIVATED' || s.g === 0, 'D-15 holds');
  } finally { a.release(); b.release(); }
});

test('T-DB-28 owner-only protections: the app cannot disable triggers, drop or truncate Phase 6 tables', async () => {
  for (const t of ['departments', 'department_memberships', 'roles', 'user_role_assignments', 'department_membership_history']) {
    assert.equal((await sqlError(app, `alter table ${t} disable trigger all`)).code, '42501', t);
    assert.equal((await sqlError(app, `drop table ${t}`)).code, '42501', t);
    assert.equal((await sqlError(app, `truncate ${t}`)).code, '42501', t);
  }
});

test('T-DB-29 isolation level inside a Prisma interactive transaction is READ COMMITTED (M0b §9.5); relations F-8/F-10 load (C-1)', async () => {
  const prisma = createAppPrismaClient();
  try {
    const level = await prisma.$transaction(async (t) => (await t.$queryRaw<Array<{ l: string }>>`select current_setting('transaction_isolation') as l`)[0].l);
    assert.equal(level, 'read committed');
    const u = await user(); const d = await dept(); await member(u, d); await grant(u, 'POLICE_OFFICER', d); await grant(u, 'AUDITOR', null);
    await app.query(`update users set primary_department_id = $2 where id = $1`, [u, d]);
    const grants = await prisma.userRoleAssignment.findMany({ where: { userId: u }, include: { membership: true }, orderBy: { roleCode: 'asc' } });
    assert.equal(grants.find((g) => g.roleCode === 'AUDITOR')!.membership, null);
    assert.equal(grants.find((g) => g.roleCode === 'POLICE_OFFICER')!.membership!.departmentId, d);
    const withPrimary = await prisma.user.findUniqueOrThrow({ where: { id: u }, include: { primaryMembership: true } });
    assert.equal(withPrimary.primaryMembership!.departmentId, d);
  } finally { await prisma.$disconnect(); }
});
