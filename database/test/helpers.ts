// Shared test helpers. PHASE 6: tests run ONLY against the isolated test server
// (abhilekh_phase6_migration_test on 127.0.0.1:5433), through the launcher:
//   node tools/test-stack/test-stack.mjs run database
// Nothing here reads the repository's .env. Every permission test connects as
// the real restricted role abhilekh_app. Design: PHASE_6_TEST_ISOLATION_DESIGN.md.
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { before } from 'node:test';
import pg from 'pg';
import { databaseUrl } from '../src/urls.ts';
import { assertTestUrl, livePreflight, REFUSAL_PROBE_DBS, SHADOW_DB, TEST_DB } from './test-target.ts';

export { TEST_DB, SHADOW_DB };
export const ROOT = path.resolve(import.meta.dirname, '..');

// G-8: before any test in the importing file, verify the server and databases.
before(async () => {
  await livePreflight([
    { label: 'owner on test database', url: databaseUrl('owner', TEST_DB), db: TEST_DB },
    { label: 'owner on shadow database', url: databaseUrl('owner', SHADOW_DB), db: SHADOW_DB },
    { label: 'app on test database', url: databaseUrl('app', TEST_DB), db: TEST_DB },
  ]);
});

export function pool(role: 'app' | 'owner', database = TEST_DB): pg.Pool {
  const url = databaseUrl(role, database);
  assertTestUrl(url);
  return new pg.Pool({ connectionString: url, max: 2 });
}

/** A pool on a maintenance database of the SAME verified test server, only to prove that abhilekh_app is refused there. */
export function refusalProbePool(database: (typeof REFUSAL_PROBE_DBS)[number]): pg.Pool {
  const url = databaseUrl('app', database);
  assertTestUrl(url, new Set(REFUSAL_PROBE_DBS));
  return new pg.Pool({ connectionString: url, max: 1 });
}

/** Runs the Prisma CLI (as abhilekh_owner) with the explicit, preflight-checked test URLs. */
export function prisma(args: string[], cwd = ROOT): { status: number; out: string } {
  assertTestUrl(process.env.MIGRATE_DATABASE_URL!, new Set([TEST_DB]));
  assertTestUrl(process.env.SHADOW_DATABASE_URL!, new Set([SHADOW_DB]));
  try {
    const out = execFileSync(process.execPath, [path.join(ROOT, 'node_modules', 'prisma', 'build', 'index.js'), ...args], {
      cwd, env: { ...process.env, ABHILEKH_DB_NAME: TEST_DB }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { status: 0, out };
  } catch (e: any) {
    return { status: e.status ?? 1, out: `${e.stdout ?? ''}${e.stderr ?? ''}` };
  }
}

/** Expects a query to fail with a given SQLSTATE; returns the error message. */
export async function sqlError(client: pg.Pool, sql: string, params: unknown[] = []): Promise<{ code: string; message: string }> {
  try {
    await client.query(sql, params);
  } catch (e: any) {
    return { code: e.code, message: e.message };
  }
  return { code: 'NO_ERROR', message: 'statement succeeded' };
}

/**
 * Prepares a from-empty migration run on the TEST database.
 *   'empty'    : the database has no tables (first baseline run): nothing done.
 *   'reset'    : emptied, ONLY because ABHILEKH_ALLOW_TEST_DB_RESET names the
 *                test database for this run (product owner's go-ahead each time).
 *   'existing' : the database is already migrated and no reset was authorised:
 *                nothing done; the caller runs in baseline mode.
 * Empties WITHOUT dropping the schema (that would lose the schema grants and
 * default privileges from the test-init script). Refuses any other database.
 */
export async function prepareFromEmpty(): Promise<'empty' | 'reset' | 'existing'> {
  const owner = pool('owner');
  try {
    const { rows: [{ db, cluster }] } = await owner.query(`select current_database() as db, current_setting('cluster_name') as cluster`);
    if (db !== TEST_DB || cluster !== 'abhilekh-test') throw new Error(`refusing to touch ${db}`);
    const { rows: [{ n }] } = await owner.query(`select count(*)::int as n from pg_tables where schemaname = 'public'`);
    if (n === 0) return 'empty';
    if (process.env.ABHILEKH_ALLOW_TEST_DB_RESET !== TEST_DB) return 'existing';
    await owner.query(`
      DO $$ DECLARE r record; BEGIN
        FOR r IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' LOOP
          EXECUTE format('DROP TABLE IF EXISTS public.%I CASCADE', r.tablename); END LOOP;
        FOR r IN SELECT p.oid::regprocedure AS sig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                 WHERE n.nspname = 'public' AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e') LOOP
          EXECUTE format('DROP FUNCTION IF EXISTS %s CASCADE', r.sig); END LOOP;
        FOR r IN SELECT t.typname FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
                 WHERE n.nspname = 'public' AND t.typtype = 'e' LOOP
          EXECUTE format('DROP TYPE IF EXISTS public.%I CASCADE', r.typname); END LOOP;
      END $$;`);
    await owner.query('DROP EXTENSION IF EXISTS pg_trgm');
    return 'reset';
  } finally {
    await owner.end();
  }
}
