// Phase 8 gate M-6 (PHASE_8_M1_SCHEMA_DESIGN.md §8; approval condition 2,
// 2026-12-10): a deliberately broken copy of the Phase 8 migration fails as a
// whole and leaves NO partial schema object, NO data change and NO inconsistent
// migration state. Isolated test server only. Sorts after 00b (Phase 7) and
// before 01-migrations, which applies the real migration.
//
// Stronger than M-3 because this migration also ALTERS a Phase 7 table
// (case_events): instead of counting new objects, it fingerprints the WHOLE
// public schema (every relation, column, constraint with its deferrability,
// index, trigger with its enabled state, function body/settings/ACL, type, enum
// label and privilege) plus an md5 of every table's contents, before and after.
//
// Once the Phase 8 migration is applied the proof can't be repeated without a
// reset, so the test then reports that and is skipped (as GATE-3 and M-3).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type pg from 'pg';
import { pool, prisma, ROOT, TEST_DB } from './helpers.ts';

const PHASE8 = '20261210000000_documents';
const PREVIOUS = '20261209000100_cases_reference_prefix_index';
const PHASE8_OBJECTS = ['document_categories', 'documents', 'document_versions', 'document_access_grants',
  'document_status', 'scan_status', 'case_member_effective_role', 'documents_guard_insert'];

/** Every catalog fact of schema public that a migration could change, as sorted text lines. */
async function schemaFingerprint(db: pg.Pool): Promise<string[]> {
  const sections: Record<string, string> = {
    relation: `select c.relname || ' ' || c.relkind::text || ' acl=' || coalesce(c.relacl::text, '-') || ' trig=' || c.relhastriggers
               from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public'`,
    column: `select c.relname || '.' || a.attname || ' ' || format_type(a.atttypid, a.atttypmod) || ' nn=' || a.attnotnull
               || ' id=' || a.attidentity::text || ' def=' || coalesce(pg_get_expr(d.adbin, d.adrelid), '-') || ' acl=' || coalesce(a.attacl::text, '-')
             from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
             left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
             where n.nspname = 'public' and a.attnum > 0 and not a.attisdropped`,
    constraint: `select conrelid::regclass::text || ' ' || conname || ' ' || pg_get_constraintdef(oid)
                   || ' deferrable=' || condeferrable || ' deferred=' || condeferred || ' valid=' || convalidated
                 from pg_constraint where connamespace = 'public'::regnamespace`,
    index: `select indexname || ' ' || indexdef from pg_indexes where schemaname = 'public'`,
    trigger: `select tgrelid::regclass::text || ' ' || tgname || ' ' || tgenabled::text || ' ' || pg_get_triggerdef(oid)
              from pg_trigger where not tgisinternal and tgrelid in (select oid from pg_class where relnamespace = 'public'::regnamespace)`,
    function: `select p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ') ' || md5(p.prosrc) || ' ' || p.provolatile::text
                 || ' definer=' || p.prosecdef || ' cfg=' || coalesce(p.proconfig::text, '-') || ' acl=' || coalesce(p.proacl::text, '-')
               from pg_proc p where p.pronamespace = 'public'::regnamespace`,
    type: `select t.typname || ' ' || t.typtype::text || ' ' || coalesce((select string_agg(e.enumlabel, ',' order by e.enumsortorder)
             from pg_enum e where e.enumtypid = t.oid), '-')
           from pg_type t where t.typnamespace = 'public'::regnamespace and t.typtype in ('e', 'd', 'c')
             and not exists (select 1 from pg_class c where c.reltype = t.oid)`,
    sequence: `select sequencename || ' ' || last_value::text from pg_sequences where schemaname = 'public'`,
    extension: `select extname || ' ' || extversion from pg_extension`,
    schema: `select nspname || ' acl=' || coalesce(nspacl::text, '-') from pg_namespace where nspname = 'public'`,
  };
  const lines: string[] = [];
  for (const [name, sql] of Object.entries(sections)) {
    for (const r of (await db.query(`select x from (${sql}) s(x)`)).rows) lines.push(`${name}: ${r.x}`);
  }
  return lines.sort();
}

/** md5 of the full contents of every public table except Prisma's history (compared separately). */
async function dataFingerprint(db: pg.Pool): Promise<Record<string, string>> {
  const tables = (await db.query(`select tablename from pg_tables where schemaname = 'public' and tablename <> '_prisma_migrations' order by 1`))
    .rows.map((r) => r.tablename as string);
  const out: Record<string, string> = {};
  for (const t of tables) {
    const { rows: [r] } = await db.query(`select count(*)::int as n, md5(coalesce(string_agg(abk_row::text, '|' order by abk_row::text), '')) as h from "${t}" abk_row`);
    out[t] = `${r.n}:${r.h}`;
  }
  return out;
}

type MigrationRow = { name: string; checksum: string; finished: boolean; rolledBack: boolean; steps: number };
async function migrationRows(db: pg.Pool): Promise<MigrationRow[]> {
  return (await db.query(`select migration_name as name, checksum, finished_at is not null as finished,
      rolled_back_at is not null as "rolledBack", applied_steps_count as steps
    from _prisma_migrations order by started_at, id`)).rows;
}

test(`M-6 Phase 8 migration atomicity on ${TEST_DB}: a broken copy leaves no schema object, no data change and a consistent history`, async (t) => {
  const db = pool('owner');
  const tmp = fs.mkdtempSync(path.join(ROOT, '.gate-p8-'));
  try {
    const historyBefore = await migrationRows(db);
    if (historyBefore.some((r) => r.name === PHASE8 && r.finished)) {
      t.skip('Phase 8 migration already applied: atomicity was proved before it was applied; not repeatable without a reset');
      return;
    }
    assert.ok(historyBefore.some((r) => r.name === PREVIOUS && r.finished && !r.rolledBack), 'precondition: the database is on the Phase 7 schema');
    const present = (await db.query(`select count(*)::int as n from (
        select relname as x from pg_class where relnamespace = 'public'::regnamespace
        union all select typname from pg_type where typnamespace = 'public'::regnamespace
        union all select proname from pg_proc where pronamespace = 'public'::regnamespace) s where x = any($1)`, [PHASE8_OBJECTS])).rows[0].n;
    assert.equal(present, 0, 'precondition: no Phase 8 object exists');

    const schemaBefore = await schemaFingerprint(db);
    const dataBefore = await dataFingerprint(db);
    // Sensitivity: the fingerprint really covers the Phase 7 objects this migration alters
    // (an empty or partial fingerprint would make "before = after" trivially true).
    const has = (re: RegExp) => assert.ok(schemaBefore.some((l) => re.test(l)), `fingerprint lacks ${re}`);
    assert.ok(schemaBefore.length > 300, `fingerprint too small (${schemaBefore.length} lines)`);
    has(/^constraint: case_events case_events_event_type_ck CHECK .*CASE_REOPENED/);
    has(/^trigger: case_events case_events_append_only O /);
    has(/^column: case_events\.request_id .* acl=\{.*abhilekh_app=a/);
    has(/^function: case_role_eligible\(.*acl=\{.*abhilekh_app=X/);
    has(/^type: case_role e LEAD_INVESTIGATOR,/);
    for (const table of ['audit_events', 'users', 'departments', 'user_role_assignments', 'cases', 'case_members', 'case_events', 'case_categories']) {
      assert.ok(table in dataBefore, `data fingerprint lacks ${table}: ${JSON.stringify(Object.keys(dataBefore))}`);
    }
    assert.ok(Number(dataBefore.case_events.split(':')[0]) > 0, 'case_events has rows, so its contents are really compared');

    fs.mkdirSync(path.join(tmp, 'prisma'));
    fs.cpSync(path.join(ROOT, 'prisma', 'schema.prisma'), path.join(tmp, 'prisma', 'schema.prisma'));
    fs.cpSync(path.join(ROOT, 'prisma', 'migrations'), path.join(tmp, 'prisma', 'migrations'), { recursive: true });
    // Deliberate error as the LAST statement: every table, the case_events change,
    // every trigger, grant and the seed must be undone.
    fs.appendFileSync(path.join(tmp, 'prisma', 'migrations', PHASE8, 'migration.sql'), '\n-- M-6 deliberate failure\nSELECT 1 / 0;\n');
    fs.writeFileSync(path.join(tmp, 'prisma.config.ts'), `import { defineConfig } from 'prisma/config';
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url: process.env.MIGRATE_DATABASE_URL!, shadowDatabaseUrl: process.env.SHADOW_DATABASE_URL! },
});
`);
    const r = prisma(['migrate', 'deploy'], tmp);
    assert.notEqual(r.status, 0, 'the broken migration must fail');
    assert.match(r.out, new RegExp(PHASE8), r.out);
    assert.match(r.out, /division by zero/, 'it failed at the deliberate last statement, so every earlier statement had run');

    // 1. No partial schema object: the whole catalog is identical (case_events included).
    assert.deepEqual(await schemaFingerprint(db), schemaBefore, 'the schema must be exactly as before');
    // 2. No data change in any table (counts and contents).
    assert.deepEqual(await dataFingerprint(db), dataBefore, 'no table content may change');
    // 3. Migration history: earlier rows unchanged; exactly one new row, recorded as failed.
    const afterFail = await migrationRows(db);
    assert.deepEqual(afterFail.slice(0, historyBefore.length), historyBefore, 'earlier history rows unchanged');
    assert.equal(afterFail.length, historyBefore.length + 1);
    assert.deepEqual({ ...afterFail.at(-1)!, checksum: '-' }, { name: PHASE8, checksum: '-', finished: false, rolledBack: false, steps: 0 },
      'Prisma records the migration as failed, with no applied step');

    // Resolve as rolled back (no reset): the history becomes consistent again.
    const resolved = prisma(['migrate', 'resolve', '--rolled-back', PHASE8], tmp);
    assert.equal(resolved.status, 0, resolved.out);
    const afterResolve = await migrationRows(db);
    assert.deepEqual(afterResolve.slice(0, historyBefore.length), historyBefore);
    assert.deepEqual({ ...afterResolve.at(-1)!, checksum: '-' }, { name: PHASE8, checksum: '-', finished: false, rolledBack: true, steps: 0 },
      'marked rolled back, no reset');
    // With the REAL migration folder, Prisma sees one pending migration and no failure.
    const status = prisma(['migrate', 'status']);
    assert.match(status.out, new RegExp(`${PHASE8}`), status.out);
    assert.doesNotMatch(status.out, /failed/i, status.out);
    assert.doesNotMatch(status.out, /Database schema is up to date/, status.out);
    // Resolving changed nothing else either.
    assert.deepEqual(await schemaFingerprint(db), schemaBefore);
    assert.deepEqual(await dataFingerprint(db), dataBefore);
  } finally {
    await db.end();
    try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); }
    catch { t.diagnostic(`scratch folder not removed (locked): ${path.basename(tmp)}; safe to delete by hand`); }
  }
});
