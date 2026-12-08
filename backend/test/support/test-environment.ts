// Backend-side preflight for the ISOLATED PHASE 6 TEST STACK
// (PHASE_6_TEST_ISOLATION_DESIGN.md §6.2 G-7, G-8 and §6.3).
//
// Imported by test-app.ts and keycloak.ts. At import (before any connection):
// static checks on the environment, refusing development-only variables (G-7)
// and development ports. Before the first test of the importing file (node:test
// root hook): live read-only checks of the PostgreSQL server marker and
// database, then the S3 and clamd stubs are started on loopback.
// These are APPLICATION-level checks: they stop known mistakes and are NOT
// network isolation (design §6.1, L-1).
import { after, before } from 'node:test';
import { createPrismaClient, databaseUrl } from 'abhilekh-database';
import { startClamdStub, startS3ReadinessStub, type Stub } from './stubs';

const DEV_PORTS = new Set(['5432', '8080', '9000', '3310']);
const LOOPBACK = new Set(['127.0.0.1', 'localhost']);
export const TEST_DB = 'abhilekh_phase6_migration_test';
/**
 * The SA-isolation database (approved 2026-12-07, final verification): the same test server, used ONLY
 * by suite backend-e2e-sa-isolation, which the launcher marks with ABHILEKH_TEST_TARGET=sa-isolation.
 */
export const SA_ISOLATION_DB = 'abhilekh_phase6_sa_isolation_test';
export const IS_SA_ISOLATION_RUN = process.env.ABHILEKH_TEST_TARGET === 'sa-isolation';
/** The one database this run may use. */
export const TARGET_DB = IS_SA_ISOLATION_RUN ? SA_ISOLATION_DB : TEST_DB;
export const TEST_ISSUER = 'http://localhost:8081/realms/abhilekh-test';
export const TEST_KC_ORIGIN = 'http://localhost:8081';
/** The reserved unreachable port Phase 5 tests use for "dependency down". */
const CLOSED_PORT = '1';

const FORBIDDEN = ['POSTGRES_PASSWORD', 'KC_BOOTSTRAP_ADMIN_USERNAME', 'KC_BOOTSTRAP_ADMIN_PASSWORD', 'KEYCLOAK_DB_PASSWORD',
  'OBJECTSTORE_ADMIN_ACCESS_KEY', 'OBJECTSTORE_ADMIN_SECRET_KEY', 'OBJECTSTORE_APP_ACCESS_KEY', 'OBJECTSTORE_APP_SECRET_KEY',
  'OBJECTSTORE_OPS_ACCESS_KEY', 'OBJECTSTORE_OPS_SECRET_KEY', 'OBJECTSTORE_BACKUP_ACCESS_KEY', 'OBJECTSTORE_BACKUP_SECRET_KEY',
  'TEST_POSTGRES_SUPERUSER_PASSWORD', 'TEST_KC_BOOTSTRAP_ADMIN_USERNAME', 'TEST_KC_BOOTSTRAP_ADMIN_PASSWORD'];

class PreflightError extends Error {
  constructor(msg: string) { super(`TEST-STACK PREFLIGHT REFUSED: ${msg}. Run through: node tools/test-stack/test-stack.mjs run backend-e2e`); }
}

function checkUrl(key: string, value: string): void {
  let u: URL;
  try { u = new URL(value); } catch { throw new PreflightError(`${key} does not parse`); }
  if (!LOOPBACK.has(u.hostname)) throw new PreflightError(`${key}: host must be 127.0.0.1 or localhost`);
  if (DEV_PORTS.has(u.port)) throw new PreflightError(`${key}: development port ${u.port} refused`);
}

/** Static checks for one set of values (the environment, or per-test overrides). Key names only in messages. */
export function assertTestValues(values: Record<string, string | undefined>, { overrides = false } = {}): void {
  for (const [k, v] of Object.entries(values)) {
    if (!v) continue;
    if (/_PORT$/.test(k) && DEV_PORTS.has(v)) throw new PreflightError(`${k}: development port refused`);
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(v)) checkUrl(k, v);
    if (k === 'CLAMAV_HOST' && !LOOPBACK.has(v)) throw new PreflightError('CLAMAV_HOST must be loopback');
  }
  if (values.OIDC_ISSUER !== undefined) {
    const iss = values.OIDC_ISSUER;
    const ok = iss === TEST_ISSUER || (overrides && /^http:\/\/127\.0\.0\.1:\d+\/realms\/[a-z-]+$/.test(iss) && !DEV_PORTS.has(new URL(iss).port));
    if (!ok) throw new PreflightError(`OIDC_ISSUER must be ${TEST_ISSUER}${overrides ? ', a loopback fake issuer, or the closed port 1' : ''}`);
  }
  if (values.DATABASE_URL) {
    const u = new URL(values.DATABASE_URL);
    const db = u.pathname.replace(/^\//, '');
    if (u.port !== CLOSED_PORT && (u.port !== '5433' || db !== TARGET_DB)) throw new PreflightError('DATABASE_URL must target the test database on port 5433 (or the closed port 1)');
  }
}

function staticChecks(env: NodeJS.ProcessEnv): void {
  if (env.ABHILEKH_TEST_STACK !== 'abhilekh-test') throw new PreflightError('ABHILEKH_TEST_STACK is not abhilekh-test');
  if (env.APP_ENV === 'production') throw new PreflightError('APP_ENV is production');
  const present = FORBIDDEN.filter((k) => env[k] !== undefined);
  if (present.length) throw new PreflightError(`development/container-only variables present: ${present.join(', ')}`);
  if (!LOOPBACK.has(env.POSTGRES_HOST ?? '')) throw new PreflightError('POSTGRES_HOST must be 127.0.0.1 or localhost');
  if (env.POSTGRES_PORT !== '5433') throw new PreflightError('POSTGRES_PORT must be 5433');
  if (env.ABHILEKH_TEST_TARGET !== undefined && env.ABHILEKH_TEST_TARGET !== 'sa-isolation') throw new PreflightError('ABHILEKH_TEST_TARGET must be unset or sa-isolation');
  if (env.ABHILEKH_DB_NAME !== TARGET_DB) throw new PreflightError(`ABHILEKH_DB_NAME must be ${TARGET_DB}`);
  if (env.KEYCLOAK_PORT !== '8081') throw new PreflightError('KEYCLOAK_PORT must be 8081');
  if (env.OIDC_ISSUER !== TEST_ISSUER) throw new PreflightError(`OIDC_ISSUER must be ${TEST_ISSUER}`);
  if (env.SCAN_MODE !== 'required') throw new PreflightError('SCAN_MODE must stay required (the stubs answer the checks)');
  assertTestValues(env as Record<string, string | undefined>);
}

staticChecks(process.env);

let s3: Stub | undefined;
let clamd: Stub | undefined;
let ready: Promise<void> | undefined;

/**
 * Live, read-only preflight (server marker and database, as abhilekh_app), then the S3 and
 * clamd stubs. Idempotent: the root hook, startApp() and every file's own `before` hook await
 * it. node:test runs a test file's own `before` hooks BEFORE this module's root hook, so a file
 * that starts the app in its hook must await this first; otherwise the app would connect before
 * the marker check and get no stub addresses (the cause of B-E2E-03's 503, final verification).
 */
export function ensureTestEnvironment(): Promise<void> {
  return (ready ??= (async () => {
    const prisma = createPrismaClient(databaseUrl('app', TARGET_DB), { max: 1 });
    try {
      const [r] = await prisma.$queryRawUnsafe<Array<{ cluster: string; db: string }>>(`select current_setting('cluster_name') as cluster, current_database() as db`);
      if (r.cluster !== 'abhilekh-test') throw new PreflightError('server marker missing (not the test server)');
      if (r.db !== TARGET_DB) throw new PreflightError(`connected to "${r.db}", expected "${TARGET_DB}"`);
    } finally {
      await prisma.$disconnect();
    }
    s3 = await startS3ReadinessStub({ evidence: process.env.S3_EVIDENCE_BUCKET!, staging: process.env.S3_STAGING_BUCKET! });
    clamd = await startClamdStub();
  })());
}

before(() => ensureTestEnvironment());

after(async () => {
  await s3?.close();
  await clamd?.close();
});

/** Configuration values that point the app at the running stubs (only after ensureTestEnvironment()). */
export function stubOverrides(): Record<string, string> {
  // Fail loudly instead of silently pointing the app at nothing (B-E2E-03).
  if (!s3 || !clamd) throw new PreflightError('stubs not started yet: await ensureTestEnvironment() before testConfig()');
  return { S3_ENDPOINT: `http://127.0.0.1:${s3.port}`, CLAMAV_HOST: '127.0.0.1', CLAMAV_PORT: String(clamd.port) };
}

/** Asserts that a Keycloak Admin API URL targets ONLY the test realm on the test Keycloak (design §6.3). */
export function assertTestAdminUrl(url: string): void {
  const u = new URL(url);
  if (u.origin !== TEST_KC_ORIGIN || !u.pathname.startsWith('/admin/realms/abhilekh-test/')) {
    throw new PreflightError('a Keycloak admin request outside localhost:8081/admin/realms/abhilekh-test/ was refused');
  }
}
