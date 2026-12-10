#!/usr/bin/env node
// ABHILEKH V1 — launcher for the ISOLATED PHASE 6 TEST STACK.
// Design: docs/versions/V1/design/PHASE_6_TEST_ISOLATION_DESIGN.md §5, §6.
//
// The only supported way to operate the test stack. It:
//   - always uses  -p abhilekh-test -f docker-compose.test.yml --env-file .env.test
//     and has no code path that names the development project, its services,
//     networks or volumes;
//   - never runs "down -v", "volume rm", "system prune" or anything against
//     development containers, and never stops or reconfigures a dev service;
//   - prints no secret value (only key names);
//   - runs test commands with an environment built ONLY from an OS allow-list
//     plus .env.test (guarantee G-6), never inheriting the calling shell.
//
// Commands:
//   check [db|full]          read-only resource and configuration report
//   up db|full --confirm     resource check, then start (needs the product owner's go-ahead)
//   status                   docker compose ps for the test project only
//   stop --confirm           stop the test containers (keeps volume and Keycloak container)
//   reset-idp --confirm      remove and recreate ONLY keycloak-test (fresh realm import)
//   run <suite>              run a test suite with the clean test environment
//                            suites: database, database-drift, backend-unit, backend-e2e,
//                                    backend-typecheck, database-typecheck
//
// No dependencies: Node 24 built-ins only.
import { spawnSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { parseEnv } from 'node:util';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const PROJECT = 'abhilekh-test';
const COMPOSE_FILE = path.join(ROOT, 'docker-compose.test.yml');
const ENV_FILE = path.join(ROOT, '.env.test');
const COMPOSE = ['compose', '-p', PROJECT, '-f', COMPOSE_FILE, '--env-file', ENV_FILE];

const MiB = 1024 * 1024;
// Design constants (§5.2). Lowering them needs the product owner's approval.
const SERVICES = {
  'postgres-test': { limitMiB: 256, expected: 'about 50-100 MiB', port: 5433,
    image: 'postgres:17.12-alpine@sha256:f9cf3e1f0066f0eb0c48707d864f0ac5941e9ff454a072077d97a4d278d07d73' },
  'keycloak-test': { limitMiB: 768, expected: 'about 650 MiB (more CPU during the first import)', port: 8081,
    image: 'quay.io/keycloak/keycloak:26.8.2@sha256:7e66a96e4739239070aeaf72e4c5decf0f7f682cfc725b9f7ea2b336eaba38b3' },
};
const SELECTIONS = { db: ['postgres-test'], full: ['postgres-test', 'keycloak-test'] };
const DOCKER_RESERVE_MiB = 512;
const RUNNER_ESTIMATE_MiB = 768; // test runner estimate; measured in M1 Part A
const HOST_RESERVE_MiB = 512;
const DEV_PORTS = new Set(['5432', '8080', '9000', '3310']);
const TEST_DBS = new Set(['abhilekh_phase6_migration_test', 'abhilekh_phase6_migration_shadow']);
// Approved 2026-12-07 (Phase 6 final verification): a SEPARATE database on the same test server for
// the bootstrap and last-Super-Admin tests, which need a database with no ACTIVE or PENDING Super
// Admin. Used ONLY by the suites marked `target: 'sa-isolation'`; never named in .env.test. Created by
// `create-sa-isolation-db --confirm`; never dropped by this tool (dropping needs separate approval).
const SA_ISOLATION_DB = 'abhilekh_phase6_sa_isolation_test';
const ISSUER = 'http://localhost:8081/realms/abhilekh-test';

// Variables only the containers use: never passed to a test process (§3).
const CONTAINER_ONLY = ['TEST_POSTGRES_SUPERUSER_PASSWORD', 'TEST_KC_BOOTSTRAP_ADMIN_USERNAME', 'TEST_KC_BOOTSTRAP_ADMIN_PASSWORD'];
// Variables that only the dev setup or containers use: a test process refuses them (G-7).
const FORBIDDEN_IN_TESTS = ['POSTGRES_PASSWORD', 'KC_BOOTSTRAP_ADMIN_USERNAME', 'KC_BOOTSTRAP_ADMIN_PASSWORD', 'KEYCLOAK_DB_PASSWORD',
  'OBJECTSTORE_ADMIN_ACCESS_KEY', 'OBJECTSTORE_ADMIN_SECRET_KEY', 'OBJECTSTORE_APP_ACCESS_KEY', 'OBJECTSTORE_APP_SECRET_KEY',
  'OBJECTSTORE_OPS_ACCESS_KEY', 'OBJECTSTORE_OPS_SECRET_KEY', 'OBJECTSTORE_BACKUP_ACCESS_KEY', 'OBJECTSTORE_BACKUP_SECRET_KEY', ...CONTAINER_ONLY];
// OS essentials inherited from the shell; everything else comes from .env.test (G-6).
const OS_ALLOW = ['PATH', 'PATHEXT', 'SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'COMSPEC', 'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE',
  'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'COMMONPROGRAMFILES', 'HOMEDRIVE', 'HOMEPATH',
  'USERNAME', 'OS', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_CONFIG', 'LANG', 'TERM'];

const SUITES = {
  'database-typecheck': { cwd: 'database', args: ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.build.json', '--noEmit'], needs: null },
  database: { cwd: 'database', args: ['--import', 'tsx', '--test', '--test-concurrency=1', '--test-timeout=120000', 'test/*.test.ts'], needs: 'db' },
  'database-drift': { cwd: 'database', args: ['node_modules/prisma/build/index.js', 'migrate', 'diff', '--from-migrations', 'prisma/migrations', '--to-schema', 'prisma/schema.prisma', '--exit-code'], needs: 'db' },
  // Part 1 of a new migration: SQL diff from the existing migrations (replayed in the TEST shadow) to the schema.
  'database-migration-diff': { cwd: 'database', args: ['node_modules/prisma/build/index.js', 'migrate', 'diff', '--from-migrations', 'prisma/migrations', '--to-schema', 'prisma/schema.prisma', '--script'], needs: 'db' },
  'database-atomicity': { cwd: 'database', args: ['--import', 'tsx', '--test', '--test-concurrency=1', 'test/00-migration-atomicity.test.ts'], needs: 'db' },
  // Phase 8 gate M-6 only (approved 2026-12-10): run BEFORE the Phase 8 migration is applied.
  'database-atomicity-phase8': { cwd: 'database', args: ['--import', 'tsx', '--test', '--test-concurrency=1', '--test-timeout=300000', 'test/00c-phase8-migration-atomicity.test.ts'], needs: 'db' },
  'database-phase6': { cwd: 'database', args: ['--import', 'tsx', '--test', '--test-concurrency=1', '--test-timeout=60000', '--test-reporter=tap', 'test/06-phase6-schema.test.ts'], needs: 'db' },
  'database-migrate-status': { cwd: 'database', args: ['node_modules/prisma/build/index.js', 'migrate', 'status'], needs: 'db' },
  // The guard re-checks that the target is the isolated test database before Prisma changes anything.
  'database-migrate-deploy': { cwd: 'database', pre: ['scripts/guard-migration.mjs'], args: ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], needs: 'db' },
  'backend-typecheck': { cwd: 'backend', args: ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.json', '--noEmit'], needs: null },
  'backend-unit': { cwd: 'backend', pre: ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.json'], args: ['--enable-source-maps', '--test', '--test-concurrency=1', 'build/test/unit/*.test.js'], needs: null },
  // E2E files that need only the test PostgreSQL (fake OIDC issuer, S3 and clamd stubs): runnable under "up db".
  'backend-e2e-db': { cwd: 'backend', pre: ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.json'], args: ['--enable-source-maps', '--test', '--test-concurrency=1', 'build/test/e2e/auth-tokens.e2e.test.js', 'build/test/e2e/dependencies.e2e.test.js', 'build/test/e2e/readiness-resilience.e2e.test.js', 'build/test/e2e/phase6-*.e2e.test.js', 'build/test/e2e/phase7-*.e2e.test.js'], needs: 'db' },
  // Phase 6+ authorization e2e files only (test PostgreSQL + fake issuer): the quick loop while developing.
  'backend-e2e-phase6': { cwd: 'backend', pre: ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.json'], args: ['--enable-source-maps', '--test', '--test-concurrency=1', 'build/test/e2e/phase6-*.e2e.test.js'], needs: 'db' },
  // Phase 7 case-management e2e files only (test PostgreSQL + fake issuer).
  'backend-e2e-phase7': { cwd: 'backend', pre: ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.json'], args: ['--enable-source-maps', '--test', '--test-concurrency=1', 'build/test/e2e/phase7-*.e2e.test.js'], needs: 'db' },
  'backend-e2e': { cwd: 'backend', pre: ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.json'], args: ['--enable-source-maps', '--test', '--test-concurrency=1', 'build/test/e2e/*.test.js'], needs: 'full' },
  // SA-isolation database (approved 2026-12-07): migrate it, check it, and run the bootstrap and
  // last-Super-Admin tests there. The test file refuses to run against any other database.
  'sa-isolation-migrate-deploy': { cwd: 'database', pre: ['scripts/guard-migration.mjs'], args: ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], needs: 'db', target: 'sa-isolation' },
  'sa-isolation-migrate-status': { cwd: 'database', args: ['node_modules/prisma/build/index.js', 'migrate', 'status'], needs: 'db', target: 'sa-isolation' },
  'backend-e2e-sa-isolation': { cwd: 'backend', pre: ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.json'], args: ['--enable-source-maps', '--test', '--test-concurrency=1', 'build/test/e2e-isolated/*.test.js'], needs: 'full', target: 'sa-isolation' },
};

// ---------------------------------------------------------------------------
const out = (s = '') => process.stdout.write(`${s}\n`);
const fmt = (mib) => (mib >= 1024 ? `${(mib / 1024).toFixed(2)} GiB` : `${Math.round(mib)} MiB`);

function osEnv() {
  const env = {};
  const allow = new Set(OS_ALLOW);
  for (const [k, v] of Object.entries(process.env)) if (allow.has(k.toUpperCase()) && v !== undefined) env[k] = v;
  return env;
}

function docker(args, { env = osEnv(), input } = {}) {
  const r = spawnSync('docker', args, { env, encoding: 'utf8', input, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'], timeout: 300000 });
  return { status: r.status ?? 1, stdout: r.stdout ?? '', stderr: r.stderr ?? (r.error ? String(r.error.message) : '') };
}

function readEnvFile() {
  if (!fs.existsSync(ENV_FILE)) return null;
  return parseEnv(fs.readFileSync(ENV_FILE, 'utf8'));
}

function parseMem(s) {
  const m = /([\d.]+)\s*([KMGT]?i?B)/i.exec(s.trim());
  if (!m) return 0;
  const n = Number(m[1]);
  const unit = m[2].toUpperCase();
  const f = { B: 1 / MiB, KB: 1000 / MiB, KIB: 1024 / MiB, MB: 1e6 / MiB, MIB: 1, GB: 1e9 / MiB, GIB: 1024, TB: 1e12 / MiB, TIB: 1024 * 1024 }[unit] ?? 0;
  return n * f;
}

function portFree(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.listen(port, '127.0.0.1', () => srv.close(() => resolve(true)));
  });
}

/** Static configuration checks on .env.test; returns problem strings (key names only). */
function configProblems(env) {
  const p = [];
  if (env.ABHILEKH_TEST_STACK !== 'abhilekh-test') p.push('ABHILEKH_TEST_STACK must be abhilekh-test');
  if (env.APP_ENV === 'production') p.push('APP_ENV must not be production');
  for (const [k, v] of Object.entries(env)) {
    if (!v) continue;
    if (/CHANGE_ME/.test(v)) p.push(`${k}: still CHANGE_ME`);
    if (/(_PORT)$/.test(k) && DEV_PORTS.has(v)) p.push(`${k}: development port refused`);
    for (const m of v.matchAll(/^[a-z][a-z0-9+.-]*:\/\/(?:[^@/]*@)?([^:/?#]+)(?::(\d+))?/gi)) {
      if (m[2] && DEV_PORTS.has(m[2])) p.push(`${k}: development port ${m[2]} refused`);
      if (!['127.0.0.1', 'localhost'].includes(m[1].toLowerCase())) p.push(`${k}: host must be 127.0.0.1 or localhost`);
    }
  }
  if (env.POSTGRES_HOST && !['127.0.0.1', 'localhost'].includes(env.POSTGRES_HOST)) p.push('POSTGRES_HOST must be 127.0.0.1 or localhost');
  if (env.POSTGRES_PORT !== '5433') p.push('POSTGRES_PORT must be 5433');
  if (env.KEYCLOAK_PORT !== '8081') p.push('KEYCLOAK_PORT must be 8081');
  if (env.OIDC_ISSUER !== ISSUER) p.push(`OIDC_ISSUER must be ${ISSUER}`);
  for (const k of ['ABHILEKH_DB_NAME', 'ABHILEKH_TEST_DB', 'ABHILEKH_SHADOW_DB']) if (!TEST_DBS.has(env[k] ?? '')) p.push(`${k}: not an allowed test database`);
  if (env.SCAN_MODE !== 'required') p.push('SCAN_MODE must stay required (stubs answer the checks)');
  for (const k of ['ABHILEKH_OWNER_PASSWORD', 'ABHILEKH_APP_PASSWORD', 'KC_WEB_CLIENT_SECRET', 'KC_BACKEND_ADMIN_CLIENT_SECRET', ...CONTAINER_ONLY]) {
    if (!env[k]) p.push(`${k}: missing`);
  }
  for (const k of FORBIDDEN_IN_TESTS) if (!CONTAINER_ONLY.includes(k) && env[k] !== undefined) p.push(`${k}: development-only variable must not be in .env.test`);
  return [...new Set(p)];
}

// ---------------------------------------------------------------------------
async function check(selection, { quiet = false } = {}) {
  const services = SELECTIONS[selection];
  if (!services) throw new Error(`unknown selection "${selection}" (db|full)`);
  const results = [];
  const add = (name, ok, detail) => results.push({ name, ok, detail });

  // Docker reachable, MemTotal
  const info = docker(['info', '--format', '{{.MemTotal}}']);
  const memTotalMiB = info.status === 0 ? Number(info.stdout.trim()) / MiB : 0;
  add('Docker reachable', info.status === 0, info.status === 0 ? `MemTotal ${fmt(memTotalMiB)}` : 'docker info failed');

  // Images present (pinned digests; --pull never can't download)
  for (const s of services) {
    const r = docker(['image', 'inspect', '--format', '{{.Id}}', SERVICES[s].image]);
    add(`Image for ${s}`, r.status === 0, r.status === 0 ? 'present (pinned digest)' : 'MISSING: would need a download');
  }

  // Docker headroom: MemTotal minus current usage of all running containers
  const stats = docker(['stats', '--no-stream', '--format', '{{.MemUsage}}']);
  const usedMiB = stats.status === 0 ? stats.stdout.split('\n').filter(Boolean).reduce((a, l) => a + parseMem(l.split('/')[0]), 0) : NaN;
  const limitsMiB = services.reduce((a, s) => a + SERVICES[s].limitMiB, 0);
  const needDocker = limitsMiB + DOCKER_RESERVE_MiB;
  const headroom = memTotalMiB - usedMiB;
  add('Docker headroom', Number.isFinite(headroom) && headroom >= needDocker, `${fmt(headroom)} free of ${fmt(memTotalMiB)} (containers use ${fmt(usedMiB)}); need >= ${fmt(needDocker)}`);

  // Host memory: os.freemem() = GlobalMemoryStatusEx ullAvailPhys on Windows,
  // the same figure as the counter \Memory\Available MBytes (free + standby).
  const availMiB = os.freemem() / MiB;
  const needHost = limitsMiB + RUNNER_ESTIMATE_MiB + HOST_RESERVE_MiB;
  add('Host available memory', availMiB >= needHost, `${fmt(availMiB)} available of ${fmt(os.totalmem() / MiB)}; need >= ${fmt(needHost)}`);

  // Ports: free, or bound by this project's own containers
  const ours = docker(['ps', '--filter', `label=com.docker.compose.project=${PROJECT}`, '--format', '{{.Ports}}']).stdout;
  for (const s of services) {
    const port = SERVICES[s].port;
    const free = await portFree(port);
    const mine = !free && ours.includes(`127.0.0.1:${port}->`);
    add(`Port ${port}`, free || mine, free ? 'free' : mine ? 'bound by abhilekh-test' : 'IN USE by something else');
  }

  // Env file and configuration (values never printed)
  const env = readEnvFile();
  add('.env.test present', !!env, env ? 'present (values not printed)' : 'MISSING: create it from .env.test.example with new random values');
  if (env) {
    const probs = configProblems(env);
    add('.env.test configuration', probs.length === 0, probs.length ? probs.join('; ') : 'markers, hosts, ports, database names and issuer as designed');
  }

  // Compose file references only test resources
  const yml = fs.readFileSync(COMPOSE_FILE, 'utf8');
  // Dev volumes and files (as whole tokens), and dev ports on the HOST side of a
  // published port ("127.0.0.1:<host>:<container>"; the container side may be 5432/8080).
  const devRefs = [/(^|[^_\w])pg_data\b/m, /clamav_db/, /objectstore_data/, /realm-abhilekh\.json/, /infra\/postgres\/init\b/, /external:\s*true/]
    .filter((re) => re.test(yml)).map((re) => re.source);
  for (const m of yml.matchAll(/"(?:[\d.]+:)?(\d+):\d+"/g)) if (DEV_PORTS.has(m[1])) devRefs.push(`host port ${m[1]}`);
  for (const m of yml.matchAll(/"([\d.]+):\d+:\d+"/g)) if (m[1] !== '127.0.0.1') devRefs.push(`published on ${m[1]}`);
  if (/"[\d.]*:?\$\{[^}]*\}:\d+"/.test(yml)) devRefs.push('variable host port (must be a literal test port)');
  add('Compose file isolation', devRefs.length === 0 && /^name: abhilekh-test$/m.test(yml), devRefs.length ? `references ${devRefs.join(', ')}` : 'project abhilekh-test; no dev volume, file or port');
  if (env) {
    const cfg = docker([...COMPOSE, 'config', '--quiet']);
    add('Compose file valid', cfg.status === 0, cfg.status === 0 ? 'docker compose config passed' : 'docker compose config failed (variable names only shown by docker)');
  }

  if (!quiet) {
    out(`ABHILEKH isolated test stack — check (${selection})`);
    out('');
    out('Services:');
    for (const s of services) out(`  ${s.padEnd(14)} limit ${fmt(SERVICES[s].limitMiB).padEnd(9)} expected ${SERVICES[s].expected}`);
    out('');
    for (const r of results) out(`  [${r.ok ? 'PASS' : 'FAIL'}] ${r.name}: ${r.detail}`);
    out('');
    out(`Thresholds: Docker headroom >= limits + ${DOCKER_RESERVE_MiB} MiB; host available >= limits + ${RUNNER_ESTIMATE_MiB} MiB (runner estimate) + ${HOST_RESERVE_MiB} MiB.`);
    out(`Expected impact if started: the Docker VM may grow by up to ${fmt(limitsMiB)}; host available memory falls by about the same; dev containers are unaffected.`);
    const vol = docker(['volume', 'ls', '--filter', `label=com.docker.compose.project=${PROJECT}`, '--format', '{{.Name}}']).stdout.trim();
    out(vol ? `Existing test volume: ${vol} (kept).` : `A first start creates: network ${PROJECT}_test, volume ${PROJECT}_pg_test_data, roles abhilekh_owner/abhilekh_app, databases ${[...TEST_DBS].join(', ')}${selection === 'full' ? ', realm abhilekh-test' : ''}.`);
    out('The check itself started, stopped and changed nothing.');
  }
  return results.every((r) => r.ok);
}

function requireConfirm(args, what) {
  if (!args.includes('--confirm')) {
    out(`Refused: "${what}" needs --confirm, given only after the product owner's go-ahead.`);
    process.exit(2);
  }
}

async function waitHealthy(services, timeoutMs) {
  const t0 = Date.now();
  for (;;) {
    const r = docker([...COMPOSE, 'ps', '--format', '{{.Service}} {{.Health}}', ...services]);
    const lines = r.stdout.split('\n').filter(Boolean);
    if (lines.length === services.length && lines.every((l) => l.endsWith(' healthy'))) return true;
    if (Date.now() - t0 > timeoutMs) { out(r.stdout.trim()); return false; }
    await new Promise((res) => setTimeout(res, 3000));
  }
}

function markerCheck(env) {
  // SHOW cluster_name as abhilekh_owner and abhilekh_app inside the test container.
  const results = [];
  for (const [role, pw, db] of [['abhilekh_owner', env.ABHILEKH_OWNER_PASSWORD, env.ABHILEKH_TEST_DB], ['abhilekh_owner', env.ABHILEKH_OWNER_PASSWORD, env.ABHILEKH_SHADOW_DB], ['abhilekh_app', env.ABHILEKH_APP_PASSWORD, env.ABHILEKH_TEST_DB]]) {
    const r = docker([...COMPOSE, 'exec', '-T', '-e', 'PGPASSWORD', 'postgres-test', 'psql', '-h', '127.0.0.1', '-U', role, '-d', db, '-At', '-c', 'select current_setting(\'cluster_name\') || \' \' || current_database()'],
      { env: { ...osEnv(), PGPASSWORD: pw } });
    const ok = r.status === 0 && r.stdout.trim() === `abhilekh-test ${db}`;
    results.push(ok);
    out(`  [${ok ? 'PASS' : 'FAIL'}] server marker as ${role} on ${db}: ${ok ? 'cluster_name=abhilekh-test' : (r.stdout.trim() || 'connection failed')}`);
  }
  return results.every(Boolean);
}

async function issuerCheck() {
  try {
    const d = await (await fetch(`${ISSUER}/.well-known/openid-configuration`)).json();
    const realm = await (await fetch(ISSUER)).json();
    const ok = d.issuer === ISSUER && realm.realm === 'abhilekh-test';
    out(`  [${ok ? 'PASS' : 'FAIL'}] Keycloak issuer ${d.issuer}; realm ${realm.realm}`);
    return ok;
  } catch (e) {
    out(`  [FAIL] Keycloak issuer check: ${e.message}`);
    return false;
  }
}

async function up(selection, args) {
  requireConfirm(args, `up ${selection}`);
  if (!(await check(selection))) { out('\nRefused: the check failed. Nothing was started. No dev service was stopped or changed.'); process.exit(1); }
  const env = readEnvFile();
  const services = SELECTIONS[selection];
  out(`\nStarting ${services.join(', ')} (project ${PROJECT}, --pull never) ...`);
  const r = docker([...COMPOSE, 'up', '-d', '--no-deps', '--pull', 'never', ...services]);
  if (r.status !== 0) { out(r.stderr.trim()); process.exit(1); }
  const healthy = await waitHealthy(services, selection === 'full' ? 420000 : 180000);
  out(`  [${healthy ? 'PASS' : 'FAIL'}] health: ${services.join(', ')}`);
  let ok = healthy && markerCheck(env);
  if (selection === 'full') ok = ok && (await issuerCheck());
  process.exit(ok ? 0 : 1);
}

async function resetIdp(args) {
  requireConfirm(args, 'reset-idp');
  if (!(await check('full'))) { out('\nRefused: the check failed. Nothing was changed.'); process.exit(1); }
  out('\nRemoving and recreating ONLY keycloak-test (no volume is touched) ...');
  const rm = docker([...COMPOSE, 'rm', '--stop', '--force', 'keycloak-test']);
  if (rm.status !== 0) { out(rm.stderr.trim()); process.exit(1); }
  const r = docker([...COMPOSE, 'up', '-d', '--no-deps', '--pull', 'never', 'keycloak-test']);
  if (r.status !== 0) { out(r.stderr.trim()); process.exit(1); }
  const ok = (await waitHealthy(['keycloak-test'], 420000)) && (await issuerCheck());
  process.exit(ok ? 0 : 1);
}

/**
 * Creates the SA-isolation database on the RUNNING test server (approved 2026-12-07), with exactly
 * the ownership and privileges the test-init script gives abhilekh_phase6_migration_test. Idempotent:
 * an existing database is left as it is. Drops nothing. Then apply the migrations with
 * `run sa-isolation-migrate-deploy`.
 */
async function createSaIsolationDb(args) {
  requireConfirm(args, 'create-sa-isolation-db');
  const ps = docker([...COMPOSE, 'ps', '--status', 'running', '--services']);
  if (!ps.stdout.split(/\r?\n/).includes('postgres-test')) { out('Refused: postgres-test is not running (start it with: up db --confirm).'); process.exit(1); }
  // String.raw keeps the psql backslash commands (\gset, \if, \gexec, \connect) intact.
  const sql = String.raw`
SELECT current_setting('cluster_name') = 'abhilekh-test' AS marker \gset
\if :marker
\else
  \echo 'REFUSED: not the test server (cluster_name)'
  \quit 3
\endif
SELECT 'CREATE DATABASE ${SA_ISOLATION_DB} OWNER abhilekh_owner ENCODING ''UTF8'''
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = '${SA_ISOLATION_DB}')\gexec
REVOKE ALL ON DATABASE ${SA_ISOLATION_DB} FROM PUBLIC;
GRANT CONNECT ON DATABASE ${SA_ISOLATION_DB} TO abhilekh_app;
\connect ${SA_ISOLATION_DB}
ALTER SCHEMA public OWNER TO abhilekh_owner;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO abhilekh_app;
ALTER DEFAULT PRIVILEGES FOR ROLE abhilekh_owner IN SCHEMA public GRANT SELECT, INSERT, UPDATE ON TABLES TO abhilekh_app;
ALTER DEFAULT PRIVILEGES FOR ROLE abhilekh_owner IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO abhilekh_app;
SELECT current_database() AS db, current_setting('cluster_name') AS cluster;
`;
  const r = docker([...COMPOSE, 'exec', '-T', 'postgres-test', 'sh', '-c', 'PGPASSWORD="$POSTGRES_PASSWORD" psql -v ON_ERROR_STOP=1 --no-psqlrc -U "$POSTGRES_USER" -d "$POSTGRES_DB"'], { input: sql });
  out(r.stdout.trim());
  if (r.status !== 0) { out(r.stderr.trim()); process.exit(1); }
  out(`\nDatabase ${SA_ISOLATION_DB} is present on the test server. Next: node tools/test-stack/test-stack.mjs run sa-isolation-migrate-deploy`);
  process.exit(0);
}

/** The clean test environment (G-6): OS allow-list + .env.test, minus container-only keys. */
function testEnv(env) {
  const e = { ...osEnv() };
  for (const [k, v] of Object.entries(env)) if (!CONTAINER_ONLY.includes(k)) e[k] = v;
  const owner = encodeURIComponent(env.ABHILEKH_OWNER_PASSWORD);
  const base = `postgresql://abhilekh_owner:${owner}@${env.POSTGRES_HOST}:${env.POSTGRES_PORT}`;
  e.MIGRATE_DATABASE_URL = `${base}/${env.ABHILEKH_TEST_DB}`;
  e.SHADOW_DATABASE_URL = `${base}/${env.ABHILEKH_SHADOW_DB}`;
  e.ABHILEKH_ENV_FILE = ENV_FILE;
  return e;
}

async function run(suiteName) {
  const suite = SUITES[suiteName];
  if (!suite) { out(`unknown suite "${suiteName}"; one of: ${Object.keys(SUITES).join(', ')}`); process.exit(2); }
  const env = readEnvFile();
  if (!env) { out('Refused: .env.test is missing.'); process.exit(1); }
  const probs = configProblems(env);
  if (probs.length) { out(`Refused: .env.test configuration: ${probs.join('; ')}`); process.exit(1); }
  const cwd = path.join(ROOT, suite.cwd);
  const childEnv = testEnv(env);
  if (suite.target === 'sa-isolation') {
    // Same server, roles and passwords; only the database changes. The backend preflight, the
    // migration guard and the test file each re-check this pairing before connecting.
    const owner = encodeURIComponent(env.ABHILEKH_OWNER_PASSWORD);
    childEnv.ABHILEKH_TEST_TARGET = 'sa-isolation';
    childEnv.ABHILEKH_DB_NAME = SA_ISOLATION_DB;
    childEnv.MIGRATE_DATABASE_URL = `postgresql://abhilekh_owner:${owner}@${env.POSTGRES_HOST}:${env.POSTGRES_PORT}/${SA_ISOLATION_DB}`;
  }
  // Log retention (final verification, 2026-12-07): the complete, unfiltered output of every run is
  // also written to tools/test-stack/logs/<suite>-<timestamp>.log (git-ignored), synchronously, so a
  // native crash of a test process (for example the Node-on-Windows libuv abort) never loses it.
  const logDir = path.join(ROOT, 'tools', 'test-stack', 'logs');
  fs.mkdirSync(logDir, { recursive: true });
  const logFile = path.join(logDir, `${suiteName}-${new Date().toISOString().replace(/[:.]/g, '-')}.log`);
  const fd = fs.openSync(logFile, 'a');
  const record = (text) => fs.writeSync(fd, text);
  record(`# suite ${suiteName}; node ${process.version}; started ${new Date().toISOString()}
`);
  const exec = (args) => new Promise((resolve) => {
    const c = spawn(process.execPath, args, { cwd, env: childEnv, stdio: ['inherit', 'pipe', 'pipe'] });
    c.stdout.on('data', (d) => { record(d); process.stdout.write(d); });
    c.stderr.on('data', (d) => { record(d); process.stderr.write(d); });
    c.on('close', (code, signal) => {
      record(`
# ${path.basename(args[args.length - 1])}: exit code ${code}${signal ? `, signal ${signal}` : ''}
`);
      resolve(code ?? 1);
    });
  });
  const finish = (code) => { record(`# finished ${new Date().toISOString()}; exit ${code}
`); fs.closeSync(fd); out(`
Full log: ${path.relative(ROOT, logFile)}`); process.exit(code); };
  if (suite.pre) { const code = await exec(suite.pre); if (code !== 0) finish(code); }
  finish(await exec(suite.args));
}

// ---------------------------------------------------------------------------
const [cmd, ...rest] = process.argv.slice(2);
{
  switch (cmd) {
    case 'check': process.exit((await check(rest[0] ?? 'full')) ? 0 : 1); break;
    case 'up': await up(rest[0], rest); break;
    case 'status': { const r = docker([...COMPOSE, 'ps']); out(r.stdout.trim() || r.stderr.trim()); process.exit(r.status); }
    case 'stop': {
      requireConfirm(rest, 'stop');
      const r = docker([...COMPOSE, 'stop']);
      out(r.status === 0 ? 'Test containers stopped (volume and Keycloak container kept).' : r.stderr.trim());
      process.exit(r.status);
    }
    case 'reset-idp': await resetIdp(rest); break;
    case 'run': await run(rest[0]); break;
    case 'create-sa-isolation-db': await createSaIsolationDb(rest); break;
    default:
      out('usage: node tools/test-stack/test-stack.mjs check [db|full] | up db|full --confirm | status | stop --confirm | reset-idp --confirm | create-sa-isolation-db --confirm | run <suite>');
      process.exit(cmd ? 2 : 0);
  }
}
