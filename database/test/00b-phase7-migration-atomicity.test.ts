// Phase 7 gate M-3 (PHASE_7_M1_SCHEMA_DESIGN.md §10.1): a broken copy of the
// Phase 7 migration fails as a whole and leaves NOTHING behind; Prisma records it
// as failed; it is then marked rolled back (no reset). Isolated test server only.
// Sorts after 00-migration-atomicity (Phase 6) and before 01-migrations, which
// applies the real migration.
//
// Once the Phase 7 migration is applied the proof can't be repeated without a
// reset, so the test then reports that and is skipped (as GATE-3).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pool, prisma, ROOT, TEST_DB } from './helpers.ts';

const PHASE7 = '20261209000000_cases';

async function phase7State(): Promise<{ tables: number; types: number; functions: number; seed: number; migrationRow: { finished: boolean; rolledBack: boolean } | null }> {
  const db = pool('owner');
  try {
    const one = async (sql: string) => (await db.query(sql)).rows[0];
    const tables = (await one(`select count(*)::int n from pg_tables where schemaname = 'public' and tablename in
      ('case_categories','cases','case_reference_sequences','case_members','case_events')`)).n;
    const types = (await one(`select count(*)::int n from pg_type t join pg_namespace s on s.oid = t.typnamespace where s.nspname = 'public'
      and t.typname in ('case_status','case_priority','case_role')`)).n;
    const functions = (await one(`select count(*)::int n from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public'
      and p.proname in ('cases_guard_insert','cases_set_reference','cases_guard_update','case_members_guard','case_exactly_one_lead',
                        'case_role_eligible','case_reference_year','case_events_reject_change')`)).n;
    const seed = tables === 0 ? 0 : (await one(`select count(*)::int n from case_categories`)).n;
    const row = (await db.query(`select finished_at is not null as finished, rolled_back_at is not null as "rolledBack"
      from _prisma_migrations where migration_name = $1 order by started_at desc limit 1`, [PHASE7])).rows[0] ?? null;
    return { tables, types, functions, seed, migrationRow: row };
  } finally {
    await db.end();
  }
}

test(`M-3 Phase 7 migration atomicity on ${TEST_DB}: a broken copy leaves nothing, is recorded failed, then marked rolled back`, async (t) => {
  const before = await phase7State();
  if (before.migrationRow?.finished) {
    t.skip('Phase 7 migration already applied: atomicity was proved before it was applied; not repeatable without a reset');
    return;
  }
  assert.equal(before.tables + before.types + before.functions, 0, 'no Phase 7 object may exist before the test');

  const tmp = fs.mkdtempSync(path.join(ROOT, '.gate-p7-'));
  try {
    fs.mkdirSync(path.join(tmp, 'prisma'));
    fs.cpSync(path.join(ROOT, 'prisma', 'schema.prisma'), path.join(tmp, 'prisma', 'schema.prisma'));
    fs.cpSync(path.join(ROOT, 'prisma', 'migrations'), path.join(tmp, 'prisma', 'migrations'), { recursive: true });
    // Deliberate error as the LAST statement: every table, trigger, grant and the seed must be undone.
    fs.appendFileSync(path.join(tmp, 'prisma', 'migrations', PHASE7, 'migration.sql'), '\n-- M-3 deliberate failure\nSELECT 1 / 0;\n');
    fs.writeFileSync(path.join(tmp, 'prisma.config.ts'), `import { defineConfig } from 'prisma/config';
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url: process.env.MIGRATE_DATABASE_URL!, shadowDatabaseUrl: process.env.SHADOW_DATABASE_URL! },
});
`);
    const r = prisma(['migrate', 'deploy'], tmp);
    assert.notEqual(r.status, 0, 'the broken migration must fail');
    assert.match(r.out, new RegExp(PHASE7), r.out);

    const after = await phase7State();
    assert.deepEqual({ tables: after.tables, types: after.types, functions: after.functions, seed: after.seed },
      { tables: 0, types: 0, functions: 0, seed: 0 }, 'nothing from the failed migration may remain');
    assert.deepEqual(after.migrationRow, { finished: false, rolledBack: false }, 'Prisma records the migration as failed');

    const resolved = prisma(['migrate', 'resolve', '--rolled-back', PHASE7], tmp);
    assert.equal(resolved.status, 0, resolved.out);
    assert.deepEqual((await phase7State()).migrationRow, { finished: false, rolledBack: true }, 'marked rolled back, no reset');
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); }
    catch { t.diagnostic(`scratch folder not removed (locked): ${path.basename(tmp)}; safe to delete by hand`); }
  }
});
