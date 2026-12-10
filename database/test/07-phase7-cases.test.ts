// T-DB-31..45: Phase 7 case schema (PHASE_7_M1_SCHEMA_DESIGN.md §10.2), on the
// isolated test server only, as the runtime role abhilekh_app unless marked
// (owner). Synthetic data only. Rows can't be deleted (I-12), so every test
// creates its own uniquely named users, departments and cases.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { pool, sqlError, TEST_DB } from './helpers.ts';
import { databaseUrl } from '../src/urls.ts';
import { assertTestUrl } from './test-target.ts';
import { createAppPrismaClient } from '../src/db.ts';
// Parity source (T-DB-44): the backend's eligibility table. Pure module, no Nest imports.
import { CASE_ROLES, CASE_ROLE_ELIGIBILITY } from '../../backend/src/security/authorization/case-role-matrix.ts';

const app = pool('app');
const owner = pool('owner');
test.after(async () => { await app.end(); await owner.end(); });

type Q = pg.Pool | pg.PoolClient;
const uniq = () => randomUUID().replace(/-/g, '').slice(0, 10);
const deptCode = () => `T${uniq().toUpperCase().replace(/[^A-Z0-9]/g, 'X').slice(0, 9)}`;
const STATUSES = ['NEW', 'UNDER_INVESTIGATION', 'UNDER_REVIEW', 'PENDING', 'CLOSED'] as const;
type Status = (typeof STATUSES)[number];
const ALLOWED = new Set(['NEW>UNDER_INVESTIGATION', 'NEW>CLOSED', 'UNDER_INVESTIGATION>UNDER_REVIEW', 'UNDER_INVESTIGATION>PENDING',
  'UNDER_INVESTIGATION>CLOSED', 'UNDER_REVIEW>UNDER_INVESTIGATION', 'UNDER_REVIEW>PENDING', 'UNDER_REVIEW>CLOSED',
  'PENDING>UNDER_INVESTIGATION', 'PENDING>UNDER_REVIEW', 'PENDING>CLOSED', 'CLOSED>UNDER_INVESTIGATION']);
const DEPT_ROLES = ['DEPARTMENT_ADMIN', 'INVESTIGATING_OFFICER', 'POLICE_OFFICER', 'FORENSIC_EXPERT', 'PROSECUTOR', 'COURT_AUTHORITY'] as const;
const ALL_ROLES = [...DEPT_ROLES, 'SUPER_ADMIN', 'AUDITOR'] as const;

// ---------- fixtures ----------
async function user(status: 'PENDING_PROVISIONING' | 'ACTIVE' = 'ACTIVE'): Promise<string> {
  const u = uniq();
  const { rows: [r] } = await app.query(
    `insert into users (username, email, full_name, status, keycloak_subject) values ($1, $2, 'Synthetic User', $3, $4) returning id`,
    [`t7-${u}`, `t7-${u}@example.test`, status, status === 'ACTIVE' ? `kc-${randomUUID()}` : null]);
  return r.id;
}
async function dept(): Promise<{ id: string; code: string }> {
  const code = deptCode();
  const { rows: [r] } = await app.query(`insert into departments (code, name) values ($1, $2) returning id`, [code, `Dept ${uniq()}`]);
  return { id: r.id, code };
}
const deactivateDept = (d: string) => app.query(`update departments set status = 'INACTIVE', status_reason = 'test' where id = $1`, [d]);
const reactivateDept = (d: string) => app.query(`update departments set status = 'ACTIVE', status_reason = 'test back' where id = $1`, [d]);
async function membership(u: string, d: string): Promise<string> {
  const { rows: [r] } = await app.query(`insert into department_memberships (user_id, department_id) values ($1, $2) returning id`, [u, d]);
  return r.id;
}
async function grant(u: string, role: string, d: string | null): Promise<string> {
  const { rows: [r] } = await app.query(
    `insert into user_role_assignments (user_id, role_code, role_scope, department_id) values ($1, $2, $3, $4) returning id`,
    [u, role, d ? 'DEPARTMENT' : 'PLATFORM', d]);
  return r.id;
}
/** An ACTIVE user with an ACTIVE membership in `d` and `role` there (or a platform role and a bare membership). */
async function person(role: string, d: string): Promise<string> {
  const u = await user();
  await membership(u, d);
  await grant(u, role, ['SUPER_ADMIN', 'AUDITOR'].includes(role) ? null : d);
  return u;
}
let otherId: string | undefined;
async function OTHER(): Promise<string> {
  otherId ??= (await app.query(`select id from case_categories where code = 'OTHER'`)).rows[0].id as string;
  return otherId;
}
async function category(active = true): Promise<string> {
  const code = `T7_${uniq().toUpperCase()}`;
  const { rows: [r] } = await app.query(`insert into case_categories (code, name, is_active) values ($1, $2, $3) returning id`, [code, `Category ${uniq()}`, active]);
  return r.id;
}

/** Runs fn in a transaction on its own client; commits, or rolls back when `rollback` is set; returns 'OK' or the SQLSTATE. */
async function inTx(p: pg.Pool, fn: (c: pg.PoolClient) => Promise<unknown>, rollback = false): Promise<string> {
  const c = await p.connect();
  try {
    await c.query('begin');
    await fn(c);
    await c.query(rollback ? 'rollback' : 'commit');
    return 'OK';
  } catch (e: any) {
    await c.query('rollback').catch(() => undefined);
    return e.code ?? 'ERR';
  } finally {
    c.release();
  }
}
const insertCase = (c: Q, io: string, d: string, cat: string, extra: { title?: string; description?: string | null } = {}) =>
  c.query(`insert into cases (title, description, category_id, owning_department_id, created_by) values ($1, $2, $3, $4, $5) returning *`,
    [extra.title ?? 'Synthetic case', extra.description ?? null, cat, d, io]);
const insertMember = (c: Q, caseId: string, u: string, role: string, via: string, by: string) =>
  c.query(`insert into case_members (case_id, user_id, case_role, via_department_id, assigned_by) values ($1, $2, $3, $4, $5) returning *`,
    [caseId, u, role, via, by]);

/** Creates a committed case with the creator as LEAD_INVESTIGATOR (the approved creation transaction). */
async function createCase(io: string, d: string, extra: { title?: string; description?: string | null; category?: string } = {}) {
  const c = await app.connect();
  try {
    await c.query('begin');
    const { rows: [row] } = await insertCase(c, io, d, extra.category ?? (await OTHER()), extra);
    await insertMember(c, row.id, io, 'LEAD_INVESTIGATOR', d, io);
    await c.query('commit');
    return row as { id: string; reference_number: string; row_version: number; created_at: Date; status: Status };
  } catch (e) {
    await c.query('rollback').catch(() => undefined);
    throw e;
  } finally {
    c.release();
  }
}
/** A department with one Investigating Officer: the minimal setup for a case. */
async function world() {
  const d = await dept();
  const io = await person('INVESTIGATING_OFFICER', d.id);
  return { d, io };
}
const setStatus = (caseId: string, s: Status) => app.query(`update cases set status = $2 where id = $1`, [caseId, s]);
const PATHS: Record<Status, Status[]> = {
  NEW: [], UNDER_INVESTIGATION: ['UNDER_INVESTIGATION'], UNDER_REVIEW: ['UNDER_INVESTIGATION', 'UNDER_REVIEW'],
  PENDING: ['UNDER_INVESTIGATION', 'PENDING'], CLOSED: ['CLOSED'],
};
async function caseIn(status: Status, w?: { d: { id: string }; io: string }) {
  const { d, io } = w ?? (await world());
  const c = await createCase(io, d.id);
  for (const s of PATHS[status]) await setStatus(c.id, s);
  return { ...c, d, io };
}
const archive = (caseId: string, by: string) =>
  app.query(`update cases set is_archived = true, archived_by = $2, archive_reason = 'retention' where id = $1`, [caseId, by]);
const closeRow = (memberId: string, by: string, cause = 'REMOVED', reason: string | null = 'test removal') =>
  app.query(`update case_members set removed_by = $2, end_cause = $3, removal_reason = $4 where id = $1`, [memberId, by, cause, reason]);
const leadRow = async (caseId: string) =>
  (await app.query(`select * from case_members where case_id = $1 and case_role = 'LEAD_INVESTIGATOR' and removed_at is null`, [caseId])).rows[0];
const near = (d: Date) => Math.abs(Date.now() - new Date(d).getTime()) < 60000;

// ---------- tests ----------
test('T-DB-31 schema: enums equal the TS constants, tables and hand-written objects exist, OTHER seeded', async () => {
  const q = async (sql: string, p: unknown[] = []) => (await owner.query(sql, p)).rows;
  const labels = async (t: string) => (await q(`select e.enumlabel from pg_enum e join pg_type t on t.oid = e.enumtypid where t.typname = $1 order by e.enumsortorder`, [t])).map((r) => r.enumlabel);
  assert.deepEqual(await labels('case_status'), [...STATUSES]);
  assert.deepEqual(await labels('case_priority'), ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']);
  assert.deepEqual(await labels('case_role'), [...CASE_ROLES]);
  const tables = (await q(`select tablename from pg_tables where schemaname = 'public' and tablename like 'case%' order by 1`)).map((r) => r.tablename);
  assert.deepEqual(tables, ['case_categories', 'case_events', 'case_members', 'case_reference_sequences', 'cases']);
  assert.equal((await q(`select attidentity from pg_attribute where attrelid = 'case_events'::regclass and attname = 'id'`))[0].attidentity, 'a');
  const checks = (await q(`select conname from pg_constraint where contype = 'c' and conrelid in ('case_categories'::regclass, 'cases'::regclass,
    'case_reference_sequences'::regclass, 'case_members'::regclass, 'case_events'::regclass) order by 1`)).map((r) => r.conname);
  assert.deepEqual(checks, [
    'case_categories_code_ck', 'case_categories_name_ck', 'case_categories_sort_order_ck', 'case_categories_system_active_ck', 'case_categories_system_ck',
    // Phase 8 M1 (approved 2026-12-10) adds case_events_related_document_ck and widens the event-type CHECK (T-DB-64).
    'case_events_details_object_ck', 'case_events_details_size_ck', 'case_events_event_type_ck', 'case_events_related_document_ck', 'case_events_summary_ck',
    'case_members_end_cause_ck', 'case_members_end_ck', 'case_members_removal_reason_ck', 'case_members_removed_after_ck',
    'case_reference_sequences_last_value_ck', 'case_reference_sequences_year_ck',
    'cases_archive_reason_ck', 'cases_archived_fields_ck', 'cases_archived_status_ck', 'cases_closed_ck', 'cases_description_ck',
    'cases_reference_number_ck', 'cases_row_version_ck', 'cases_title_ck']);
  const idx = Object.fromEntries((await q(`select indexname, indexdef from pg_indexes where tablename like 'case%'`)).map((r) => [r.indexname, r.indexdef]));
  assert.match(idx.case_members_active_uq, /UNIQUE INDEX .* \(case_id, user_id\) WHERE \(removed_at IS NULL\)/);
  assert.match(idx.case_members_one_lead_uq, /UNIQUE INDEX .* \(case_id\) WHERE \(\(case_role = 'LEAD_INVESTIGATOR'::case_role\) AND \(removed_at IS NULL\)\)/);
  assert.match(idx.case_members_user_active_idx, /WHERE \(removed_at IS NULL\)/);
  assert.match(idx.case_categories_name_lower_uq, /UNIQUE INDEX .* \(lower\(\(name\)::text\)\)/);
  assert.match(idx.cases_title_trgm_idx, /USING gin \(title gin_trgm_ops\)/);
  assert.match(idx.cases_reference_number_prefix_idx, /\(reference_number varchar_pattern_ops\) WHERE \(reference_number IS NOT NULL\)/);
  // The partial prefix index serves "reference_number LIKE 'X%'" (non-C collation).
  const c = await owner.connect();
  try {
    await c.query('begin'); await c.query('set local enable_seqscan = off');
    const plan = (await c.query(`explain select id from cases where reference_number like 'TZZZ-2026-%'`)).rows.map((r) => r['QUERY PLAN']).join(' | ');
    await c.query('rollback');
    assert.match(plan, /cases_reference_number_prefix_idx/, plan);
  } finally { c.release(); }
  const triggers = (await q(`select tgrelid::regclass::text || '.' || tgname as t from pg_trigger where not tgisinternal and tgrelid::regclass::text like 'case%' order by 1`)).map((r) => r.t);
  assert.deepEqual(triggers, ['case_categories.case_categories_before_write', 'case_events.case_events_append_only', 'case_events.case_events_before_insert',
    'case_events.case_events_no_truncate', 'case_members.case_members_exactly_one_lead', 'case_members.case_members_guard',
    // Phase 8 M1 (approved 2026-12-10): GD-9, a removed RESTRICTED_VIEWER keeps no open grant (T-DB-59).
    'case_members.case_members_removed_viewer_grants',
    'cases.cases_exactly_one_lead', 'cases.cases_guard_insert', 'cases.cases_guard_update', 'cases.cases_set_reference']);
  const deferred = (await q(`select tgname from pg_trigger where tgconstraint <> 0 and tgdeferrable and tginitdeferred and tgname like '%exactly_one_lead' order by 1`)).map((r) => r.tgname);
  assert.deepEqual(deferred, ['case_members_exactly_one_lead', 'cases_exactly_one_lead']);
  const seed = await q(`select code, name, is_system, is_active from case_categories where is_system`);
  assert.deepEqual(seed, [{ code: 'OTHER', name: 'Other', is_system: true, is_active: true }]);
});

test('T-DB-32 CHECKs: title, description length in code points, category flags, member closing rules, history shape and size', async () => {
  const { d, io } = await world();
  // Description: 10,000 code points accepted even in 4-byte characters; 10,001 refused.
  const max = await createCase(io, d.id, { description: '😀'.repeat(10000) });
  assert.equal((await app.query(`select char_length(description) n from cases where id = $1`, [max.id])).rows[0].n, 10000);
  assert.equal(await inTx(app, (c) => insertCase(c, io, d.id, otherId!, { description: '😀'.repeat(10001) })), '23514');
  assert.equal(await inTx(app, (c) => insertCase(c, io, d.id, otherId!, { title: '   ' })), '23514');
  assert.equal(await inTx(app, (c) => insertCase(c, io, d.id, otherId!, { description: 'a\u0000b' })), '22021', 'NUL is not storable in text');
  // Categories.
  assert.equal((await sqlError(app, `insert into case_categories (code, name, is_system) values ($1, $2, true)`, [`T7_${uniq().toUpperCase()}`, `x ${uniq()}`])).code, '23514');
  assert.equal((await sqlError(app, `insert into case_categories (code, name) values ('lower', $1)`, [`x ${uniq()}`])).code, '23514');
  assert.equal((await sqlError(app, `insert into case_categories (code, name) values ('X', $1)`, [`x ${uniq()}`])).code, '23514', 'code needs 2+ characters');
  assert.equal((await sqlError(app, `insert into case_categories (code, name, sort_order) values ($1, $2, -1)`, [`T7_${uniq().toUpperCase()}`, `x ${uniq()}`])).code, '23514');
  // Members: closing rules.
  const inv = await person('POLICE_OFFICER', d.id);
  const { rows: [m] } = await insertMember(app, max.id, inv, 'INVESTIGATOR', d.id, io);
  assert.equal((await sqlError(app, `update case_members set removed_by = $2, end_cause = 'BOGUS', removal_reason = 'r' where id = $1`, [m.id, io])).code, '23514');
  assert.equal((await sqlError(app, `update case_members set removed_by = $2, end_cause = 'REMOVED' where id = $1`, [m.id, io])).code, '23514', 'REMOVED needs a reason');
  assert.equal((await sqlError(app, `update case_members set end_cause = 'REMOVED', removal_reason = 'r' where id = $1`, [m.id])).code, '23514', 'removed_by required');
  await closeRow(m.id, io, 'ROLE_CHANGED', null); // a role change needs no reason
  // History.
  const ev = (details: string, type = 'CASE_UPDATED') => sqlError(app, `insert into case_events (case_id, event_type, actor_user_id, summary, details) values ($1, $2, $3, 'Updated', $4::jsonb)`, [max.id, type, io, details]);
  assert.equal((await ev('{}', 'NOT_A_TYPE')).code, '23514');
  assert.equal((await ev('[1,2]')).code, '23514', 'details must be an object');
  assert.equal((await sqlError(app, `insert into case_events (case_id, event_type, summary) values ($1, 'CASE_UPDATED', '  ')`, [max.id])).code, '23514');
  // Δ5: the largest CASE_UPDATED (two full descriptions and titles in 4-byte characters) fits; more is refused.
  const worst = JSON.stringify({ fields: ['title', 'description'], before: { title: '😀'.repeat(300), description: '😀'.repeat(10000) }, after: { title: '😁'.repeat(300), description: '😁'.repeat(10000) } });
  const { rows: [okEv] } = await app.query(`insert into case_events (case_id, event_type, actor_user_id, summary, details) values ($1, 'CASE_UPDATED', $2, 'Updated', $3::jsonb) returning pg_column_size(details) s`, [max.id, io, worst]);
  assert.ok(okEv.s > 16384 && okEv.s <= 131072, `stored size ${okEv.s}`);
  const tooBig = JSON.stringify({ blob: Array.from({ length: 140000 }, (_, i) => String.fromCodePoint(0x4e00 + (i * 7919) % 20000)).join('') });
  assert.equal((await ev(tooBig)).code, '23514');
});

test('T-DB-33 uniqueness: one active row per user and case, one active lead, references and category code/name', async () => {
  const { d, io } = await world();
  const c = await createCase(io, d.id);
  const po = await person('POLICE_OFFICER', d.id);
  const { rows: [m] } = await insertMember(app, c.id, po, 'CONTRIBUTOR', d.id, io);
  assert.equal(await inTx(app, (t) => insertMember(t, c.id, po, 'INVESTIGATOR', d.id, io)), '23505');
  await closeRow(m.id, io);
  await insertMember(app, c.id, po, 'INVESTIGATOR', d.id, io); // re-added after removal
  const io2 = await person('INVESTIGATING_OFFICER', d.id);
  assert.equal(await inTx(app, (t) => insertMember(t, c.id, io2, 'LEAD_INVESTIGATOR', d.id, io)), '23505', 'second active lead');
  const code = `T7_${uniq().toUpperCase()}`; const name = `Category ${uniq()}`;
  await app.query(`insert into case_categories (code, name) values ($1, $2)`, [code, name]);
  assert.equal((await sqlError(app, `insert into case_categories (code, name) values ($1, $2)`, [code, `other ${uniq()}`])).code, '23505');
  assert.equal((await sqlError(app, `insert into case_categories (code, name) values ($1, $2)`, [`T7_${uniq().toUpperCase()}`, name.toUpperCase()])).code, '23505');
  assert.equal((await owner.query(`select count(*)::int n from pg_indexes where indexname = 'cases_reference_number_key' and indexdef like 'CREATE UNIQUE%'`)).rows[0].n, 1);
});

test('T-DB-34 G-4: who may create, where, in which state; the database assigns reference and timestamps', async () => {
  const { d, io } = await world();
  const c = await createCase(io, d.id);
  const year = (await owner.query(`select case_reference_year(now()) y`)).rows[0].y;
  assert.equal(c.reference_number, `${d.code}-${year}-000001`);
  assert.equal(c.status, 'NEW'); assert.equal(c.row_version, 1); assert.ok(near(c.created_at));
  const cat = await OTHER();
  // Client-supplied server fields.
  assert.equal(await inTx(app, (t) => t.query(`insert into cases (reference_number, title, category_id, owning_department_id, created_by) values ($1, 'x', $2, $3, $4)`, [`${d.code}-2026-999999`, cat, d.id, io])), 'P0001');
  assert.equal(await inTx(app, (t) => t.query(`insert into cases (title, category_id, owning_department_id, created_by, status) values ('x', $1, $2, $3, 'UNDER_INVESTIGATION')`, [cat, d.id, io])), '23514');
  const { rows: [backdated] } = await app.query(`select created_at from cases where id = $1`, [c.id]);
  assert.ok(near(backdated.created_at));
  // Creator: Police Officer, IO of another department, revoked IO, ended membership, platform roles.
  const po = await person('POLICE_OFFICER', d.id);
  const other = await world();
  const revoked = await person('INVESTIGATING_OFFICER', d.id);
  await app.query(`update user_role_assignments set revoked_at = now(), revoke_cause = 'MANUAL', revoke_reason = 'test' where user_id = $1`, [revoked]);
  const sa = await person('SUPER_ADMIN', d.id); const aud = await person('AUDITOR', d.id); const da = await person('DEPARTMENT_ADMIN', d.id);
  for (const [label, who] of [['PO', po], ['IO elsewhere', other.io], ['revoked IO', revoked], ['SA', sa], ['AUDITOR', aud], ['DA', da]] as const) {
    assert.equal(await inTx(app, (t) => insertCase(t, who, d.id, cat)), '23514', label);
  }
  const ended = await person('INVESTIGATING_OFFICER', d.id);
  await app.query(`update user_role_assignments set revoked_at = now(), revoke_cause = 'MEMBERSHIP_ENDED' where user_id = $1`, [ended]);
  await app.query(`update department_memberships set status = 'ENDED', ended_at = now(), end_reason = 'test', end_cause = 'MANUAL' where user_id = $1`, [ended]);
  assert.equal(await inTx(app, (t) => insertCase(t, ended, d.id, cat)), '23514', 'ended membership');
  // Inactive category; INACTIVE department (D-17, C-9).
  assert.equal(await inTx(app, async (t) => { await insertCase(t, io, d.id, await category(false)); }), '23514');
  await deactivateDept(d.id);
  assert.equal(await inTx(app, (t) => insertCase(t, io, d.id, cat)), '23514');
  await reactivateDept(d.id);
});

test('T-DB-35 G-5: the full 5x5 status grid, CLOSED and archived read-only, archive and reopen, immutables, C-9, row_version', async () => {
  const w = await world();
  const results: string[] = [];
  for (const from of STATUSES) for (const to of STATUSES) {
    if (from === to) continue;
    const c = await caseIn(from, w);
    const code = (await sqlError(app, `update cases set status = $2 where id = $1`, [c.id, to])).code;
    const expected = ALLOWED.has(`${from}>${to}`) ? 'NO_ERROR' : '23514';
    if (code !== expected) results.push(`${from}>${to}: ${code} (expected ${expected})`);
  }
  assert.deepEqual(results, []);
  // Timestamps and row_version are the database's.
  const c = await caseIn('NEW', w);
  const { rows: [u1] } = await app.query(`update cases set title = 'Renamed', row_version = 99, closed_at = now(), status_changed_at = now() - interval '1 year' where id = $1 returning *`, [c.id]);
  assert.equal(u1.row_version, 2); assert.equal(u1.closed_at, null);
  assert.equal(new Date(u1.status_changed_at).getTime(), new Date(c.created_at).getTime(), 'status_changed_at unchanged without a status change');
  const { rows: [u2] } = await app.query(`update cases set status = 'CLOSED' where id = $1 returning *`, [c.id]);
  assert.equal(u2.row_version, 3); assert.ok(near(u2.closed_at)); assert.ok(near(u2.status_changed_at));
  // CLOSED: read-only except archive and reopen.
  assert.equal((await sqlError(app, `update cases set title = 'x' where id = $1`, [c.id])).code, '23514');
  assert.equal((await sqlError(app, `update cases set priority = 'HIGH' where id = $1`, [c.id])).code, '23514');
  assert.equal((await sqlError(app, `update cases set is_archived = true, archived_by = $2, archive_reason = 'r', title = 'x' where id = $1`, [c.id, w.io])).code, '23514', 'archive with an edit');
  const { rows: [a] } = await archive(c.id, w.io).then(() => app.query(`select * from cases where id = $1`, [c.id]));
  assert.ok(a.is_archived && near(a.archived_at));
  assert.equal((await sqlError(app, `update cases set title = 'x' where id = $1`, [c.id])).code, '23514', 'archived edit');
  assert.equal((await sqlError(app, `update cases set archive_reason = 'other' where id = $1`, [c.id])).code, '23514', 'archive twice');
  assert.equal((await sqlError(app, `update cases set status = 'UNDER_INVESTIGATION' where id = $1`, [c.id])).code, '23514', 'reopen must clear the archive');
  const { rows: [r] } = await app.query(`update cases set status = 'UNDER_INVESTIGATION', is_archived = false, archived_by = null, archive_reason = null where id = $1 returning *`, [c.id]);
  assert.deepEqual([r.status, r.is_archived, r.archived_at, r.closed_at], ['UNDER_INVESTIGATION', false, null, null]);
  // Archive only from CLOSED.
  const open = await caseIn('UNDER_REVIEW', w);
  assert.equal((await sqlError(app, `update cases set is_archived = true, archived_by = $2, archive_reason = 'r' where id = $1`, [open.id, w.io])).code, '23514');
  // Immutable columns: no privilege for the app; the trigger for the owner.
  for (const col of ['reference_number', 'owning_department_id', 'created_by', 'created_at']) {
    assert.equal((await sqlError(app, `update cases set ${col} = ${col} where id = $1`, [open.id])).code, '42501', col);
  }
  assert.equal((await sqlError(owner, `update cases set reference_number = 'ZZ-2026-000001' where id = $1`, [open.id])).code, 'P0001');
  // Category: only an active one.
  assert.equal((await sqlError(app, `update cases set category_id = $2 where id = $1`, [open.id, await category(false)])).code, '23514');
  await app.query(`update cases set category_id = $2 where id = $1`, [open.id, await category(true)]);
  // C-9: nothing changes while the owning department is INACTIVE; reactivation restores.
  await deactivateDept(w.d.id);
  for (const sql of [`update cases set title = 'x' where id = $1`, `update cases set status = 'CLOSED' where id = $1`]) {
    assert.equal((await sqlError(app, sql, [open.id])).code, '23514', sql);
  }
  await reactivateDept(w.d.id);
  await app.query(`update cases set title = 'After reactivation' where id = $1`, [open.id]);
});

test('T-DB-36 G-6: eligibility grid (8 app roles x 5 case roles x same/cross department), states, C-9, closing rules', async () => {
  const { d, io } = await world();
  const d2 = await dept();
  const c = await createCase(io, d.id);
  const failures: string[] = [];
  for (const role of ALL_ROLES) for (const cross of [false, true]) {
    const via = cross ? d2.id : d.id;
    const u = await person(role, via);
    for (const cr of CASE_ROLES) {
      const expected = CASE_ROLE_ELIGIBILITY[cr].some((e) => e.role === role && (e.crossDepartment || !cross));
      // Inside a rolled-back transaction; a candidate LEAD replaces the current one first.
      const code = await inTx(app, async (t) => {
        if (cr === 'LEAD_INVESTIGATOR') {
          await t.query(`update case_members set removed_by = $2, end_cause = 'LEAD_CHANGED', removal_reason = 'grid' where case_id = $1 and case_role = 'LEAD_INVESTIGATOR' and removed_at is null`, [c.id, io]);
        }
        await insertMember(t, c.id, u, cr, via, io);
      }, true);
      if ((code === 'OK') !== expected) failures.push(`${role} ${cross ? 'cross' : 'same'} ${cr}: ${code}`);
    }
  }
  assert.deepEqual(failures, []);
  // User, membership, role and via-department states.
  const pending = await user('PENDING_PROVISIONING'); await membership(pending, d.id);
  assert.equal(await inTx(app, (t) => insertMember(t, c.id, pending, 'INVESTIGATOR', d.id, io)), '23514', 'not ACTIVE');
  const revoked = await person('POLICE_OFFICER', d.id);
  await app.query(`update user_role_assignments set revoked_at = now(), revoke_cause = 'MANUAL', revoke_reason = 'x' where user_id = $1`, [revoked]);
  assert.equal(await inTx(app, (t) => insertMember(t, c.id, revoked, 'INVESTIGATOR', d.id, io)), '23514', 'revoked role');
  const fe = await person('FORENSIC_EXPERT', d2.id);
  await deactivateDept(d2.id);
  assert.equal(await inTx(app, (t) => insertMember(t, c.id, fe, 'CONTRIBUTOR', d2.id, io)), '23514', 'INACTIVE via-department');
  await reactivateDept(d2.id);
  const { rows: [feRow] } = await insertMember(app, c.id, fe, 'CONTRIBUTOR', d2.id, io);
  // Client-supplied assigned_at is replaced; the row can only be closed, once.
  assert.ok(near(feRow.assigned_at));
  assert.equal((await sqlError(app, `update case_members set case_role = 'REVIEWER' where id = $1`, [feRow.id])).code, '42501');
  assert.equal((await sqlError(owner, `update case_members set case_role = 'REVIEWER' where id = $1`, [feRow.id])).code, 'P0001');
  assert.equal((await sqlError(owner, `update case_members set responsibility = 'x' where id = $1`, [feRow.id])).code, 'P0001');
  // C-9: neither add nor remove while the owning department is INACTIVE.
  const po = await person('POLICE_OFFICER', d.id);
  await deactivateDept(d.id);
  assert.equal(await inTx(app, (t) => insertMember(t, c.id, po, 'INVESTIGATOR', d.id, io)), '23514', 'add, C-9');
  assert.equal((await sqlError(app, `update case_members set removed_by = $2, end_cause = 'REMOVED', removal_reason = 'r' where id = $1`, [feRow.id, io])).code, '23514', 'remove, C-9');
  await reactivateDept(d.id);
  await closeRow(feRow.id, io);
  assert.equal((await sqlError(app, `update case_members set removal_reason = 'changed' where id = $1`, [feRow.id])).code, 'P0001', 'closed row');
  assert.equal((await sqlError(app, `update case_members set removed_by = null, end_cause = null, removal_reason = null where id = $1`, [feRow.id])).code, 'P0001', 'reopen row');
  // Q-32: CLOSED and archived cases refuse additions but allow removal.
  const pr = await person('PROSECUTOR', d2.id);
  const { rows: [prRow] } = await insertMember(app, c.id, pr, 'REVIEWER', d2.id, io);
  const { rows: [poRow] } = await insertMember(app, c.id, po, 'INVESTIGATOR', d.id, io);
  await setStatus(c.id, 'CLOSED');
  const ca = await person('COURT_AUTHORITY', d2.id);
  assert.equal(await inTx(app, (t) => insertMember(t, c.id, ca, 'RESTRICTED_VIEWER', d2.id, io)), '23514', 'add on CLOSED');
  await closeRow(prRow.id, io);
  await archive(c.id, io);
  assert.equal(await inTx(app, (t) => insertMember(t, c.id, ca, 'RESTRICTED_VIEWER', d2.id, io)), '23514', 'add on archived');
  await closeRow(poRow.id, io);
});

test('T-DB-37 G-7: exactly one active Lead Investigator at every commit', async () => {
  const { d, io } = await world();
  const cat = await OTHER();
  assert.equal(await inTx(app, (t) => insertCase(t, io, d.id, cat)), '23514', 'case without a lead');
  assert.equal(await inTx(app, async (t) => { await insertCase(t, io, d.id, cat); await t.query('set constraints all immediate'); }), '23514', 'IMMEDIATE does not bypass');
  const c = await createCase(io, d.id);
  const lead = await leadRow(c.id);
  assert.equal(await inTx(app, (t) => t.query(`update case_members set removed_by = $2, end_cause = 'REMOVED', removal_reason = 'r' where id = $1`, [lead.id, io])), '23514', 'lead removed without replacement');
  assert.equal(await inTx(app, async (t) => {
    await t.query(`update case_members set removed_by = $2, end_cause = 'ROLE_CHANGED' where id = $1`, [lead.id, io]);
    await insertMember(t, c.id, io, 'INVESTIGATOR', d.id, io);
  }), '23514', 'lead role-changed away');
  // Atomic swap, the old lead staying as INVESTIGATOR.
  const io2 = await person('INVESTIGATING_OFFICER', d.id);
  assert.equal(await inTx(app, async (t) => {
    await t.query(`update case_members set removed_by = $2, end_cause = 'LEAD_CHANGED', removal_reason = 'handover' where id = $1`, [lead.id, io]);
    await insertMember(t, c.id, io2, 'LEAD_INVESTIGATOR', d.id, io);
    await insertMember(t, c.id, io, 'INVESTIGATOR', d.id, io);
  }), 'OK');
  assert.equal((await leadRow(c.id)).user_id, io2);
  // Concurrent swaps: exactly one wins.
  const io3 = await person('INVESTIGATING_OFFICER', d.id); const io4 = await person('INVESTIGATING_OFFICER', d.id);
  const cur = await leadRow(c.id);
  const extra = new pg.Pool({ connectionString: databaseUrl('app', TEST_DB), max: 2 }); assertTestUrl(databaseUrl('app', TEST_DB));
  try {
    const swap = (to: string) => inTx(extra, async (t) => {
      await t.query("set local lock_timeout = '10s'");
      const r = await t.query(`update case_members set removed_by = $2, end_cause = 'LEAD_CHANGED', removal_reason = 'race' where id = $1 and removed_at is null`, [cur.id, io]);
      if (r.rowCount !== 1) throw Object.assign(new Error('lead already changed'), { code: 'LOST' });
      await insertMember(t, c.id, to, 'LEAD_INVESTIGATOR', d.id, io);
    });
    const results = (await Promise.all([swap(io3), swap(io4)])).sort();
    assert.equal(results.filter((r) => r === 'OK').length, 1, JSON.stringify(results));
  } finally { await extra.end(); }
  assert.equal((await app.query(`select count(*)::int n from case_members where case_id = $1 and case_role = 'LEAD_INVESTIGATOR' and removed_at is null`, [c.id])).rows[0].n, 1);
});

test('T-DB-38 grants: exact table and column privileges; no access to the counter; owner-only DDL; definer function hygiene', async () => {
  const { rows } = await owner.query(`select table_name, privilege_type from information_schema.role_table_grants where grantee = 'abhilekh_app'
    and table_name in ('case_categories','cases','case_reference_sequences','case_members','case_events') order by 1, 2`);
  assert.deepEqual(rows.map((r) => `${r.table_name}:${r.privilege_type}`), [
    'case_categories:INSERT', 'case_categories:SELECT', 'case_events:SELECT', 'case_members:INSERT', 'case_members:SELECT', 'cases:INSERT', 'cases:SELECT']);
  const cols = async (t: string, p: string) => (await owner.query(`select column_name from information_schema.column_privileges where grantee = 'abhilekh_app'
    and table_name = $1 and privilege_type = $2 order by 1`, [t, p])).rows.map((r) => r.column_name);
  assert.deepEqual(await cols('case_categories', 'UPDATE'), ['description', 'is_active', 'name', 'sort_order', 'updated_at']);
  assert.deepEqual(await cols('cases', 'UPDATE'), ['archive_reason', 'archived_at', 'archived_by', 'category_id', 'closed_at', 'description',
    'is_archived', 'priority', 'row_version', 'status', 'status_changed_at', 'title', 'updated_at']);
  assert.deepEqual(await cols('case_members', 'UPDATE'), ['end_cause', 'removal_reason', 'removed_at', 'removed_by']);
  // Phase 8 M1 (approved 2026-12-10) adds INSERT on related_document_id (T-DB-62).
  assert.deepEqual(await cols('case_events', 'INSERT'), ['actor_user_id', 'case_id', 'details', 'event_type', 'occurred_at', 'related_document_id', 'related_user_id', 'request_id', 'summary']);
  assert.deepEqual(await cols('case_reference_sequences', 'SELECT'), []);
  const { d, io } = await world();
  const c = await createCase(io, d.id);
  const denied: Array<[string, string]> = [
    ['read counter', 'select * from case_reference_sequences'],
    ['write counter', `update case_reference_sequences set last_value = 0`],
    ['insert counter', `insert into case_reference_sequences (department_id, year, last_value) values ('${d.id}', 2026, 1)`],
    ['update code', `update case_categories set code = 'X_Y' where code = 'OTHER'`],
    ['update is_system', `update case_categories set is_system = false where code = 'OTHER'`],
    ['update case_role', `update case_members set case_role = 'REVIEWER' where case_id = '${c.id}'`],
    ['update history', `update case_events set summary = 'x'`],
    ['nextval', `select nextval('case_events_id_seq')`],
    ['create or replace', `create or replace function case_role_eligible(cr case_role, role_code text, same_department boolean) returns boolean language sql as 'select true'`],
    ['drop trigger', 'drop trigger case_members_guard on case_members'],
    ['session_replication_role', 'set session_replication_role = replica'],
    ...['case_categories', 'cases', 'case_reference_sequences', 'case_members', 'case_events'].flatMap((t): Array<[string, string]> => [
      [`delete ${t}`, `delete from ${t}`], [`truncate ${t}`, `truncate ${t}`], [`disable ${t}`, `alter table ${t} disable trigger all`], [`drop ${t}`, `drop table ${t}`]]),
  ];
  const got: string[] = [];
  for (const [name, sql] of denied) { const e = await sqlError(app, sql); if (e.code !== '42501') got.push(`${name}: ${e.code}`); }
  assert.deepEqual(got, []);
  const e = await sqlError(app, `insert into case_events (id, case_id, event_type, summary) values (1, $1, 'CASE_UPDATED', 'x')`, [c.id]);
  assert.ok(['42501', '428C9'].includes(e.code), e.code);
  const { rows: fns } = await owner.query(`select p.proname, p.prosecdef, p.proconfig, pg_get_userbyid(p.proowner) as owner,
      has_function_privilege('public', p.oid, 'EXECUTE') as public_exec, has_function_privilege('abhilekh_app', p.oid, 'EXECUTE') as app_exec
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname in
    ('case_categories_before_write','case_reference_year','cases_guard_insert','cases_set_reference','cases_guard_update','case_role_eligible',
     'case_members_guard','case_exactly_one_lead','case_events_before_insert','case_events_reject_change') order by 1`);
  assert.equal(fns.length, 10);
  for (const f of fns) {
    assert.equal(f.public_exec, false, `${f.proname}: no PUBLIC EXECUTE`);
    assert.equal(f.app_exec, f.proname === 'case_role_eligible', `${f.proname}: app EXECUTE`);
    assert.equal(f.prosecdef, f.proname === 'cases_set_reference', `${f.proname}: SECURITY DEFINER only for the reference trigger`);
    assert.equal(f.owner, 'abhilekh_owner');
  }
  assert.deepEqual(fns.find((f) => f.proname === 'cases_set_reference').proconfig, ['search_path=pg_catalog, public']);
});

test('T-DB-39 references: concurrent creations get consecutive numbers; rollbacks leave no gap; IST year boundary; beyond 999999', async () => {
  const { d, io } = await world();
  const N = 8;
  const wide = new pg.Pool({ connectionString: databaseUrl('app', TEST_DB), max: N }); assertTestUrl(databaseUrl('app', TEST_DB));
  try {
    // First-of-year race included: the counter row does not exist before these run.
    const refs = await Promise.all(Array.from({ length: N }, async () => {
      const c = await wide.connect();
      try {
        await c.query('begin');
        const { rows: [r] } = await insertCase(c, io, d.id, await OTHER());
        await insertMember(c, r.id, io, 'LEAD_INVESTIGATOR', d.id, io);
        await c.query('commit');
        return r.reference_number as string;
      } finally { c.release(); }
    }));
    const nums = refs.map((r) => Number(r.split('-')[2])).sort((a, b) => a - b);
    assert.deepEqual(nums, Array.from({ length: N }, (_, i) => i + 1));
  } finally { await wide.end(); }
  // A rolled-back creation (explicit rollback, and a G-7 failure at commit) leaves no gap.
  assert.equal(await inTx(app, async (t) => { await insertCase(t, io, d.id, await OTHER()); }, true), 'OK');
  assert.equal(await inTx(app, async (t) => { await insertCase(t, io, d.id, await OTHER()); }), '23514');
  const next = await createCase(io, d.id);
  assert.equal(Number(next.reference_number.split('-')[2]), N + 1);
  // Other departments are independent.
  const other = await world();
  assert.match((await createCase(other.io, other.d.id)).reference_number, /-000001$/);
  // Year in India (UTC+05:30): 31 Dec 18:29:59.999 UTC is still 2026; 18:30 UTC is 2027.
  const { rows: [y] } = await owner.query(`select case_reference_year('2026-12-31T18:29:59.999Z') a, case_reference_year('2026-12-31T18:30:00Z') b`);
  assert.deepEqual([y.a, y.b], [2026, 2027]);
  // Beyond 999999 the number grows a digit and is still valid and unique.
  const big = await world();
  await createCase(big.io, big.d.id);
  await owner.query(`update case_reference_sequences set last_value = 999999 where department_id = $1`, [big.d.id]);
  assert.match((await createCase(big.io, big.d.id)).reference_number, new RegExp(`^${big.d.code}-\\d{4}-1000000$`));
});

test('T-DB-40 case_events: append-only for app and owner; occurred_at from the database', async () => {
  const { d, io } = await world();
  const c = await createCase(io, d.id);
  const { rows: [ev] } = await app.query(`insert into case_events (case_id, event_type, actor_user_id, summary, details, occurred_at)
    values ($1, 'CASE_CREATED', $2, 'Case created', '{"title":"x"}', now() - interval '1 year') returning id, occurred_at`, [c.id, io]);
  assert.ok(near(ev.occurred_at), 'occurred_at overridden');
  for (const sql of [`update case_events set summary = 'x' where id = ${ev.id}`, `delete from case_events where id = ${ev.id}`]) {
    assert.equal((await sqlError(app, sql)).code, '42501', `app: ${sql}`);
  }
  for (const sql of [`update case_events set summary = 'x' where id = ${ev.id}`, `delete from case_events where id = ${ev.id}`, 'truncate case_events']) {
    const e = await sqlError(owner, sql);
    assert.equal(e.code, 'P0001', `owner: ${sql}`);
    assert.match(e.message, /append-only/);
  }
});

test('T-DB-41 categories: editable fields, immutable code and is_system, OTHER can never be deactivated', async () => {
  const id = await category();
  const { rows: [r] } = await app.query(`update case_categories set name = $2, description = 'd', sort_order = 5, is_active = false, updated_at = now() - interval '1 year' where id = $1 returning *`, [id, `Renamed ${uniq()}`]);
  assert.equal(r.is_active, false); assert.ok(near(r.updated_at));
  assert.equal((await sqlError(owner, `update case_categories set code = 'T7_CHANGED' where id = $1`, [id])).code, 'P0001');
  assert.equal((await sqlError(owner, `update case_categories set is_system = true where id = $1`, [id])).code, 'P0001');
  assert.equal((await sqlError(app, `update case_categories set is_active = false where code = 'OTHER'`)).code, '23514');
});

test('T-DB-42 Prisma 7 client as abhilekh_app: create a case without a reference, read trigger-set values, update bumps row_version', async () => {
  const { d, io } = await world();
  const prisma = createAppPrismaClient();
  try {
    const created = await prisma.$transaction(async (t) => {
      const c = await t.case.create({ data: { title: 'Prisma case', categoryId: await OTHER(), owningDepartmentId: d.id, createdById: io, priority: 'HIGH' } });
      await t.caseMember.create({ data: { caseId: c.id, userId: io, caseRole: 'LEAD_INVESTIGATOR', viaDepartmentId: d.id, assignedById: io } });
      await t.caseEvent.create({ data: { caseId: c.id, eventType: 'CASE_CREATED', actorUserId: io, summary: 'Case created', details: { title: c.title } } });
      return c;
    });
    assert.match(created.referenceNumber, new RegExp(`^${d.code}-\\d{4}-000001$`));
    assert.equal(created.rowVersion, 1); assert.equal(created.status, 'NEW');
    const updated = await prisma.case.update({ where: { id: created.id }, data: { title: 'Prisma renamed' } });
    assert.equal(updated.rowVersion, 2);
    const loaded = await prisma.case.findUniqueOrThrow({ where: { id: created.id }, include: { members: true, events: true, category: true } });
    assert.equal(loaded.members.length, 1); assert.equal(loaded.events.length, 1); assert.equal(loaded.category.code, 'OTHER');
    await assert.rejects(prisma.caseReferenceSequence.findMany(), /permission denied|42501/i);
    await assert.rejects(prisma.case.delete({ where: { id: created.id } }), /permission denied|42501/i);
  } finally { await prisma.$disconnect(); }
});

test('T-DB-43 concurrency with Phase 6: department deactivation vs. case work; user deactivation keeps the lead row', async (t) => {
  const extra = new pg.Pool({ connectionString: databaseUrl('app', TEST_DB), max: 2 }); assertTestUrl(databaseUrl('app', TEST_DB));
  try {
    // (a) Case creation first: deactivation waits for it, then succeeds; later case work is refused.
    {
      const { d, io } = await world();
      const a = await extra.connect(); const b = await extra.connect();
      try {
        await a.query('begin'); await b.query('begin');
        await a.query("set local lock_timeout = '10s'"); await b.query("set local lock_timeout = '10s'");
        const { rows: [r] } = await insertCase(a, io, d.id, await OTHER());
        const deact = b.query(`update departments set status = 'INACTIVE', status_reason = 'race' where id = $1`, [d.id]).then(() => b.query('commit')).then(() => 'OK', (e) => e.code);
        await insertMember(a, r.id, io, 'LEAD_INVESTIGATOR', d.id, io);
        const create = await a.query('commit').then(() => 'OK', (e) => e.code);
        const dres = await deact;
        t.diagnostic(`creation first: create=${create} deactivate=${dres}`);
        assert.deepEqual([create, dres], ['OK', 'OK']);
        assert.equal((await sqlError(app, `update cases set title = 'x' where id = $1`, [r.id])).code, '23514', 'frozen afterwards');
      } finally { a.release(); b.release(); }
    }
    // (b) Deactivation first: the creation waits, then sees INACTIVE and is refused.
    {
      const { d, io } = await world();
      const a = await extra.connect(); const b = await extra.connect();
      try {
        await a.query('begin'); await b.query('begin');
        await a.query("set local lock_timeout = '10s'"); await b.query("set local lock_timeout = '10s'");
        await b.query(`update departments set status = 'INACTIVE', status_reason = 'race' where id = $1`, [d.id]);
        const create = insertCase(a, io, d.id, await OTHER()).then(() => a.query('commit')).then(() => 'OK', async (e) => { await a.query('rollback').catch(() => undefined); return e.code; });
        const dres = await b.query('commit').then(() => 'OK', (e) => e.code);
        const cres = await create;
        t.diagnostic(`deactivation first: deactivate=${dres} create=${cres}`);
        assert.deepEqual([dres, cres], ['OK', '23514']);
      } finally { a.release(); b.release(); }
    }
    // (c) Deactivating a user who leads a case succeeds (D-15 cascade); the lead row stays for history.
    {
      const { d, io } = await world();
      const c = await createCase(io, d.id);
      const code = await inTx(app, async (x) => {
        await x.query(`update users set status = 'DEACTIVATED', status_reason = 'test', primary_department_id = null where id = $1`, [io]);
        await x.query(`update user_role_assignments set revoked_at = now(), revoke_cause = 'USER_DEACTIVATED' where user_id = $1 and revoked_at is null`, [io]);
        await x.query(`update department_memberships set status = 'ENDED', ended_at = now(), end_reason = 'test', end_cause = 'USER_DEACTIVATED' where user_id = $1`, [io]);
      });
      assert.equal(code, 'OK');
      assert.equal((await leadRow(c.id)).user_id, io, 'lead row kept; it grants nothing (§6.3)');
    }
  } finally { await extra.end(); }
});

test('T-DB-44 parity: case_role_eligible equals CASE_ROLE_ELIGIBILITY for every case role, app role and department relation', async () => {
  const mismatches: string[] = [];
  for (const cr of CASE_ROLES) for (const role of ALL_ROLES) for (const same of [true, false]) {
    const ts = CASE_ROLE_ELIGIBILITY[cr].some((e) => e.role === role && (e.crossDepartment || same));
    const { rows: [r] } = await owner.query(`select case_role_eligible($1::case_role, $2, $3) as ok`, [cr, role, same]);
    if (r.ok !== ts) mismatches.push(`${cr}/${role}/${same ? 'same' : 'cross'}: sql=${r.ok} ts=${ts}`);
  }
  assert.deepEqual(mismatches, []);
});

test('T-DB-45 bypass attempts by the runtime role with raw SQL are refused', async () => {
  const { d, io } = await world();
  const c = await createCase(io, d.id);
  const sa = await person('SUPER_ADMIN', d.id); const aud = await person('AUDITOR', d.id); const da = await person('DEPARTMENT_ADMIN', d.id);
  const ioOther = await world();
  const lead = await leadRow(c.id);
  const attempts: Array<[string, () => Promise<string>, string]> = [
    ['SA as member', () => inTx(app, (t) => insertMember(t, c.id, sa, 'INVESTIGATOR', d.id, io)), '23514'],
    ['Auditor as member', () => inTx(app, (t) => insertMember(t, c.id, aud, 'REVIEWER', d.id, io)), '23514'],
    ['DA-only as member', () => inTx(app, (t) => insertMember(t, c.id, da, 'CONTRIBUTOR', d.id, io)), '23514'],
    ['IO of another department as investigator', () => inTx(app, (t) => insertMember(t, c.id, ioOther.io, 'INVESTIGATOR', ioOther.d.id, io)), '23514'],
    ['skip the state machine', () => inTx(app, (t) => t.query(`update cases set status = 'PENDING' where id = $1`, [c.id])), '23514'],
    ['archive an open case', () => inTx(app, (t) => t.query(`update cases set is_archived = true, archived_by = $2, archive_reason = 'r' where id = $1`, [c.id, io])), '23514'],
    ['remove the only lead', () => inTx(app, (t) => t.query(`update case_members set removed_by = $2, end_cause = 'REMOVED', removal_reason = 'r' where id = $1`, [lead.id, io])), '23514'],
    ['choose a reference', () => inTx(app, async (t) => { await t.query(`insert into cases (reference_number, title, category_id, owning_department_id, created_by) values ($1, 'x', $2, $3, $4)`, [`${d.code}-2026-000500`, await OTHER(), d.id, io]); }), 'P0001'],
    ['advance the counter', () => inTx(app, (t) => t.query(`update case_reference_sequences set last_value = last_value + 5`)), '42501'],
    ['rewrite history', () => inTx(app, (t) => t.query(`delete from case_events where case_id = $1`, [c.id])), '42501'],
  ];
  const wrong: string[] = [];
  for (const [name, run, expected] of attempts) { const got = await run(); if (got !== expected) wrong.push(`${name}: ${got} (expected ${expected})`); }
  assert.deepEqual(wrong, []);
});
