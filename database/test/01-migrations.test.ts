// T-DB-01..04: migrations apply cleanly from empty, are repeatable, keep every
// hand-written object, and produce no drift.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pool, prepareFromEmpty, prisma, ROOT, TEST_DB } from './helpers.ts';

test(`T-DB-01 migrate deploy on an empty ${TEST_DB} (test server), then again (no-op)`, async (t) => {
  const state = await prepareFromEmpty();
  const first = prisma(['migrate', 'deploy']);
  assert.equal(first.status, 0, first.out);
  if (state === 'existing') {
    // Baseline mode: the test database is already migrated and no reset was
    // authorised for this run, so the from-empty part is NOT re-proved here.
    t.diagnostic('baseline mode: database already migrated; from-empty run not repeated (reset not authorised)');
  } else {
    assert.match(first.out, /successfully applied/);
  }
  const second = prisma(['migrate', 'deploy']);
  assert.equal(second.status, 0, second.out);
  assert.match(second.out, /No pending migrations/);
  const status = prisma(['migrate', 'status']);
  assert.match(status.out, /Database schema is up to date/);
});

test('T-DB-02 hand-written objects exist after migration', async () => {
  const db = pool('owner');
  try {
    const q = async (sql: string) => (await db.query(sql)).rows;
    assert.equal((await q(`select attidentity from pg_attribute where attrelid = 'audit_events'::regclass and attname = 'id'`))[0].attidentity, 'a', 'GENERATED ALWAYS identity');
    const checks = (await q(`select conname from pg_constraint where conrelid = 'audit_events'::regclass and contype = 'c' order by 1`)).map((r) => r.conname);
    assert.deepEqual(checks, ['audit_events_action_ck', 'audit_events_metadata_size_ck', 'audit_events_system_actor_ck']);
    const partial = await q(`select indexdef from pg_indexes where indexname = 'audit_events_outcome_id_not_success_idx'`);
    assert.match(partial[0].indexdef, /WHERE \(outcome <> 'SUCCESS'/);
    assert.match((await q(`select indexdef from pg_indexes where indexname = 'audit_events_occurred_at_idx'`))[0].indexdef, /USING brin/);
    const triggers = (await q(`select tgname from pg_trigger where tgrelid = 'audit_events'::regclass and not tgisinternal order by 1`)).map((r) => r.tgname);
    assert.deepEqual(triggers, ['audit_events_append_only', 'audit_events_no_truncate', 'audit_events_set_occurred_at']);
    assert.equal((await q(`select count(*)::int as n from pg_extension where extname = 'pg_trgm'`))[0].n, 1);
    const grants = (await q(`select privilege_type from information_schema.role_table_grants where grantee = 'abhilekh_app' and table_name = 'audit_events' order by 1`)).map((r) => r.privilege_type);
    assert.deepEqual(grants, ['SELECT'], 'table-level: SELECT only (INSERT is column-level)');
    const colIns = (await q(`select column_name from information_schema.column_privileges where grantee = 'abhilekh_app' and table_name = 'audit_events' and privilege_type = 'INSERT'`)).map((r) => r.column_name);
    assert.ok(!colIns.includes('id'));
    assert.equal(colIns.length, 22);
  } finally {
    await db.end();
  }
});

test('T-DB-03 no drift: migrations == schema, and database == migrations', () => {
  const a = prisma(['migrate', 'diff', '--from-migrations', 'prisma/migrations', '--to-schema', 'prisma/schema.prisma', '--exit-code']);
  assert.equal(a.status, 0, a.out);
  const b = prisma(['migrate', 'diff', '--from-migrations', 'prisma/migrations', '--to-config-datasource', '--exit-code']);
  assert.equal(b.status, 0, `database differs from migrations:\n${b.out}`);
});

test('T-DB-04 the NEXT generated migration does not drop or alter hand-written objects', () => {
  // Simulates `prisma migrate dev` after a schema change: add a nullable column.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'abk-prisma-'));
  const schema = fs.readFileSync(path.join(ROOT, 'prisma', 'schema.prisma'), 'utf8')
    .replace('metadata          Json?', 'metadata          Json?\n  spikeNote         String? @map("spike_note") @db.VarChar(10)');
  fs.writeFileSync(path.join(tmp, 'schema.prisma'), schema);
  const r = prisma(['migrate', 'diff', '--from-migrations', 'prisma/migrations', '--to-schema', path.join(tmp, 'schema.prisma'), '--script']);
  fs.rmSync(tmp, { recursive: true, force: true });
  assert.equal(r.status, 0, r.out);
  const sql = r.out.split('\n').filter((l) => l.trim() && !l.startsWith('--') && !/Loaded Prisma config/.test(l)).join('\n');
  assert.match(sql, /ADD COLUMN\s+"spike_note"/);
  assert.doesNotMatch(sql, /DROP|TRIGGER|CONSTRAINT|IDENTITY|GRANT|REVOKE|EXTENSION/i, sql);
});
