// Database-side preflight for the ISOLATED PHASE 6 TEST STACK
// (PHASE_6_TEST_ISOLATION_DESIGN.md §6.2 G-7, G-8 and §6.3).
//
// Static checks run at import, before any connection: a wrong environment
// makes every test file fail immediately. The live checks (server marker and
// database name, read-only) run once per test file before any test.
// Application-level checks: they stop known mistakes; they are NOT network
// isolation (design §6.1).
import pg from 'pg';

const DEV_PORTS = new Set(['5432', '8080', '9000', '3310']);
const LOOPBACK = new Set(['127.0.0.1', 'localhost']);
export const TEST_DB = 'abhilekh_phase6_migration_test';
export const SHADOW_DB = 'abhilekh_phase6_migration_shadow';
const ALLOWED_DBS = new Set([TEST_DB, SHADOW_DB]);
/** Maintenance databases, used ONLY to prove that abhilekh_app is refused there (T-DB-10). */
export const REFUSAL_PROBE_DBS = ['postgres', 'template1'] as const;

/** Variables that only the dev setup or the containers use (G-7). */
const FORBIDDEN = ['POSTGRES_PASSWORD', 'KC_BOOTSTRAP_ADMIN_USERNAME', 'KC_BOOTSTRAP_ADMIN_PASSWORD', 'KEYCLOAK_DB_PASSWORD',
  'OBJECTSTORE_ADMIN_ACCESS_KEY', 'OBJECTSTORE_ADMIN_SECRET_KEY', 'OBJECTSTORE_APP_ACCESS_KEY', 'OBJECTSTORE_APP_SECRET_KEY',
  'OBJECTSTORE_OPS_ACCESS_KEY', 'OBJECTSTORE_OPS_SECRET_KEY', 'OBJECTSTORE_BACKUP_ACCESS_KEY', 'OBJECTSTORE_BACKUP_SECRET_KEY',
  'TEST_POSTGRES_SUPERUSER_PASSWORD', 'TEST_KC_BOOTSTRAP_ADMIN_USERNAME', 'TEST_KC_BOOTSTRAP_ADMIN_PASSWORD'];

class PreflightError extends Error {
  constructor(msg: string) { super(`TEST-STACK PREFLIGHT REFUSED: ${msg}. Run through: node tools/test-stack/test-stack.mjs run database`); }
}

/** Checks a PostgreSQL URL: loopback, port 5433, an allowed database. Never prints the URL. */
export function assertTestUrl(url: string, allowed: ReadonlySet<string> = ALLOWED_DBS): void {
  let u: URL;
  try { u = new URL(url); } catch { throw new PreflightError('a database URL does not parse'); }
  if (!LOOPBACK.has(u.hostname)) throw new PreflightError('database host must be 127.0.0.1 or localhost');
  if (DEV_PORTS.has(u.port)) throw new PreflightError(`development port ${u.port} refused`);
  if (u.port !== '5433') throw new PreflightError('database port must be 5433 (test server)');
  const db = decodeURIComponent(u.pathname.replace(/^\//, ''));
  if (!allowed.has(db)) throw new PreflightError(`database "${db}" is not in the test allow-list`);
}

function staticChecks(env: NodeJS.ProcessEnv): void {
  if (env.ABHILEKH_TEST_STACK !== 'abhilekh-test') throw new PreflightError('ABHILEKH_TEST_STACK is not abhilekh-test');
  if (env.APP_ENV === 'production') throw new PreflightError('APP_ENV is production');
  const present = FORBIDDEN.filter((k) => env[k] !== undefined);
  if (present.length) throw new PreflightError(`development/container-only variables present: ${present.join(', ')}`);
  if (!LOOPBACK.has(env.POSTGRES_HOST ?? '')) throw new PreflightError('POSTGRES_HOST must be 127.0.0.1 or localhost');
  if (env.POSTGRES_PORT !== '5433') throw new PreflightError('POSTGRES_PORT must be 5433');
  if (env.ABHILEKH_DB_NAME !== TEST_DB) throw new PreflightError(`ABHILEKH_DB_NAME must be ${TEST_DB}`);
  for (const k of ['MIGRATE_DATABASE_URL', 'SHADOW_DATABASE_URL'] as const) {
    if (!env[k]) throw new PreflightError(`${k} must be set explicitly`);
  }
  assertTestUrl(env.MIGRATE_DATABASE_URL!, new Set([TEST_DB]));
  assertTestUrl(env.SHADOW_DATABASE_URL!, new Set([SHADOW_DB]));
  if (env.APP_DATABASE_URL) assertTestUrl(env.APP_DATABASE_URL, new Set([TEST_DB]));
  if (env.DATABASE_URL) assertTestUrl(env.DATABASE_URL, new Set([TEST_DB]));
  for (const [k, v] of Object.entries(env)) {
    if (v && /_PORT$/.test(k) && DEV_PORTS.has(v)) throw new PreflightError(`${k} uses a development port`);
  }
}

staticChecks(process.env);

/** Live, read-only: the server marker and the database name, for every role and database used. */
export async function livePreflight(urls: Array<{ label: string; url: string; db: string }>): Promise<void> {
  for (const { label, url, db } of urls) {
    assertTestUrl(url);
    const c = new pg.Client({ connectionString: url });
    try {
      await c.connect();
      const { rows: [r] } = await c.query(`select current_setting('cluster_name') as cluster, current_database() as db`);
      if (r.cluster !== 'abhilekh-test') throw new PreflightError(`${label}: server marker missing (not the test server)`);
      if (r.db !== db) throw new PreflightError(`${label}: connected to "${r.db}", expected "${db}"`);
    } finally {
      await c.end().catch(() => undefined);
    }
  }
}
