// Shared test helpers. Tests run against abhilekh_test ONLY, and every
// permission test connects as the real restricted role abhilekh_app.
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import pg from 'pg';
import { databaseUrl } from '../src/urls.ts';

process.loadEnvFile(path.resolve(import.meta.dirname, '..', '..', '.env'));
export const TEST_DB = 'abhilekh_test';
process.env.ABHILEKH_DB_NAME = TEST_DB;

export const ROOT = path.resolve(import.meta.dirname, '..');

export function pool(role: 'app' | 'owner', database = TEST_DB): pg.Pool {
  return new pg.Pool({ connectionString: databaseUrl(role, database), max: 2 });
}

/** Runs the Prisma CLI (as abhilekh_owner via prisma.config.ts) against abhilekh_test. */
export function prisma(args: string[], cwd = ROOT): { status: number; out: string } {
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
 * Empties abhilekh_test as its owner WITHOUT dropping the schema (dropping it
 * would lose the schema grants and default privileges from 02-databases.sh).
 * Refuses to run against any other database.
 */
export async function resetTestDatabase(): Promise<void> {
  const owner = pool('owner');
  try {
    const { rows: [{ db }] } = await owner.query('select current_database() as db');
    if (db !== TEST_DB) throw new Error(`refusing to reset ${db}`);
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
  } finally {
    await owner.end();
  }
}
