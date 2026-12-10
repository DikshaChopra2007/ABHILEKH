// T-DB-50..66: Phase 8 document schema (PHASE_8_M1_SCHEMA_DESIGN.md rev. 2 §9),
// on the isolated test server only, as the runtime role abhilekh_app unless
// marked (owner). Synthetic data only: no file bytes are stored anywhere (the
// database holds metadata; storage keys point at objects that do not exist).
// Rows can't be deleted (Q-21, I-12), so every test creates its own uniquely
// named users, departments, cases and documents. Owner statements that would
// destroy data if a guard were missing run inside transactions that are ALWAYS
// rolled back.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import pg from 'pg';
import { pool, sqlError, TEST_DB } from './helpers.ts';
import { databaseUrl } from '../src/urls.ts';
import { assertTestUrl } from './test-target.ts';
import { createAppPrismaClient } from '../src/db.ts';
// Parity source (T-DB-63): the backend's membership effectiveness rule. Pure module, no Nest imports.
import { CASE_ROLES, caseMembershipEligibility, type CaseRole } from '../../backend/src/security/authorization/case-role-matrix.ts';
import type { AuthorizationSubject } from '../../backend/src/security/authorization/subject.ts';
import type { RoleCode } from '../../backend/src/security/authorization/roles.ts';

const app = pool('app');
const owner = pool('owner');
test.after(async () => { await app.end(); await owner.end(); });

type Q = pg.Pool | pg.PoolClient;
const uniq = () => randomUUID().replace(/-/g, '').slice(0, 10);
const deptCode = () => `T${uniq().toUpperCase().replace(/[^A-Z0-9]/g, 'X').slice(0, 9)}`;
const near = (d: Date | string) => Math.abs(Date.now() - new Date(d).getTime()) < 60000;
const hex64 = () => createHash('sha256').update(randomUUID()).digest('hex');
const BUCKET = 'abhilekh-evidence-test';
const evidenceKey = (caseId: string, docId: string, verId: string) => `v1/cases/${caseId}/documents/${docId}/versions/${verId}`;
const inDays = (d: number) => new Date(Date.now() + d * 86400000);
// Short expiries are computed from the DATABASE clock: the host and the database container clocks can
// drift apart (e.g. WSL 2 after a host sleep), and the guards compare with the database's now().

// ---------- Phase 6/7 fixtures (as 07-phase7-cases) ----------
async function user(): Promise<string> {
  const u = uniq();
  const { rows: [r] } = await app.query(
    `insert into users (username, email, full_name, status, keycloak_subject) values ($1, $2, 'Synthetic User', 'ACTIVE', $3) returning id`,
    [`t8-${u}`, `t8-${u}@example.test`, `kc-${randomUUID()}`]);
  return r.id;
}
async function dept(): Promise<string> {
  const { rows: [r] } = await app.query(`insert into departments (code, name) values ($1, $2) returning id`, [deptCode(), `Dept ${uniq()}`]);
  return r.id;
}
const setDept = (d: string, s: 'ACTIVE' | 'INACTIVE') => app.query(`update departments set status = $2, status_reason = 'test' where id = $1`, [d, s]);
async function person(role: string, d: string): Promise<string> {
  const u = await user();
  await app.query(`insert into department_memberships (user_id, department_id) values ($1, $2)`, [u, d]);
  await app.query(`insert into user_role_assignments (user_id, role_code, role_scope, department_id) values ($1, $2, 'DEPARTMENT', $3)`, [u, role, d]);
  return u;
}
const revokeRoles = (u: string) => app.query(`update user_role_assignments set revoked_at = now(), revoke_cause = 'MANUAL', revoke_reason = 'test' where user_id = $1 and revoked_at is null`, [u]);
const endMemberships = async (u: string) => {
  await app.query(`update user_role_assignments set revoked_at = now(), revoke_cause = 'MEMBERSHIP_ENDED' where user_id = $1 and revoked_at is null`, [u]);
  await app.query(`update department_memberships set status = 'ENDED', ended_at = now(), end_reason = 'test', end_cause = 'MANUAL' where user_id = $1`, [u]);
};
const deactivateUser = (u: string) => inTx(app, async (x) => {
  await x.query(`update users set status = 'DEACTIVATED', status_reason = 'test', primary_department_id = null where id = $1`, [u]);
  await x.query(`update user_role_assignments set revoked_at = now(), revoke_cause = 'USER_DEACTIVATED' where user_id = $1 and revoked_at is null`, [u]);
  await x.query(`update department_memberships set status = 'ENDED', ended_at = now(), end_reason = 'test', end_cause = 'USER_DEACTIVATED' where user_id = $1`, [u]);
});
let caseOther: string | undefined;
const CASE_OTHER = async () => (caseOther ??= (await app.query(`select id from case_categories where code = 'OTHER'`)).rows[0].id as string);
const insertMember = (c: Q, caseId: string, u: string, role: string, via: string, by: string) =>
  c.query(`insert into case_members (case_id, user_id, case_role, via_department_id, assigned_by) values ($1, $2, $3, $4, $5) returning *`, [caseId, u, role, via, by]);
const closeMember = (c: Q, caseId: string, u: string, by: string) =>
  c.query(`update case_members set removed_by = $3, end_cause = 'REMOVED', removal_reason = 'test removal' where case_id = $1 and user_id = $2 and removed_at is null`, [caseId, u, by]);
const setCaseStatus = (caseId: string, s: string) => app.query(`update cases set status = $2 where id = $1`, [caseId, s]);
const archiveCase = (caseId: string, by: string) => app.query(`update cases set is_archived = true, archived_by = $2, archive_reason = 'retention' where id = $1`, [caseId, by]);

/** Runs fn in a transaction on its own client; commits (or rolls back when `rollback`); returns 'OK' or 'SQLSTATE[:constraint]'. */
async function inTx(p: pg.Pool, fn: (c: pg.PoolClient) => Promise<unknown>, rollback = false): Promise<string> {
  const c = await p.connect();
  try {
    await c.query('begin');
    await fn(c);
    await c.query(rollback ? 'rollback' : 'commit');
    return 'OK';
  } catch (e: any) {
    await c.query('rollback').catch(() => undefined);
    return e.constraint ? `${e.code}:${e.constraint}` : (e.code ?? `ERR ${e.message}`);
  } finally {
    c.release();
  }
}
const code = (r: string) => r.split(':')[0];

/** A case in department `d` led by an Investigating Officer, with one member of every other case role. */
async function fullCase() {
  const d = await dept();
  const e = await dept(); // a second department: cross-department members (Q-02)
  const lead = await person('INVESTIGATING_OFFICER', d);
  const { rows: [c] } = await inTxRow(async (x) => {
    const r = await x.query(`insert into cases (title, category_id, owning_department_id, created_by) values ('Synthetic case', $1, $2, $3) returning *`, [await CASE_OTHER(), d, lead]);
    await insertMember(x, r.rows[0].id, lead, 'LEAD_INVESTIGATOR', d, lead);
    return r;
  });
  const inv = await person('POLICE_OFFICER', d);
  const con = await person('FORENSIC_EXPERT', e);
  const rev = await person('PROSECUTOR', d);
  const rv = await person('COURT_AUTHORITY', e);
  const da = await person('DEPARTMENT_ADMIN', d);
  const io2 = await person('INVESTIGATING_OFFICER', d); // same department, NOT a member
  await insertMember(app, c.id, inv, 'INVESTIGATOR', d, lead);
  await insertMember(app, c.id, con, 'CONTRIBUTOR', e, lead);
  await insertMember(app, c.id, rev, 'REVIEWER', d, lead);
  await insertMember(app, c.id, rv, 'RESTRICTED_VIEWER', e, lead);
  return { caseId: c.id as string, d, e, lead, inv, con, rev, rv, da, io2 };
}
async function inTxRow(fn: (c: pg.PoolClient) => Promise<pg.QueryResult>): Promise<pg.QueryResult> {
  const c = await app.connect();
  try {
    await c.query('begin');
    const r = await fn(c);
    await c.query('commit');
    return r;
  } catch (e) {
    await c.query('rollback').catch(() => undefined);
    throw e;
  } finally { c.release(); }
}

// ---------- Phase 8 fixtures ----------
let docOther: string | undefined;
const DOC_OTHER = async () => (docOther ??= (await app.query(`select id from document_categories where code = 'OTHER'`)).rows[0].id as string);
async function docCategory(active = true): Promise<string> {
  const { rows: [r] } = await app.query(`insert into document_categories (code, name, is_active) values ($1, $2, $3) returning id`,
    [`T8_${uniq().toUpperCase()}`, `Doc category ${uniq()}`, active]);
  return r.id;
}
type VersionOpts = Partial<{ id: string; number: number; key: string; ext: string; mime: string; declared: string | null; note: string | null;
  filename: string; scan: 'CLEAN' | 'NOT_SCANNED'; engine: string | null; scannedAt: Date | null; size: number; sha: string;
  objectVersion: string | null; bucket: string; macro: boolean }>;
function insertVersion(c: Q, caseId: string, docId: string, by: string, o: VersionOpts = {}) {
  const id = o.id ?? randomUUID();
  const n = o.number ?? 1;
  const clean = (o.scan ?? 'CLEAN') === 'CLEAN';
  return c.query(`insert into document_versions (id, document_id, version_number, storage_bucket, storage_key, storage_object_version_id,
      original_filename, file_extension, declared_mime_type, detected_mime_type, size_bytes, sha256, scan_status, scan_engine,
      scan_signature_version, scanned_at, macro_present, change_note, uploaded_by, uploaded_at)
    values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, now() - interval '1 year') returning *`,
  [id, docId, n, o.bucket ?? BUCKET, o.key ?? evidenceKey(caseId, docId, id), o.objectVersion === undefined ? `ov-${randomUUID()}` : o.objectVersion,
    o.filename ?? 'synthetic-file.pdf', o.ext ?? 'pdf', o.declared === undefined ? 'application/pdf' : o.declared, o.mime ?? 'application/pdf',
    o.size ?? 1024, o.sha ?? hex64(), o.scan ?? 'CLEAN',
    o.engine !== undefined ? o.engine : (clean ? 'ClamAV 1.4.3' : null), clean ? '27500' : null,
    o.scannedAt !== undefined ? o.scannedAt : (clean ? new Date() : null), o.macro ?? false,
    o.note !== undefined ? o.note : (n > 1 ? `Version ${n}` : null), by]);
}
function insertDocument(c: Q, caseId: string, by: string, o: { id: string; versionId: string; title?: string; category?: string; description?: string | null; number?: number }) {
  return o.number === undefined
    ? c.query(`insert into documents (id, case_id, title, description, category_id, current_version_id, created_by, created_at)
        values ($1, $2, $3, $4, $5, $6, $7, now() - interval '1 year') returning *`,
      [o.id, caseId, o.title ?? 'Synthetic document', o.description ?? null, o.category, o.versionId, by])
    : c.query(`insert into documents (id, case_id, document_number, title, category_id, current_version_id, created_by)
        values ($1, $2, $3, 'x', $4, $5, $6) returning *`, [o.id, caseId, o.number, o.category, o.versionId, by]);
}
/** Inserts a document and its version 1 on `c` (no commit): the approved order, document first. */
async function docWithV1(c: Q, caseId: string, by: string, o: { title?: string; category?: string; description?: string | null } & { v?: VersionOpts } = {}) {
  const id = randomUUID(); const versionId = o.v?.id ?? randomUUID();
  const { rows: [doc] } = await insertDocument(c, caseId, by, { id, versionId, title: o.title, category: o.category ?? (await DOC_OTHER()), description: o.description });
  const { rows: [ver] } = await insertVersion(c, caseId, id, by, { ...o.v, id: versionId, number: 1 });
  return { doc, ver };
}
/** Committed document with version 1. */
async function createDocument(caseId: string, by: string, o: Parameters<typeof docWithV1>[3] = {}) {
  let out: Awaited<ReturnType<typeof docWithV1>> | undefined;
  const r = await inTx(app, async (c) => { out = await docWithV1(c, caseId, by, o); });
  assert.equal(r, 'OK', `createDocument: ${r}`);
  return out!;
}
/** Attempts a committed document; returns 'OK' or the error. */
const tryDocument = (caseId: string, by: string, o: Parameters<typeof docWithV1>[3] = {}) => inTx(app, (c) => docWithV1(c, caseId, by, o));
/** The approved new-version transaction: lock the document, insert version n, point the document at it. */
async function versionTx(c: Q, caseId: string, docId: string, by: string, n: number, o: VersionOpts = {}) {
  const { rows: [ver] } = await insertVersion(c, caseId, docId, by, { ...o, number: n });
  await c.query(`update documents set current_version_id = $2, latest_version_number = $3 where id = $1`, [docId, ver.id, n]);
  return ver;
}
const tryVersion = (caseId: string, docId: string, by: string, n: number, o: VersionOpts = {}) => inTx(app, (c) => versionTx(c, caseId, docId, by, n, o));
/** expires: a Date, or an interval string added to the database's now() (e.g. '1.5 seconds'). */
const insertGrant = (c: Q, docId: string, grantee: string, by: string, expires: Date | string = '7 days', reason = 'Court order (synthetic)') =>
  c.query(`insert into document_access_grants (document_id, grantee_user_id, granted_by, expires_at, reason, granted_at)
    values ($1, $2, $3, ${typeof expires === 'string' ? 'now() + $4::interval' : '$4'}, $5, now() - interval '1 year') returning *`, [docId, grantee, by, expires, reason]);
const tryGrant = (docId: string, grantee: string, by: string, expires?: Date | string) => inTx(app, (c) => insertGrant(c, docId, grantee, by, expires));
const revoke = (c: Q, grantId: string, by: string, reason = 'No longer needed') =>
  c.query(`update document_access_grants set revoked_by = $2, revoke_reason = $3 where id = $1`, [grantId, by, reason]);
const recordExpiry = (c: Q, grantId: string) =>
  c.query(`update document_access_grants set expiry_recorded_at = now() where id = $1`, [grantId]);

// ============================================================================
test('T-DB-50 schema: enums, tables, triggers and hand-written objects exist; 9 categories seeded; no bytea column anywhere', async (t) => {
  const { rows: [clk] } = await owner.query(`select now() as db`);
  t.diagnostic(`clock skew database - host: ${new Date(clk.db).getTime() - Date.now()} ms (expiry tests use the database clock)`);
  const q = async (sql: string, p: unknown[] = []) => (await owner.query(sql, p)).rows;
  const labels = async (t: string) => (await q(`select e.enumlabel from pg_enum e join pg_type t on t.oid = e.enumtypid where t.typname = $1 order by e.enumsortorder`, [t])).map((r) => r.enumlabel);
  assert.deepEqual(await labels('document_status'), ['ACTIVE', 'ARCHIVED']);
  assert.deepEqual(await labels('scan_status'), ['CLEAN', 'NOT_SCANNED']);
  const seed = await q(`select code, name, is_system, is_active, sort_order from document_categories where code !~ '^T8_' order by sort_order`);
  assert.deepEqual(seed.map((r) => r.code), ['FIR', 'INVESTIGATION_REPORT', 'WITNESS_STATEMENT', 'FORENSIC_REPORT', 'CHARGE_SHEET', 'COURT_ORDER',
    'LEGAL_NOTICE', 'EVIDENCE_RECORD', 'OTHER']);
  assert.deepEqual(seed.filter((r) => r.is_system).map((r) => r.code), ['OTHER']);
  assert.ok(seed.every((r) => r.is_active));
  assert.deepEqual(await q(`select table_name, column_name from information_schema.columns where table_schema = 'public' and data_type = 'bytea'`), [],
    'T-DOC-01: no file bytes in the database');
  const triggers = async (t: string) => (await q(`select tgname from pg_trigger where tgrelid = $1::regclass and not tgisinternal order by 1`, [t])).map((r) => r.tgname);
  assert.deepEqual(await triggers('document_categories'), ['document_categories_before_write']);
  assert.deepEqual(await triggers('documents'), ['documents_guard_insert', 'documents_guard_update', 'documents_no_delete', 'documents_no_truncate', 'documents_versions_consistent']);
  assert.deepEqual(await triggers('document_versions'), ['document_versions_consistent', 'document_versions_guard_insert', 'document_versions_immutable', 'document_versions_no_truncate']);
  assert.deepEqual(await triggers('document_access_grants'), ['document_access_grants_guard', 'document_access_grants_no_delete', 'document_access_grants_no_truncate']);
  assert.ok((await triggers('case_members')).includes('case_members_removed_viewer_grants'));
  const disabled = await q(`select tgname from pg_trigger where not tgisinternal and tgenabled <> 'O' and tgrelid in
    ('document_categories'::regclass, 'documents'::regclass, 'document_versions'::regclass, 'document_access_grants'::regclass, 'case_members'::regclass, 'case_events'::regclass)`);
  assert.deepEqual(disabled, [], 'every guard is enabled');
  const idx = (await q(`select indexname, indexdef from pg_indexes where tablename in ('document_access_grants', 'case_events', 'document_categories')`));
  const def = (n: string) => idx.find((r) => r.indexname === n)?.indexdef ?? '';
  assert.match(def('document_access_grants_open_uq'), /UNIQUE .* WHERE \(\(revoked_at IS NULL\) AND \(expiry_recorded_at IS NULL\)\)/);
  assert.match(def('document_access_grants_expires_open_idx'), /WHERE/);
  assert.match(def('case_events_related_document_idx'), /WHERE \(related_document_id IS NOT NULL\)/);
  assert.match(def('document_categories_name_lower_uq'), /lower/);
  // M1-D5: OTHER can never be deactivated; code and is_system are immutable (GD-1), for the owner too.
  assert.equal((await sqlError(app, `update document_categories set is_active = false where code = 'OTHER'`)).code, '23514');
  assert.equal((await sqlError(app, `insert into document_categories (code, name, is_system) values ('T8_SYS_${uniq().toUpperCase()}', 'Fake system ${uniq()}', true)`)).code, '23514');
  const cat = await docCategory(true);
  assert.equal(code(await inTx(owner, (c) => c.query(`update document_categories set code = 'T8_CHANGED' where id = $1`, [cat]), true)), 'P0001');
  assert.equal(code(await inTx(owner, (c) => c.query(`update document_categories set is_system = true where id = $1`, [cat]), true)), 'P0001');
});

test('T-DB-51 CHECKs: text limits in code points, filename bytes and characters, format pairs, hashes, scan facts, notes, grants', async () => {
  const k = await fullCase();
  const bad = async (v: VersionOpts) => tryDocument(k.caseId, k.lead, { v });
  const refusedVersion: Array<[string, VersionOpts, string]> = [
    ['slash in filename', { filename: 'a/b.pdf' }, '23514:document_versions_filename_ck'],
    ['backslash in filename', { filename: 'a\\b.pdf' }, '23514:document_versions_filename_ck'],
    ['control character in filename', { filename: 'a\u0007b.pdf' }, '23514:document_versions_filename_ck'],
    ['blank filename', { filename: '   ' }, '23514:document_versions_filename_ck'],
    ['filename over 255 bytes (128 two-byte characters)', { filename: 'é'.repeat(128) }, '23514:document_versions_filename_ck'],
    ['extension outside D-2', { ext: 'exe' }, '23514:document_versions_extension_ck'],
    ['upper-case extension', { ext: 'PDF' }, '23514:document_versions_extension_ck'],
    ['extension and detected type disagree', { ext: 'pdf', mime: 'image/png' }, '23514:document_versions_mime_ck'],
    ['docx recorded as msword', { ext: 'docx', mime: 'application/msword' }, '23514:document_versions_mime_ck'],
    ['upper-case sha256', { sha: hex64().toUpperCase() }, '23514:document_versions_sha256_ck'],
    ['short sha256', { sha: 'abc' }, '23514:document_versions_sha256_ck'],
    ['zero bytes', { size: 0 }, '23514:document_versions_size_ck'],
    ['CLEAN without engine', { engine: null }, '23514:document_versions_scan_ck'],
    ['CLEAN without scan time', { scannedAt: null }, '23514:document_versions_scan_ck'],
    ['NOT_SCANNED with a scan time', { scan: 'NOT_SCANNED', scannedAt: new Date() }, '23514:document_versions_scan_ck'],
    ['blank change note', { note: '  ' }, '23514:document_versions_change_note_ck'],
    ['bucket syntax', { bucket: 'Bad_Bucket' }, '23514:document_versions_bucket_ck'],
    ['blank object version id', { objectVersion: '   ' }, '23514:document_versions_object_version_ck'],
    ['missing object version id (M1-D2)', { objectVersion: null }, '23502'],
  ];
  const wrong: string[] = [];
  for (const [name, v, expected] of refusedVersion) { const got = await bad(v); if (got !== expected) wrong.push(`${name}: ${got} (expected ${expected})`); }
  assert.deepEqual(wrong, []);
  // Accepted: every D-2 pair, NOT_SCANNED without scan facts, a macro flag, a 255-byte name.
  for (const [ext, mime] of [['pdf', 'application/pdf'], ['jpg', 'image/jpeg'], ['jpeg', 'image/jpeg'], ['png', 'image/png'],
    ['docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'], ['doc', 'application/msword']]) {
    assert.equal(await bad({ ext, mime, filename: `scan.${ext}` }), 'OK', ext);
  }
  assert.equal(await bad({ scan: 'NOT_SCANNED' }), 'OK');
  assert.equal(await bad({ ext: 'doc', mime: 'application/msword', macro: true, declared: null }), 'OK');
  assert.equal(await bad({ filename: `${'é'.repeat(125)}.pdf` }), 'OK', '125 x 2 bytes + 4 = 254 bytes');
  assert.equal(await bad({ filename: `${'é'.repeat(125)}x.pdf` }), 'OK', 'exactly 255 bytes');
  // Documents: limits in code points (varchar counts characters, not bytes), non-blank title.
  assert.equal(await tryDocument(k.caseId, k.lead, { title: '   ' }), '23514:documents_title_ck');
  assert.equal(code(await tryDocument(k.caseId, k.lead, { title: 'x'.repeat(301) })), '22001');
  assert.equal(await tryDocument(k.caseId, k.lead, { title: '😀'.repeat(300), description: '😀'.repeat(4000) }), 'OK', '300 / 4000 code points');
  assert.equal(code(await tryDocument(k.caseId, k.lead, { description: '😀'.repeat(4001) })), '22001');
  // Version 2 needs a change note.
  const { doc } = await createDocument(k.caseId, k.lead);
  assert.equal(await tryVersion(k.caseId, doc.id, k.lead, 2, { note: null }), '23514:document_versions_change_note_ck');
  // Archive needs a non-blank reason and an archiver.
  assert.equal(await inTx(app, (c) => c.query(`update documents set status = 'ARCHIVED', archived_by = $2, archive_reason = ' ' where id = $1`, [doc.id, k.lead])), '23514:documents_archive_reason_ck');
  assert.equal(await inTx(app, (c) => c.query(`update documents set status = 'ARCHIVED' where id = $1`, [doc.id])), '23514:documents_archived_fields_ck');
  // Grants: mandatory future expiry and reason; a revocation needs a reason.
  assert.equal(await tryGrant(doc.id, k.rv, k.lead, '-1 second'), '23514:document_access_grants_expiry_ck');
  assert.equal(code(await inTx(app, (c) => c.query(`insert into document_access_grants (document_id, grantee_user_id, granted_by, reason) values ($1, $2, $3, 'r')`, [doc.id, k.rv, k.lead]))), '23502');
  assert.equal(await inTx(app, (c) => insertGrant(c, doc.id, k.rv, k.lead, '1 day', '  ')), '23514:document_access_grants_reason_ck');
  const { rows: [g] } = await insertGrant(app, doc.id, k.rv, k.lead);
  assert.equal(await inTx(app, (c) => c.query(`update document_access_grants set revoked_by = $2 where id = $1`, [g.id, k.lead])), '23514:document_access_grants_revoked_ck');
  assert.equal(await inTx(app, (c) => revoke(c, g.id, k.lead, '  ')), '23514:document_access_grants_revoke_reason_ck');
});

test('T-DB-52 uniqueness: database-assigned document numbers, version numbers, one open grant per document and grantee', async () => {
  const k = await fullCase();
  const a = await createDocument(k.caseId, k.lead);
  const b = await createDocument(k.caseId, k.inv);
  assert.deepEqual([a.doc.document_number, b.doc.document_number], [1, 2]);
  assert.equal(await inTx(app, async (c) => insertDocument(c, k.caseId, k.lead, { id: randomUUID(), versionId: randomUUID(), category: await DOC_OTHER(), number: 7 })), 'P0001',
    'a supplied document_number is refused');
  // Another case starts at 1 (numbers are per case).
  const k2 = await fullCase();
  assert.equal((await createDocument(k2.caseId, k2.lead)).doc.document_number, 1);
  // Version numbers are unique per document.
  assert.equal(await inTx(app, async (c) => { await versionTx(c, k.caseId, a.doc.id, k.lead, 2); await insertVersion(c, k.caseId, a.doc.id, k.lead, { number: 2, note: 'dup' }); }),
    '23505:document_versions_document_id_version_number_key');
  // One open grant per document and grantee; after revocation a new one may be created.
  const { rows: [g] } = await insertGrant(app, a.doc.id, k.rv, k.lead);
  assert.equal(await tryGrant(a.doc.id, k.rv, k.lead), '23505:document_access_grants_open_uq');
  await revoke(app, g.id, k.lead);
  assert.equal(await tryGrant(a.doc.id, k.rv, k.lead), 'OK');
  // The same RV may hold grants on two documents.
  assert.equal(await tryGrant(b.doc.id, k.rv, k.lead), 'OK');
});

test('T-DB-53 deferred current-version FK and GD-7: checked at COMMIT, not at insert', async () => {
  const k = await fullCase();
  const other = await createDocument(k.caseId, k.lead);
  // (a) A document whose version never arrives: the insert succeeds, the COMMIT fails.
  {
    const c = await app.connect();
    try {
      await c.query('begin');
      await insertDocument(c, k.caseId, k.lead, { id: randomUUID(), versionId: randomUUID(), category: await DOC_OTHER() });
      const e = await c.query('commit').then(() => 'OK', (x) => x.code);
      assert.ok(['23503', '23514'].includes(e), `commit refused: ${e}`);
    } finally { await c.query('rollback').catch(() => undefined); c.release(); }
  }
  // (b) The current version must belong to the SAME document (composite FK). Use a version that is
  // no longer current anywhere (so the unique index on current_version_id is not what refuses it).
  const third = await createDocument(k.caseId, k.lead);
  assert.equal(await tryVersion(k.caseId, third.doc.id, k.lead, 2), 'OK');
  const crossDoc = await inTx(app, async (c) => {
    await insertDocument(c, k.caseId, k.lead, { id: randomUUID(), versionId: third.ver.id, category: await DOC_OTHER() });
  });
  assert.ok(['23503:documents_current_version_fk', '23514'].includes(crossDoc), `a version of another document is refused at commit: ${crossDoc}`);
  // (c) Version 1 uploaded by someone other than the creator.
  assert.equal(await inTx(app, async (c) => {
    const id = randomUUID(); const vid = randomUUID();
    await insertDocument(c, k.caseId, k.lead, { id, versionId: vid, category: await DOC_OTHER() });
    await insertVersion(c, k.caseId, id, k.inv, { id: vid });
  }), '23514');
  // (d) A gap: version 3 without version 2 (the document is not touched, so only GD-7 can see it).
  assert.equal(await inTx(app, (c) => insertVersion(c, k.caseId, other.doc.id, k.lead, { number: 3 })), '23514');
  // (e) GD-7 alone: with the update guard disabled INSIDE a rolled-back owner transaction, a document
  // whose latest number moves without its current version is still refused at commit.
  assert.equal(await inTx(owner, async (c) => {
    await c.query('alter table documents disable trigger documents_guard_update');
    await insertVersion(c, k.caseId, other.doc.id, k.lead, { number: 2 });
    await c.query(`update documents set latest_version_number = 2 where id = $1`, [other.doc.id]);
    await c.query('set constraints all immediate');
  }), '23514', 'current version must be the latest');
  assert.equal((await owner.query(`select tgenabled from pg_trigger where tgname = 'documents_guard_update'`)).rows[0].tgenabled, 'O', 'guard enabled again');
  // (f) A correct new version commits.
  const v2 = await inTxReturn(async (c) => versionTx(c, k.caseId, other.doc.id, k.lead, 2));
  const { rows: [d] } = await app.query(`select * from documents where id = $1`, [other.doc.id]);
  assert.deepEqual([d.latest_version_number, d.current_version_id, d.row_version], [2, v2.id, 2]);
});
async function inTxReturn<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await app.connect();
  try { await c.query('begin'); const r = await fn(c); await c.query('commit'); return r; }
  catch (e) { await c.query('rollback').catch(() => undefined); throw e; }
  finally { c.release(); }
}

test('T-DB-53b catalog: the current-version FK is DEFERRABLE INITIALLY DEFERRED; composite FKs prevent cross-case references', async () => {
  const { rows } = await owner.query(`select conname, condeferrable, condeferred, pg_get_constraintdef(oid) as def from pg_constraint
    where conname in ('documents_current_version_fk', 'case_events_related_document_fk', 'document_versions_document_id_fkey',
                      'documents_case_id_fkey', 'document_access_grants_document_id_fkey') order by 1`);
  const by = Object.fromEntries(rows.map((r) => [r.conname, r]));
  assert.equal(rows.length, 5);
  assert.deepEqual([by.documents_current_version_fk.condeferrable, by.documents_current_version_fk.condeferred], [true, true]);
  assert.match(by.documents_current_version_fk.def, /^FOREIGN KEY \(current_version_id, id\) REFERENCES document_versions\(id, document_id\)/);
  assert.match(by.case_events_related_document_fk.def, /^FOREIGN KEY \(related_document_id, case_id\) REFERENCES documents\(id, case_id\)/);
  for (const n of ['case_events_related_document_fk', 'document_versions_document_id_fkey', 'documents_case_id_fkey', 'document_access_grants_document_id_fkey']) {
    assert.equal(by[n].condeferrable, false, `${n} is immediate`);
  }
});

test('T-DB-54 GD-2: who may create a document, in which case and department state; the database sets number and timestamps', async () => {
  const k = await fullCase();
  const results: Record<string, string> = {};
  for (const [name, who] of Object.entries({ lead: k.lead, inv: k.inv, con: k.con, rev: k.rev, rv: k.rv, da: k.da, io2: k.io2 })) {
    results[name] = code(await tryDocument(k.caseId, who));
  }
  assert.deepEqual(results, { lead: 'OK', inv: 'OK', con: 'OK', rev: '23514', rv: '23514', da: '23514', io2: '23514' });
  // Trigger-set values (supplied created_at and uploaded_at are overwritten).
  const { doc, ver } = await createDocument(k.caseId, k.lead);
  assert.ok(near(doc.created_at) && near(doc.updated_at) && near(ver.uploaded_at));
  assert.deepEqual([doc.status, doc.row_version, doc.latest_version_number], ['ACTIVE', 1, 1]);
  // Case states: every open state allows uploads; CLOSED and archived refuse.
  for (const path of [['UNDER_INVESTIGATION'], ['UNDER_INVESTIGATION', 'UNDER_REVIEW'], ['UNDER_INVESTIGATION', 'PENDING']]) {
    const x = await fullCase();
    for (const s of path) await setCaseStatus(x.caseId, s);
    assert.equal(await tryDocument(x.caseId, x.lead), 'OK', path.join('>'));
  }
  const closed = await fullCase();
  await setCaseStatus(closed.caseId, 'CLOSED');
  assert.equal(code(await tryDocument(closed.caseId, closed.lead)), '23514', 'CLOSED');
  await archiveCase(closed.caseId, closed.lead);
  assert.equal(code(await tryDocument(closed.caseId, closed.lead)), '23514', 'archived');
  // C-9: owning department INACTIVE.
  const c9 = await fullCase();
  await setDept(c9.d, 'INACTIVE');
  assert.equal(code(await tryDocument(c9.caseId, c9.lead)), '23514');
  await setDept(c9.d, 'ACTIVE');
  assert.equal(code(await tryDocument(c9.caseId, c9.lead)), 'OK');
  // Ineffective members: inactive via-department, revoked role, ended membership, deactivated user, removed row.
  const x = await fullCase();
  await setDept(x.e, 'INACTIVE');
  assert.equal(code(await tryDocument(x.caseId, x.con)), '23514', 'contributor via an INACTIVE department');
  const y = await fullCase();
  await revokeRoles(y.inv);
  assert.equal(code(await tryDocument(y.caseId, y.inv)), '23514', 'revoked role');
  await endMemberships(y.con);
  assert.equal(code(await tryDocument(y.caseId, y.con)), '23514', 'ended membership');
  const z = await fullCase();
  assert.equal(await deactivateUser(z.inv), 'OK');
  assert.equal(code(await tryDocument(z.caseId, z.inv)), '23514', 'deactivated user');
  await closeMember(app, z.caseId, z.con, z.lead);
  assert.equal(code(await tryDocument(z.caseId, z.con)), '23514', 'removed member');
  // Category: an inactive one can't be assigned to a new document.
  assert.equal(code(await tryDocument(k.caseId, k.lead, { category: await docCategory(false) })), '23514');
  assert.equal(code(await tryDocument(k.caseId, k.lead, { category: await docCategory(true) })), 'OK');
  // A new document starts ACTIVE at version 1.
  assert.equal(code(await inTx(app, async (c) => {
    const id = randomUUID(); const vid = randomUUID();
    await c.query(`insert into documents (id, case_id, title, category_id, current_version_id, created_by, status, archived_by, archive_reason, archived_at)
      values ($1, $2, 't', $3, $4, $5, 'ARCHIVED', $5, 'r', now())`, [id, k.caseId, await DOC_OTHER(), vid, k.lead]);
  })), '23514');
});

test('T-DB-55 GD-3: immutables, metadata edits, archive and restore, read-only states, C-9, version bump, categories (M1-D5)', async () => {
  const k = await fullCase();
  const { doc } = await createDocument(k.caseId, k.lead);
  const upd = (sql: string, p: unknown[] = []) => inTx(app, (c) => c.query(sql, [doc.id, ...p]));
  // Immutable columns: no app privilege, and the guard refuses the owner.
  for (const col of ['case_id', 'document_number', 'created_by', 'created_at', 'id']) {
    assert.equal(code(await upd(`update documents set ${col} = ${col} where id = $1`)), '42501', `app ${col}`);
  }
  const k2 = await fullCase();
  assert.equal(code(await inTx(owner, (c) => c.query(`update documents set case_id = $2 where id = $1`, [doc.id, k2.caseId]), true)), 'P0001');
  assert.equal(code(await inTx(owner, (c) => c.query(`update documents set document_number = 99 where id = $1`, [doc.id]), true)), 'P0001');
  // Metadata edit: row_version and updated_at from the database.
  const { rows: [e1] } = await app.query(`update documents set title = 'Renamed', description = 'd', row_version = 77, updated_at = now() - interval '1 year' where id = $1 returning *`, [doc.id]);
  assert.deepEqual([e1.title, e1.row_version], ['Renamed', 2]); assert.ok(near(e1.updated_at));
  // Archive changes nothing else; then read-only except restore.
  assert.equal(code(await upd(`update documents set status = 'ARCHIVED', archived_by = $2, archive_reason = 'dup', title = 'x' where id = $1`, [k.lead])), '23514');
  const { rows: [ar] } = await app.query(`update documents set status = 'ARCHIVED', archived_by = $2, archive_reason = 'duplicate', archived_at = now() - interval '1 year' where id = $1 returning *`, [doc.id, k.lead]);
  assert.ok(near(ar.archived_at)); assert.equal(ar.row_version, 3);
  assert.equal(code(await upd(`update documents set title = 'y' where id = $1`)), '23514', 'edit while ARCHIVED');
  assert.equal(code(await tryVersion(k.caseId, doc.id, k.lead, 2)), '23514', 'new version while ARCHIVED');
  assert.equal(code(await upd(`update documents set status = 'ACTIVE', archived_by = null, archive_reason = null, title = 'z' where id = $1`)), '23514', 'restore + edit');
  const { rows: [rs] } = await app.query(`update documents set status = 'ACTIVE', archived_by = null, archive_reason = null where id = $1 returning *`, [doc.id]);
  assert.deepEqual([rs.status, rs.archived_at, rs.title], ['ACTIVE', null, 'Renamed']);
  // Version bump: exactly +1 with a new current version.
  assert.equal(code(await upd(`update documents set latest_version_number = 3 where id = $1`)), '23514', '+2');
  assert.equal(code(await upd(`update documents set latest_version_number = 2 where id = $1`)), '23514', 'bump without new current');
  // Category: an inactive one can't be newly assigned; an assigned one that becomes inactive stays (M1-D5).
  const cat = await docCategory(true);
  assert.equal(code(await upd(`update documents set category_id = $2 where id = $1`, [await docCategory(false)])), '23514');
  assert.equal(code(await upd(`update documents set category_id = $2 where id = $1`, [cat])), 'OK');
  await app.query(`update document_categories set is_active = false where id = $1`, [cat]);
  assert.equal(code(await upd(`update documents set title = 'Still in the inactive category' where id = $1`)), 'OK');
  assert.equal(code(await upd(`update documents set status = 'ARCHIVED', archived_by = $2, archive_reason = 'r' where id = $1`, [k.lead])), 'OK');
  assert.equal(code(await upd(`update documents set status = 'ACTIVE', archived_by = null, archive_reason = null where id = $1`)), 'OK');
  assert.equal((await app.query(`select category_id from documents where id = $1`, [doc.id])).rows[0].category_id, cat);
  // C-9: nothing changes while the owning department is INACTIVE.
  await setDept(k.d, 'INACTIVE');
  assert.equal(code(await upd(`update documents set title = 'c9' where id = $1`)), '23514');
  assert.equal(code(await upd(`update documents set status = 'ARCHIVED', archived_by = $2, archive_reason = 'r' where id = $1`, [k.lead])), '23514');
  await setDept(k.d, 'ACTIVE');
  // CLOSED (and archived) case: every document change is refused, restore included.
  const { doc: d2 } = await createDocument(k.caseId, k.lead);
  await app.query(`update documents set status = 'ARCHIVED', archived_by = $2, archive_reason = 'r' where id = $1`, [d2.id, k.lead]);
  await setCaseStatus(k.caseId, 'CLOSED');
  assert.equal(code(await upd(`update documents set title = 'closed' where id = $1`)), '23514');
  assert.equal(code(await inTx(app, (c) => c.query(`update documents set status = 'ACTIVE', archived_by = null, archive_reason = null where id = $1`, [d2.id]))), '23514');
  await archiveCase(k.caseId, k.lead);
  assert.equal(code(await upd(`update documents set title = 'archived case' where id = $1`)), '23514');
});

test('T-DB-56 GD-4: canonical storage key, contributor own-document rule, roles', async () => {
  const k = await fullCase();
  const { doc } = await createDocument(k.caseId, k.lead);
  const k2 = await fullCase();
  const vid = randomUUID();
  const keys: Array<[string, string]> = [
    ['another case', evidenceKey(k2.caseId, doc.id, vid)],
    ['another document', evidenceKey(k.caseId, randomUUID(), vid)],
    ['another version', evidenceKey(k.caseId, doc.id, randomUUID())],
    ['extra path', `${evidenceKey(k.caseId, doc.id, vid)}/x`],
    ['upper case', evidenceKey(k.caseId, doc.id, vid).toUpperCase()],
    ['staging prefix', `uploads/${vid}`],
  ];
  for (const [name, key] of keys) assert.equal(code(await tryVersion(k.caseId, doc.id, k.lead, 2, { id: vid, key })), '23514', name);
  // Contributor: may version their OWN document only; investigator and lead may version any.
  const { doc: own } = await createDocument(k.caseId, k.con);
  assert.equal(code(await tryVersion(k.caseId, own.id, k.con, 2)), 'OK', 'contributor, own document');
  assert.equal(code(await tryVersion(k.caseId, doc.id, k.con, 2)), '23514', "contributor, lead's document");
  assert.equal(code(await tryVersion(k.caseId, doc.id, k.inv, 2)), 'OK', "investigator, lead's document");
  assert.equal(code(await tryVersion(k.caseId, own.id, k.lead, 3)), 'OK', "lead, contributor's document");
  assert.equal(code(await tryVersion(k.caseId, doc.id, k.rev, 3)), '23514', 'reviewer');
  assert.equal(code(await tryVersion(k.caseId, doc.id, k.rv, 3)), '23514', 'restricted viewer');
  const { rows: [v] } = await app.query(`select uploaded_at from document_versions where document_id = $1 and version_number = 2`, [doc.id]);
  assert.ok(near(v.uploaded_at), 'uploaded_at from the database');
});

test('T-DB-57 GD-5: versions immutable, nothing deletable; app refused by privilege, owner by trigger (accidental-change protection, §4a)', async () => {
  const k = await fullCase();
  const { doc, ver } = await createDocument(k.caseId, k.lead);
  const { rows: [g] } = await insertGrant(app, doc.id, k.rv, k.lead);
  const appDenied = [
    `update document_versions set sha256 = '${hex64()}' where id = '${ver.id}'`, `delete from document_versions where id = '${ver.id}'`,
    `delete from documents where id = '${doc.id}'`, `delete from document_access_grants where id = '${g.id}'`,
    'truncate document_versions', 'truncate documents', 'truncate document_access_grants',
    'alter table document_versions disable trigger all', 'set session_replication_role = replica',
  ];
  for (const sql of appDenied) assert.equal((await sqlError(app, sql)).code, '42501', `app: ${sql}`);
  // Owner: the guards fire for it too. Always rolled back, so a missing guard could not destroy data.
  const ownerRefused = [
    `update document_versions set sha256 = '${hex64()}' where id = '${ver.id}'`, `delete from document_versions where id = '${ver.id}'`,
    `delete from document_access_grants where id = '${g.id}'`, 'truncate document_versions cascade', 'truncate document_access_grants',
    'truncate documents cascade',
  ];
  for (const sql of ownerRefused) {
    assert.equal(code(await inTx(owner, (c) => c.query(sql), true)), 'P0001', `owner: ${sql}`);
  }
  // Deleting a document: refused by the version FK or the guard; never succeeds.
  assert.ok(['P0001', '23503'].includes(code(await inTx(owner, (c) => c.query(`delete from documents where id = $1`, [doc.id]), true))));
  assert.equal((await app.query(`select count(*)::int n from document_versions where id = $1`, [ver.id])).rows[0].n, 1);
});

test('T-DB-58 GD-6 insert: only an effective LEAD grants, only to an effective RESTRICTED_VIEWER, on an ACTIVE document of an open case', async () => {
  const k = await fullCase();
  const { doc } = await createDocument(k.caseId, k.lead);
  const res: Record<string, string> = {};
  for (const [name, [grantee, by]] of Object.entries({
    ok: [k.rv, k.lead], 'grantee investigator': [k.inv, k.lead], 'grantee reviewer': [k.rev, k.lead], 'grantee non-member': [k.da, k.lead],
    'granter investigator': [k.rv, k.inv], 'granter DA': [k.rv, k.da], 'granter viewer (self)': [k.rv, k.rv],
  } as Record<string, [string, string]>)) res[name] = code(await tryGrant(doc.id, grantee, by));
  assert.deepEqual(res, { ok: 'OK', 'grantee investigator': '23514', 'grantee reviewer': '23514', 'grantee non-member': '23514',
    'granter investigator': '23514', 'granter DA': '23514', 'granter viewer (self)': '23514' });
  const { rows: [g] } = await app.query(`select * from document_access_grants where document_id = $1`, [doc.id]);
  assert.ok(near(g.granted_at), 'granted_at from the database');
  // A new grant must be open.
  assert.equal(code(await inTx(app, (c) => c.query(`insert into document_access_grants (document_id, grantee_user_id, granted_by, expires_at, reason, revoked_by, revoke_reason, revoked_at)
    values ($1, $2, $3, $4, 'r', $3, 'x', now())`, [doc.id, k.rv, k.lead, inDays(1)]))), '23514');
  // Ineffective grantee: via-department INACTIVE.
  const x = await fullCase(); const { doc: xd } = await createDocument(x.caseId, x.lead);
  await setDept(x.e, 'INACTIVE');
  assert.equal(code(await tryGrant(xd.id, x.rv, x.lead)), '23514');
  // Archived document, CLOSED case, owning department INACTIVE.
  const y = await fullCase(); const { doc: yd } = await createDocument(y.caseId, y.lead); const { doc: yd2 } = await createDocument(y.caseId, y.lead);
  await app.query(`update documents set status = 'ARCHIVED', archived_by = $2, archive_reason = 'r' where id = $1`, [yd.id, y.lead]);
  assert.equal(code(await tryGrant(yd.id, y.rv, y.lead)), '23514', 'archived document');
  await setDept(y.d, 'INACTIVE');
  assert.equal(code(await tryGrant(yd2.id, y.rv, y.lead)), '23514', 'owning department INACTIVE');
  await setDept(y.d, 'ACTIVE');
  await setCaseStatus(y.caseId, 'CLOSED');
  assert.equal(code(await tryGrant(yd2.id, y.rv, y.lead)), '23514', 'CLOSED case (Q-32)');
  // T-GRANT-10: expiry, document, grantee, granter and reason can never change.
  for (const col of ['expires_at', 'document_id', 'grantee_user_id', 'granted_by', 'reason', 'granted_at']) {
    assert.equal(code(await inTx(app, (c) => c.query(`update document_access_grants set ${col} = ${col} where id = $1`, [g.id]))), '42501', `app ${col}`);
  }
  assert.equal(code(await inTx(owner, (c) => c.query(`update document_access_grants set expires_at = expires_at + interval '1 year' where id = $1`, [g.id]), true)), 'P0001');
});

test('T-DB-58b grant transitions (§2.4a): revoke or record expiry, exactly once; M1-D3 inactive-department revocation is narrow', async () => {
  const k = await fullCase();
  const { doc } = await createDocument(k.caseId, k.lead);
  // Who may revoke manually: an ACTIVE LEAD or INVESTIGATOR of the case only.
  const who: Record<string, string> = {};
  for (const [name, by] of Object.entries({ con: k.con, rev: k.rev, rv: k.rv, da: k.da, io2: k.io2 })) {
    const { rows: [g] } = await insertGrant(app, doc.id, k.rv, k.lead);
    who[name] = code(await inTx(app, (c) => revoke(c, g.id, by)));
    await revoke(app, g.id, k.lead);
  }
  assert.deepEqual(who, { con: '23514', rev: '23514', rv: '23514', da: '23514', io2: '23514' });
  const { rows: [g1] } = await insertGrant(app, doc.id, k.rv, k.lead);
  const { rows: [r1] } = await revoke(app, g1.id, k.inv).then(() => app.query(`select * from document_access_grants where id = $1`, [g1.id]));
  assert.ok(near(r1.revoked_at)); assert.equal(r1.revoked_by, k.inv);
  // Ends exactly once.
  assert.equal(code(await inTx(app, (c) => revoke(c, g1.id, k.lead))), 'P0001', 'second revoke');
  assert.equal(code(await inTx(app, (c) => recordExpiry(c, g1.id))), 'P0001', 'expiry after revoke');
  assert.equal(code(await inTx(app, (c) => c.query(`update document_access_grants set revoked_at = null, revoked_by = null, revoke_reason = null where id = $1`, [g1.id]))), 'P0001', 're-open');
  // Revoke and expiry in one statement: refused.
  const { rows: [g2] } = await insertGrant(app, doc.id, k.rv, k.lead);
  assert.equal(code(await inTx(app, (c) => c.query(`update document_access_grants set revoked_by = $2, revoke_reason = 'x', expiry_recorded_at = now() where id = $1`, [g2.id, k.lead]))), '23514');
  assert.equal(code(await inTx(app, (c) => recordExpiry(c, g2.id))), '23514', 'not expired yet');
  assert.equal(code(await inTx(app, (c) => c.query(`update document_access_grants set revoked_at = now() where id = $1`, [g2.id]))), 'P0001', 'no end requested');
  await revoke(app, g2.id, k.lead);
  // Expired grant: revoke refused, expiry recorded once.
  const { rows: [g3] } = await insertGrant(app, doc.id, k.rv, k.lead, '1.5 seconds');
  await sleep(1700);
  assert.equal(code(await inTx(app, (c) => revoke(c, g3.id, k.lead))), '23514', 'revoke after expiry');
  await recordExpiry(app, g3.id);
  const { rows: [e3] } = await app.query(`select * from document_access_grants where id = $1`, [g3.id]);
  assert.ok(e3.expiry_recorded_at >= e3.expires_at && e3.revoked_at === null);
  assert.equal(code(await inTx(app, (c) => recordExpiry(c, g3.id))), 'P0001', 'recorded twice');
  // Revocation stays possible on a CLOSED and an archived case (Q-32).
  const c1 = await fullCase(); const { doc: cd } = await createDocument(c1.caseId, c1.lead);
  const { rows: [ga] } = await insertGrant(app, cd.id, c1.rv, c1.lead);
  const { rows: [gb] } = await insertGrant(app, (await createDocument(c1.caseId, c1.lead)).doc.id, c1.rv, c1.lead);
  await setCaseStatus(c1.caseId, 'CLOSED');
  assert.equal(code(await inTx(app, (c) => revoke(c, ga.id, c1.lead))), 'OK', 'CLOSED case');
  await archiveCase(c1.caseId, c1.lead);
  assert.equal(code(await inTx(app, (c) => revoke(c, gb.id, c1.inv))), 'OK', 'archived case');
  // M1-D3: with the owning department INACTIVE, a LEAD or INVESTIGATOR (read-only members) may still revoke ...
  const i = await fullCase(); const { doc: idoc } = await createDocument(i.caseId, i.lead); const { doc: idoc2 } = await createDocument(i.caseId, i.lead);
  const { rows: [gi1] } = await insertGrant(app, idoc.id, i.rv, i.lead);
  const { rows: [gi2] } = await insertGrant(app, idoc2.id, i.rv, i.lead);
  const { rows: [gi3] } = await insertGrant(app, (await createDocument(i.caseId, i.lead)).doc.id, i.rv, i.lead, '1.5 seconds');
  const { rows: [gi4] } = await insertGrant(app, (await createDocument(i.caseId, i.lead)).doc.id, i.rv, i.lead);
  await setDept(i.d, 'INACTIVE');
  assert.equal(code(await inTx(app, (c) => revoke(c, gi1.id, i.lead))), 'OK', 'lead revokes under C-9');
  assert.equal(code(await inTx(app, (c) => revoke(c, gi2.id, i.inv))), 'OK', 'investigator revokes under C-9');
  // ... expiry is recorded independently ...
  await sleep(1700);
  assert.equal(code(await inTx(app, (c) => recordExpiry(c, gi3.id))), 'OK', 'expiry under C-9');
  // ... but it is NOT a general bypass: other members still can't revoke, and nothing else changes.
  assert.equal(code(await inTx(app, (c) => revoke(c, gi4.id, i.con))), '23514', 'contributor under C-9');
  assert.equal(code(await inTx(app, (c) => revoke(c, gi4.id, i.da))), '23514', 'DA under C-9');
  assert.equal(code(await tryGrant(idoc.id, i.rv, i.lead)), '23514', 'no new grant under C-9');
  assert.equal(code(await inTx(app, (c) => c.query(`update documents set title = 'x' where id = $1`, [idoc.id]))), '23514', 'no edit under C-9');
  assert.equal(code(await tryVersion(i.caseId, idoc.id, i.lead, 2)), '23514', 'no version under C-9');
  assert.equal(code(await tryDocument(i.caseId, i.lead)), '23514', 'no upload under C-9');
  assert.equal(code(await inTx(app, (c) => closeMember(c, i.caseId, i.rv, i.lead))), '23514', 'no member change under C-9 (Phase 7 G-6)');
  // An ineffective revoker (revoked role, deactivated user) is refused even under C-9 (not merely read-only).
  await setDept(i.d, 'ACTIVE');
  await revokeRoles(i.inv);
  await setDept(i.d, 'INACTIVE');
  assert.equal(code(await inTx(app, (c) => revoke(c, gi4.id, i.inv))), '23514', 'investigator with a revoked role');
  await setDept(i.d, 'ACTIVE');
  assert.equal(await deactivateUser(i.lead), 'OK');
  assert.equal(code(await inTx(app, (c) => revoke(c, gi4.id, i.lead))), '23514', 'deactivated lead');
});

test('T-DB-58c concurrency: two enders on one grant (revoke/revoke, revoke/expiry, sweep/sweep) -> exactly one end', async () => {
  const k = await fullCase();
  const extra = new pg.Pool({ connectionString: databaseUrl('app', TEST_DB), max: 2 }); assertTestUrl(databaseUrl('app', TEST_DB));
  const race = async (first: (c: pg.PoolClient) => Promise<unknown>, second: (c: pg.PoolClient) => Promise<pg.QueryResult>) => {
    const a = await extra.connect(); const b = await extra.connect();
    try {
      await a.query('begin'); await b.query('begin');
      await a.query("set local lock_timeout = '10s'"); await b.query("set local lock_timeout = '10s'");
      await first(a);
      const pending = second(b).then((r) => `rows=${r.rowCount}`, (e) => e.code as string);
      await sleep(300); // b is now waiting on a's row lock
      await a.query('commit');
      const res = await pending;
      await b.query(res.startsWith('rows') ? 'commit' : 'rollback');
      return res;
    } finally { a.release(); b.release(); }
  };
  const OPEN = 'revoked_at is null and expiry_recorded_at is null';
  try {
    const { doc } = await createDocument(k.caseId, k.lead);
    // Revoke vs revoke: the service form (WHERE open) updates nothing; the bare form is refused.
    let { rows: [g] } = await insertGrant(app, doc.id, k.rv, k.lead);
    assert.equal(await race((c) => revoke(c, g.id, k.lead), (c) => c.query(`update document_access_grants set revoked_by = $2, revoke_reason = 'r' where id = $1 and ${OPEN}`, [g.id, k.inv])), 'rows=0');
    ({ rows: [g] } = await insertGrant(app, doc.id, k.rv, k.lead));
    assert.equal(await race((c) => revoke(c, g.id, k.lead), (c) => revoke(c, g.id, k.inv)), 'P0001');
    // Sweep vs revoke on an expired grant, and sweep vs sweep (FOR UPDATE SKIP LOCKED is the service's job; here the row lock alone).
    ({ rows: [g] } = await insertGrant(app, doc.id, k.rv, k.lead, '1.5 seconds'));
    await sleep(1700);
    assert.equal(await race((c) => recordExpiry(c, g.id), (c) => revoke(c, g.id, k.lead)), 'P0001');
    ({ rows: [g] } = await insertGrant(app, doc.id, k.rv, k.lead, '1.5 seconds'));
    await sleep(1700);
    assert.equal(await race((c) => recordExpiry(c, g.id), (c) => c.query(`update document_access_grants set expiry_recorded_at = now() where id = $1 and ${OPEN}`, [g.id])), 'rows=0');
    const { rows: [n] } = await app.query(`select count(*) filter (where revoked_at is not null and expiry_recorded_at is not null)::int as both,
      count(*) filter (where revoked_at is null and expiry_recorded_at is null)::int as open from document_access_grants where document_id = $1`, [doc.id]);
    assert.deepEqual(n, { both: 0, open: 0 });
  } finally { await extra.end(); }
});

test('T-DB-59 GD-9: a removed RESTRICTED_VIEWER keeps no open grant at commit; MEMBER_REMOVED revocation is tied to that removal', async () => {
  const k = await fullCase();
  const { doc } = await createDocument(k.caseId, k.lead);
  const { rows: [g] } = await insertGrant(app, doc.id, k.rv, k.lead);
  assert.equal(await inTx(app, (c) => closeMember(c, k.caseId, k.rv, k.lead)), '23514', 'removal with an open grant fails at commit');
  assert.equal(code(await inTx(app, (c) => revoke(c, g.id, k.lead, 'MEMBER_REMOVED'))), '23514', 'MEMBER_REMOVED without a removal');
  assert.equal(code(await inTx(app, async (c) => { await closeMember(c, k.caseId, k.rv, k.lead); await revoke(c, g.id, k.inv, 'MEMBER_REMOVED'); })), '23514',
    'MEMBER_REMOVED by someone other than the remover');
  assert.equal(await inTx(app, async (c) => { await closeMember(c, k.caseId, k.rv, k.lead); await revoke(c, g.id, k.lead, 'MEMBER_REMOVED'); }), 'OK');
  const { rows: [r] } = await app.query(`select revoke_reason, revoked_by from document_access_grants where id = $1`, [g.id]);
  assert.deepEqual([r.revoke_reason, r.revoked_by], ['MEMBER_REMOVED', k.lead]);
  // Revoke first, then remove: also fine (the order is the service's choice).
  const x = await fullCase(); const { doc: xd } = await createDocument(x.caseId, x.lead);
  const { rows: [xg] } = await insertGrant(app, xd.id, x.rv, x.lead);
  assert.equal(await inTx(app, async (c) => { await revoke(c, xg.id, x.lead); await closeMember(c, x.caseId, x.rv, x.lead); }), 'OK');
  // An expired (unrecorded) grant gives no access: removal is not blocked by it.
  const y = await fullCase(); const { doc: yd } = await createDocument(y.caseId, y.lead);
  await insertGrant(app, yd.id, y.rv, y.lead, '1.5 seconds');
  await sleep(1700);
  assert.equal(await inTx(app, (c) => closeMember(c, y.caseId, y.rv, y.lead)), 'OK');
});

test('T-DB-60 gap-free numbering (§3.1): 21 concurrent creations across 3 cases, 5 rounds, random rollbacks; RR variant never duplicates', async (t) => {
  const cases = [await fullCase(), await fullCase(), await fullCase()];
  const PER_CASE = 7; const ROUNDS = 5;
  const wide = new pg.Pool({ connectionString: databaseUrl('app', TEST_DB), max: PER_CASE * cases.length }); assertTestUrl(databaseUrl('app', TEST_DB));
  try {
    let committed = 0; let rolledBack = 0;
    for (let round = 0; round < ROUNDS; round++) {
      await Promise.all(cases.flatMap((k) => Array.from({ length: PER_CASE }, async (_, i) => {
        const c = await wide.connect();
        try {
          await c.query('begin');
          await c.query("set local lock_timeout = '30s'");
          await docWithV1(c, k.caseId, i % 2 ? k.lead : k.inv);
          await c.query(`select pg_sleep(${(Math.random() * 0.04).toFixed(3)})`);
          if (Math.random() < 1 / 3) { await c.query('rollback'); rolledBack++; } else { await c.query('commit'); committed++; }
        } finally { c.release(); }
      })));
    }
    t.diagnostic(`committed=${committed} rolled back=${rolledBack}`);
    assert.ok(rolledBack > 0 && committed > 0);
    let total = 0;
    for (const k of cases) {
      const nums = (await app.query(`select document_number from documents where case_id = $1 order by 1`, [k.caseId])).rows.map((r) => r.document_number);
      assert.deepEqual(nums, Array.from({ length: nums.length }, (_, i) => i + 1), 'exactly 1..k, no gap, no duplicate');
      total += nums.length;
    }
    assert.equal(total, committed);
    // REPEATABLE READ (not used by the app): a stale snapshot may compute a taken number; the UQ turns that
    // into an error. Never a duplicate.
    const k = cases[0];
    const outcomes = await Promise.all(Array.from({ length: 8 }, async () => {
      const c = await wide.connect();
      try {
        await c.query('begin isolation level repeatable read');
        await c.query("set local lock_timeout = '30s'");
        await docWithV1(c, k.caseId, k.lead);
        await c.query('select pg_sleep(0.02)');
        await c.query('commit');
        return 'OK';
      } catch (e: any) { await c.query('rollback').catch(() => undefined); return e.code as string; }
      finally { c.release(); }
    }));
    t.diagnostic(`repeatable read outcomes: ${outcomes.join(',')}`);
    assert.ok(outcomes.every((o) => ['OK', '23505', '40001'].includes(o)), outcomes.join(','));
    const nums = (await app.query(`select document_number from documents where case_id = $1 order by 1`, [k.caseId])).rows.map((r) => r.document_number);
    assert.deepEqual(nums, Array.from({ length: nums.length }, (_, i) => i + 1), 'still 1..k after the RR run');
    // Two parallel new versions of one document: one wins.
    const { doc } = await createDocument(k.caseId, k.lead);
    const v = await Promise.all([0, 1].map(async () => {
      const c = await wide.connect();
      try { await c.query('begin'); await versionTx(c, k.caseId, doc.id, k.lead, 2); await c.query('commit'); return 'OK'; }
      catch (e: any) { await c.query('rollback').catch(() => undefined); return e.code as string; }
      finally { c.release(); }
    }));
    assert.deepEqual(v.sort(), ['23505', 'OK']);
  } finally { await wide.end(); }
});

/** The D-15 deactivation cascade in one transaction (Phase 6 G-2 refuses a partial one at commit). */
async function deactivationCascade(x: pg.PoolClient, u: string) {
  await x.query(`update users set status = 'DEACTIVATED', status_reason = 'race', primary_department_id = null where id = $1`, [u]);
  await x.query(`update user_role_assignments set revoked_at = now(), revoke_cause = 'USER_DEACTIVATED' where user_id = $1 and revoked_at is null`, [u]);
  await x.query(`update department_memberships set status = 'ENDED', ended_at = now(), end_reason = 'race', end_cause = 'USER_DEACTIVATED' where user_id = $1`, [u]);
}

test('T-DB-61 concurrency with Phase 6: uploads vs. department and user deactivation (no deadlock; outcome follows commit order)', async (t) => {
  const extra = new pg.Pool({ connectionString: databaseUrl('app', TEST_DB), max: 2 }); assertTestUrl(databaseUrl('app', TEST_DB));
  const pair = async (fn: (a: pg.PoolClient, b: pg.PoolClient) => Promise<void>) => {
    const a = await extra.connect(); const b = await extra.connect();
    try {
      await a.query('begin'); await b.query('begin');
      await a.query("set local lock_timeout = '10s'"); await b.query("set local lock_timeout = '10s'");
      await fn(a, b);
    } finally { await a.query('rollback').catch(() => undefined); await b.query('rollback').catch(() => undefined); a.release(); b.release(); }
  };
  const settle = (p: Promise<unknown>, c: pg.PoolClient) => p.then(() => c.query('commit')).then(() => 'OK', async (e) => { await c.query('rollback').catch(() => undefined); return e.code as string; });
  try {
    // (a) Upload first: the department deactivation waits for it, then succeeds; later uploads are refused.
    const k1 = await fullCase();
    await pair(async (a, b) => {
      await docWithV1(a, k1.caseId, k1.lead);
      const deact = settle(b.query(`update departments set status = 'INACTIVE', status_reason = 'race' where id = $1`, [k1.d]), b);
      await sleep(300);
      const up = await a.query('commit').then(() => 'OK', (e) => e.code);
      const dres = await deact;
      t.diagnostic(`upload first: upload=${up} deactivate=${dres}`);
      assert.deepEqual([up, dres], ['OK', 'OK']);
    });
    assert.equal(code(await tryDocument(k1.caseId, k1.lead)), '23514');
    // (b) Deactivation first: the upload waits, then sees INACTIVE and is refused.
    const k2 = await fullCase();
    await pair(async (a, b) => {
      await b.query(`update departments set status = 'INACTIVE', status_reason = 'race' where id = $1`, [k2.d]);
      const up = settle(docWithV1(a, k2.caseId, k2.lead), a);
      await sleep(300);
      const dres = await b.query('commit').then(() => 'OK', (e) => e.code);
      const ures = await up;
      t.diagnostic(`deactivation first: deactivate=${dres} upload=${ures}`);
      assert.deepEqual([dres, ures], ['OK', '23514']);
    });
    // (c) User deactivation (the full D-15 cascade, as Phase 6 G-2 requires) first: the upload by that user waits, then is refused.
    const k3 = await fullCase();
    await pair(async (a, b) => {
      await deactivationCascade(b, k3.inv);
      const up = settle(docWithV1(a, k3.caseId, k3.inv), a);
      await sleep(300);
      const dres = await b.query('commit').then(() => 'OK', (e) => e.code);
      const ures = await up;
      t.diagnostic(`user deactivation first: deactivate=${dres} upload=${ures}`);
      assert.deepEqual([dres, ures], ['OK', '23514']);
    });
    // (d) Upload first: the user deactivation waits for it, then succeeds (P-11: the committed upload stays).
    const k4 = await fullCase();
    await pair(async (a, b) => {
      await docWithV1(a, k4.caseId, k4.inv);
      const deact = settle(deactivationCascade(b, k4.inv), b);
      await sleep(300);
      const up = await a.query('commit').then(() => 'OK', (e) => e.code);
      const dres = await deact;
      t.diagnostic(`upload first (user): upload=${up} deactivate=${dres}`);
      assert.deepEqual([up, dres], ['OK', 'OK']);
    });
    assert.equal((await app.query(`select count(*)::int n from documents where case_id = $1 and created_by = $2`, [k4.caseId, k4.inv])).rows[0].n, 1);
  } finally { await extra.end(); }
});

test('T-DB-62 grants: exact table and column privileges, function hygiene, owner-only DDL', async () => {
  const { rows } = await owner.query(`select table_name, privilege_type from information_schema.role_table_grants where grantee = 'abhilekh_app'
    and table_name in ('document_categories', 'documents', 'document_versions', 'document_access_grants') order by 1, 2`);
  assert.deepEqual(rows.map((r) => `${r.table_name}:${r.privilege_type}`), [
    'document_access_grants:INSERT', 'document_access_grants:SELECT', 'document_categories:INSERT', 'document_categories:SELECT',
    'document_versions:INSERT', 'document_versions:SELECT', 'documents:INSERT', 'documents:SELECT']);
  const cols = async (t: string, p: string) => (await owner.query(`select column_name from information_schema.column_privileges where grantee = 'abhilekh_app'
    and table_name = $1 and privilege_type = $2 order by 1`, [t, p])).rows.map((r) => r.column_name);
  assert.deepEqual(await cols('document_categories', 'UPDATE'), ['description', 'is_active', 'name', 'sort_order', 'updated_at']);
  assert.deepEqual(await cols('documents', 'UPDATE'), ['archive_reason', 'archived_at', 'archived_by', 'category_id', 'current_version_id', 'description',
    'latest_version_number', 'row_version', 'status', 'title', 'updated_at']);
  assert.deepEqual(await cols('document_versions', 'UPDATE'), []);
  assert.deepEqual(await cols('document_access_grants', 'UPDATE'), ['expiry_recorded_at', 'revoke_reason', 'revoked_at', 'revoked_by']);
  assert.deepEqual(await cols('case_events', 'INSERT'), ['actor_user_id', 'case_id', 'details', 'event_type', 'occurred_at', 'related_document_id',
    'related_user_id', 'request_id', 'summary']);
  const denied = [
    'create or replace function case_member_effective_role(cid uuid, uid uuid, include_inactive_department boolean) returns case_role language sql as $$ select null::case_role $$',
    'drop trigger document_access_grants_guard on document_access_grants', 'drop function documents_reject_change() cascade',
    'alter table documents drop constraint documents_current_version_fk', 'alter table documents alter constraint documents_current_version_fk not deferrable',
    ...['document_categories', 'documents', 'document_versions', 'document_access_grants'].flatMap((t) => [`delete from ${t}`, `truncate ${t}`,
      `alter table ${t} disable trigger all`, `drop table ${t}`]),
  ];
  const got: string[] = [];
  for (const sql of denied) { const e = await sqlError(app, sql); if (e.code !== '42501') got.push(`${sql}: ${e.code}`); }
  assert.deepEqual(got, []);
  const { rows: fns } = await owner.query(`select p.proname, p.prosecdef, p.proconfig, pg_get_userbyid(p.proowner) as owner,
      has_function_privilege('public', p.oid, 'EXECUTE') as public_exec, has_function_privilege('abhilekh_app', p.oid, 'EXECUTE') as app_exec
    from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('document_categories_before_write', 'case_member_effective_role',
      'documents_guard_insert', 'documents_guard_update', 'document_versions_guard_insert', 'documents_reject_change', 'document_access_grants_guard',
      'documents_versions_consistent', 'removed_viewer_has_no_open_grant') order by 1`);
  assert.equal(fns.length, 9);
  for (const f of fns) {
    assert.equal(f.public_exec, false, `${f.proname}: no PUBLIC EXECUTE`);
    assert.equal(f.app_exec, f.proname === 'case_member_effective_role', `${f.proname}: app EXECUTE`);
    assert.equal(f.prosecdef, false, `${f.proname}: invoker`);
    assert.equal(f.owner, 'abhilekh_owner');
  }
  assert.deepEqual(fns.find((f) => f.proname === 'case_member_effective_role').proconfig, ['search_path=pg_catalog, public']);
});

test('T-DB-63 parity: case_member_effective_role equals the backend rule (caseMembershipEligibility) over a persona grid', async () => {
  // The backend subject as actor-builder builds it: ACTIVE user only; roles of ACTIVE memberships, split
  // by department status into departmentRoles (FULL) and readOnlyDepartmentRoles (READ_ONLY).
  async function backend(caseId: string, u: string): Promise<{ full: CaseRole | null; readable: CaseRole | null }> {
    const { rows: [m] } = await owner.query(`select m.case_role, m.via_department_id, c.owning_department_id from case_members m join cases c on c.id = m.case_id
      where m.case_id = $1 and m.user_id = $2 and m.removed_at is null`, [caseId, u]);
    const { rows: [usr] } = await owner.query(`select status from users where id = $1`, [u]);
    if (!m || usr.status !== 'ACTIVE') return { full: null, readable: null };
    const { rows: grants } = await owner.query(`select a.department_id, a.role_code, d.status from user_role_assignments a
      join department_memberships dm on dm.user_id = a.user_id and dm.department_id = a.department_id and dm.status = 'ACTIVE'
      join departments d on d.id = a.department_id where a.user_id = $1 and a.revoked_at is null and a.department_id is not null`, [u]);
    const departmentRoles = new Map<string, Set<RoleCode>>(); const readOnlyDepartmentRoles = new Map<string, Set<RoleCode>>();
    for (const g of grants) {
      const map = g.status === 'ACTIVE' ? departmentRoles : readOnlyDepartmentRoles;
      (map.get(g.department_id) ?? map.set(g.department_id, new Set()).get(g.department_id)!).add(g.role_code);
    }
    const subject = { departmentRoles, readOnlyDepartmentRoles } as unknown as AuthorizationSubject;
    const el = caseMembershipEligibility(subject, { caseRole: m.case_role, viaDepartmentId: m.via_department_id }, m.owning_department_id);
    return { full: el === 'FULL' ? m.case_role : null, readable: el === 'NONE' ? null : m.case_role };
  }
  const sql = async (caseId: string, u: string, ro: boolean) =>
    (await owner.query(`select case_member_effective_role($1, $2, $3) as r`, [caseId, u, ro])).rows[0].r as CaseRole | null;
  const mismatches: string[] = [];
  let checked = 0;
  const variants: Array<[string, (k: Awaited<ReturnType<typeof fullCase>>, u: string) => Promise<unknown>]> = [
    ['effective', async () => undefined],
    ['owning department INACTIVE', (k) => setDept(k.d, 'INACTIVE')],
    ['second department INACTIVE', (k) => setDept(k.e, 'INACTIVE')],
    ['role revoked', (_k, u) => revokeRoles(u)],
    ['membership ended', (_k, u) => endMemberships(u)],
    ['user deactivated', (_k, u) => deactivateUser(u)],
    ['row closed', async (k, u) => { if (u !== k.lead) await closeMember(app, k.caseId, u, k.lead); }],
  ];
  for (const [vname, apply] of variants) {
    for (const who of ['lead', 'inv', 'con', 'rev', 'rv', 'da'] as const) {
      const k = await fullCase();
      await apply(k, k[who]);
      const b = await backend(k.caseId, k[who]);
      const s = { full: await sql(k.caseId, k[who], false), readable: await sql(k.caseId, k[who], true) };
      checked++;
      if (s.full !== b.full || s.readable !== b.readable) mismatches.push(`${vname}/${who}: sql=${JSON.stringify(s)} backend=${JSON.stringify(b)}`);
    }
  }
  assert.ok(checked >= 42 && CASE_ROLES.length === 5);
  assert.deepEqual(mismatches, []);
});

test('T-DB-64 case_events: DOCUMENT_* types need a document of the same case; other types refuse one; still append-only', async () => {
  const k = await fullCase(); const k2 = await fullCase();
  const { doc } = await createDocument(k.caseId, k.lead);
  const { doc: foreign } = await createDocument(k2.caseId, k2.lead);
  const ins = (type: string, rel: string | null, caseId = k.caseId) => inTx(app, (c) => c.query(
    `insert into case_events (case_id, event_type, actor_user_id, summary, related_document_id) values ($1, $2, $3, 'Document event', $4)`, [caseId, type, k.lead, rel]));
  for (const type of ['DOCUMENT_ADDED', 'DOCUMENT_VERSION_ADDED', 'DOCUMENT_UPDATED', 'DOCUMENT_ARCHIVED', 'DOCUMENT_RESTORED']) {
    assert.equal(await ins(type, doc.id), 'OK', type);
    assert.equal(await ins(type, null), '23514:case_events_related_document_ck', `${type} without document`);
  }
  assert.equal(await ins('DOCUMENT_ADDED', foreign.id), '23503:case_events_related_document_fk', 'document of another case');
  assert.equal(await ins('CASE_UPDATED', doc.id), '23514:case_events_related_document_ck', 'non-document type with a document');
  assert.equal(code(await ins('DOCUMENT_PREVIEWED', doc.id)), '23514', 'preview is audit-only (M1-D7)');
  assert.equal(await ins('DOCUMENT_GRANTED', null), '23514:case_events_event_type_ck', 'grants are audit-only (M1-D7)');
  assert.equal(await ins('CASE_UPDATED', null), 'OK', 'Phase 7 types unchanged');
  assert.equal(code(await inTx(owner, (c) => c.query(`update case_events set related_document_id = null where case_id = $1`, [k.caseId]), true)), 'P0001', 'append-only');
  const { rows: [n] } = await owner.query(`select count(*)::int as n from case_events where related_document_id is not null and event_type not like 'DOCUMENT\\_%'`);
  assert.equal(n.n, 0);
  const { rows: cks } = await owner.query(`select conname from pg_constraint where conrelid = 'case_events'::regclass and contype = 'c' order by 1`);
  assert.deepEqual(cks.map((r) => r.conname), ['case_events_details_object_ck', 'case_events_details_size_ck', 'case_events_event_type_ck',
    'case_events_related_document_ck', 'case_events_summary_ck']);
  const { rows: trg } = await owner.query(`select tgname from pg_trigger where tgrelid = 'case_events'::regclass and not tgisinternal order by 1`);
  assert.deepEqual(trg.map((r) => r.tgname), ['case_events_append_only', 'case_events_before_insert', 'case_events_no_truncate'], 'Phase 7 triggers unchanged');
});

test('T-DB-65 bypass attempts by the runtime role with raw SQL are refused', async () => {
  const k = await fullCase(); const k2 = await fullCase();
  const { doc, ver } = await createDocument(k.caseId, k.lead);
  const { doc: d2, ver: v2 } = await createDocument(k.caseId, k.lead);
  const { doc: foreign } = await createDocument(k2.caseId, k2.lead);
  const { rows: [g] } = await insertGrant(app, doc.id, k.rv, k.lead);
  await revoke(app, g.id, k.lead);
  const attempts: Array<[string, () => Promise<string>, string[]]> = [
    ['retarget current version to another document', () => inTx(app, (c) => c.query(`update documents set current_version_id = $2 where id = $1`, [doc.id, v2.id])), ['23514', '23505']],
    ['point at another document with a version bump', () => inTx(app, (c) => c.query(`update documents set current_version_id = $2, latest_version_number = 2 where id = $1`, [d2.id, ver.id])), ['23503', '23505', '23514']],
    ['rewrite a stored version', () => inTx(app, (c) => c.query(`update document_versions set storage_key = 'x' where id = $1`, [ver.id])), ['42501']],
    ['move a document to another case', () => inTx(app, (c) => c.query(`update documents set case_id = $2 where id = $1`, [doc.id, k2.caseId])), ['42501']],
    ['version into another case\'s path', () => tryVersion(k.caseId, doc.id, k.lead, 2, { key: evidenceKey(k2.caseId, foreign.id, randomUUID()) }), ['23514']],
    ['version of a foreign document by a non-member', () => tryVersion(k2.caseId, foreign.id, k.lead, 2), ['23514']],
    ['extend a grant', () => inTx(app, (c) => c.query(`update document_access_grants set expires_at = expires_at + interval '1 year' where id = $1`, [g.id])), ['42501']],
    ['re-open a revoked grant', () => inTx(app, (c) => c.query(`update document_access_grants set revoked_at = null, revoked_by = null, revoke_reason = null where id = $1`, [g.id])), ['P0001']],
    ['viewer uploads', () => tryDocument(k.caseId, k.rv), ['23514']],
    ['grant on a document of another case', () => tryGrant(foreign.id, k.rv, k.lead), ['23514']],
    ['choose a document number', () => inTx(app, async (c) => insertDocument(c, k.caseId, k.lead, { id: randomUUID(), versionId: randomUUID(), category: await DOC_OTHER(), number: 1000 })), ['P0001']],
    ['delete evidence', () => inTx(app, (c) => c.query(`delete from document_versions where id = $1`, [ver.id])), ['42501']],
  ];
  const wrong: string[] = [];
  for (const [name, run, expected] of attempts) { const got = code(await run()); if (!expected.includes(got)) wrong.push(`${name}: ${got} (expected ${expected.join('|')})`); }
  assert.deepEqual(wrong, []);
});

test('T-DB-66 Prisma 7 client as abhilekh_app: document then version in one transaction; trigger-set values; nested create not needed', async () => {
  const k = await fullCase();
  const prisma = createAppPrismaClient();
  try {
    const id = randomUUID(); const versionId = randomUUID();
    const created = await prisma.$transaction(async (t) => {
      const d = await t.document.create({ data: { id, caseId: k.caseId, title: 'Prisma document', categoryId: await DOC_OTHER(), currentVersionId: versionId, createdById: k.lead } });
      await t.documentVersion.create({ data: { id: versionId, documentId: id, versionNumber: 1, storageBucket: BUCKET, storageKey: evidenceKey(k.caseId, id, versionId),
        storageObjectVersionId: `ov-${randomUUID()}`, originalFilename: 'prisma.pdf', fileExtension: 'pdf', detectedMimeType: 'application/pdf',
        sizeBytes: 5n * 1024n * 1024n * 1024n, sha256: hex64(), scanStatus: 'CLEAN', scanEngine: 'ClamAV 1.4.3', scanSignatureVersion: '27500',
        scannedAt: new Date(), uploadedById: k.lead } });
      await t.caseEvent.create({ data: { caseId: k.caseId, eventType: 'DOCUMENT_ADDED', actorUserId: k.lead, summary: 'Document added', relatedDocumentId: id } });
      return d;
    });
    assert.equal(created.documentNumber, 1); assert.equal(created.rowVersion, 1); assert.equal(created.status, 'ACTIVE');
    const loaded = await prisma.document.findUniqueOrThrow({ where: { id }, include: { currentVersion: true, versions: true, caseEvents: true, category: true } });
    assert.equal(loaded.currentVersion.sizeBytes, 5n * 1024n * 1024n * 1024n, '5 GiB fits (bigint)');
    assert.equal(loaded.versions.length, 1); assert.equal(loaded.caseEvents.length, 1); assert.equal(loaded.category.code, 'OTHER');
    const updated = await prisma.document.update({ where: { id }, data: { title: 'Prisma renamed' } });
    assert.equal(updated.rowVersion, 2);
    await assert.rejects(prisma.document.delete({ where: { id } }), /permission denied|42501/i);
    await assert.rejects(prisma.documentVersion.update({ where: { id: versionId }, data: { changeNote: 'x' } }), /permission denied|42501/i);
  } finally { await prisma.$disconnect(); }
});
