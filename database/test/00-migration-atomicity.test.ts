// M1 GATE 3 (M0b §15 C-6, §12 "Migration atomicity"): a broken copy of the
// Phase 6 migration fails as a whole and leaves NOTHING behind; Prisma records
// it as failed; it is then marked rolled back (no reset). Runs on the isolated
// test server only (abhilekh_phase6_migration_test), before the real migration
// is applied (this file sorts before 01-migrations, which applies it).
//
// If the Phase 6 migration is already applied (a later run), the proof cannot be
// repeated without a reset, so the test reports that and is skipped.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pool, prisma, ROOT, TEST_DB } from './helpers.ts';

const PHASE6 = '20261207000000_departments_and_roles';

async function phase6State(): Promise<{ tables: number; types: number; column: number; functions: number; migrationRow: { finished: boolean; rolledBack: boolean } | null }> {
  const db = pool('owner');
  try {
    const one = async (sql: string) => (await db.query(sql)).rows[0];
    const tables = (await one(`select count(*)::int n from pg_tables where schemaname = 'public' and tablename in
      ('departments','department_memberships','roles','user_role_assignments','department_membership_history')`)).n;
    const types = (await one(`select count(*)::int n from pg_type t join pg_namespace s on s.oid = t.typnamespace where s.nspname = 'public'
      and t.typname in ('department_status','membership_status','role_scope','membership_event_type')`)).n;
    const column = (await one(`select count(*)::int n from information_schema.columns where table_name = 'users' and column_name = 'primary_department_id'`)).n;
    const functions = (await one(`select count(*)::int n from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public'
      and p.proname in ('guard_primary_department_active','guard_deactivated_user_holds_nothing','guard_active_department_membership','user_role_assignments_revoke_once')`)).n;
    const row = (await db.query(`select finished_at is not null as finished, rolled_back_at is not null as "rolledBack"
      from _prisma_migrations where migration_name = $1 order by started_at desc limit 1`, [PHASE6])).rows[0] ?? null;
    return { tables, types, column, functions, migrationRow: row };
  } finally {
    await db.end();
  }
}

test(`GATE-3 migration atomicity on ${TEST_DB}: a broken copy leaves nothing, is recorded failed, then marked rolled back`, async (t) => {
  const before = await phase6State();
  if (before.migrationRow?.finished) {
    t.skip('Phase 6 migration already applied: atomicity was proved before it was applied; not repeatable without a reset');
    return;
  }
  assert.equal(before.tables + before.types + before.column + before.functions, 0, 'no Phase 6 object may exist before the test');

  // A scratch Prisma project INSIDE database/ (so "prisma/config" resolves from database/node_modules).
  const tmp = fs.mkdtempSync(path.join(ROOT, '.gate3-'));
  try {
    fs.mkdirSync(path.join(tmp, 'prisma'));
    fs.cpSync(path.join(ROOT, 'prisma', 'schema.prisma'), path.join(tmp, 'prisma', 'schema.prisma'));
    fs.cpSync(path.join(ROOT, 'prisma', 'migrations'), path.join(tmp, 'prisma', 'migrations'), { recursive: true });
    const broken = path.join(tmp, 'prisma', 'migrations', PHASE6, 'migration.sql');
    // Deliberate error as the LAST statement: everything before it must be undone.
    fs.appendFileSync(broken, '\n-- GATE-3 deliberate failure\nSELECT 1 / 0;\n');
    fs.writeFileSync(path.join(tmp, 'prisma.config.ts'), `import { defineConfig } from 'prisma/config';
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url: process.env.MIGRATE_DATABASE_URL!, shadowDatabaseUrl: process.env.SHADOW_DATABASE_URL! },
});
`);
    const r = prisma(['migrate', 'deploy'], tmp);
    assert.notEqual(r.status, 0, 'the broken migration must fail');
    assert.match(r.out, new RegExp(PHASE6), r.out);

    const after = await phase6State();
    assert.deepEqual({ tables: after.tables, types: after.types, column: after.column, functions: after.functions },
      { tables: 0, types: 0, column: 0, functions: 0 }, 'nothing from the failed migration may remain');
    assert.deepEqual(after.migrationRow, { finished: false, rolledBack: false }, 'Prisma records the migration as failed');

    const resolved = prisma(['migrate', 'resolve', '--rolled-back', PHASE6], tmp);
    assert.equal(resolved.status, 0, resolved.out);
    const final = await phase6State();
    assert.deepEqual(final.migrationRow, { finished: false, rolledBack: true }, 'marked rolled back, no reset');
  } finally {
    // OneDrive or a just-exited Prisma process can briefly hold the folder: retry, and never mask the result.
    try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); }
    catch { t.diagnostic(`scratch folder not removed (locked): ${path.basename(tmp)}; safe to delete by hand`); }
  }
});
