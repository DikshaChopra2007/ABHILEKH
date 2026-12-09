'use strict';
// V1 infrastructure integration checks (T-INT-01..12) against the running
// main Compose stack:  docker compose --profile scan --profile storage up -d
//
// Uses synthetic data only. Database writes go to abhilekh_test (never to the
// development database). Containers are only stopped/started/restarted
// (reversible); no volume or data is removed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const pg = require('pg');
const {
  S3Client, PutObjectCommand, GetObjectCommand, CopyObjectCommand, DeleteObjectCommand,
  HeadObjectCommand, GetObjectRetentionCommand,
} = require('@aws-sdk/client-s3');
const { scanUpload, configFromEnv } = require('../../scan-conformance/src/scan-policy');
const fx = require('../../scan-conformance/src/fixtures');

const REPO = path.resolve(__dirname, '..', '..', '..');
process.loadEnvFile(path.join(REPO, '.env'));
const env = process.env;
const RESULTS = [];
const note = (id, data) => RESULTS.push({ id, ...data });
test.after(() => {
  const dir = path.join(__dirname, '..', '.runtime');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'integration-results.json'), JSON.stringify({ at: new Date().toISOString(), results: RESULTS }, null, 2));
});

const C = { postgres: 'abhilekh-postgres-1', keycloak: 'abhilekh-keycloak-1', objectstore: 'abhilekh-objectstore-1', clamav: 'abhilekh-clamav-1' };
const docker = (...a) => execFileSync('docker', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, MSYS_NO_PATHCONV: '1' } }).trim();
const health = (c) => docker('inspect', '-f', '{{.State.Health.Status}}', c);
async function waitHealthy(c, limitMs = 300000) {
  const t0 = Date.now();
  while (health(c) !== 'healthy') {
    if (Date.now() - t0 > limitMs) throw new Error(`${c} not healthy after ${limitMs} ms`);
    await new Promise((r) => setTimeout(r, 2000));
  }
  return Date.now() - t0;
}

const s3 = (who) => new S3Client({
  endpoint: `http://127.0.0.1:${env.OBJECTSTORE_PORT || 9000}`, region: 'us-east-1', forcePathStyle: true, maxAttempts: 1,
  requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED',
  credentials: { accessKeyId: env[`OBJECTSTORE_${who}_ACCESS_KEY`], secretAccessKey: env[`OBJECTSTORE_${who}_SECRET_KEY`] },
});
const app = s3('APP');
const BUCKET = { staging: 'abhilekh-staging', evidence: 'abhilekh-evidence' };
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');
const db = (role, database = 'abhilekh_test') => new pg.Pool({
  host: '127.0.0.1', port: Number(env.POSTGRES_PORT || 5432), database, max: 2,
  user: role === 'app' ? 'abhilekh_app' : 'abhilekh_owner',
  password: role === 'app' ? env.ABHILEKH_APP_PASSWORD : env.ABHILEKH_OWNER_PASSWORD,
});
const scanCfg = configFromEnv({ ...env, SCAN_MODE: 'required' });
const uuid = () => crypto.randomUUID();

/**
 * The upload pipeline the backend will implement (DOCUMENT_STORAGE_DESIGN §4),
 * reduced to infrastructure calls: stage -> read back -> scan -> promote or
 * delete -> audit. Returns what happened at each step.
 */
async function uploadPipeline(content, filename, auditDb) {
  const stagingKey = `uploads/${uuid()}`;
  await app.send(new PutObjectCommand({ Bucket: BUCKET.staging, Key: stagingKey, Body: content }));
  const staged = Buffer.from(await (await app.send(new GetObjectCommand({ Bucket: BUCKET.staging, Key: stagingKey }))).Body.transformToByteArray());
  assert.equal(sha256(staged), sha256(content), 'staging round trip');
  const verdict = await scanUpload(staged, scanCfg, { filename });
  let evidence = null;
  if (verdict.outcome === 'ACCEPT' || verdict.outcome === 'ACCEPT_NO_PREVIEW') {
    const key = `v1/cases/${uuid()}/documents/${uuid()}/versions/${uuid()}`;
    const copy = await app.send(new CopyObjectCommand({
      Bucket: BUCKET.evidence, Key: key, CopySource: `${BUCKET.staging}/${stagingKey}`,
      MetadataDirective: 'REPLACE', Metadata: { sha256: sha256(content), preview: verdict.outcome === 'ACCEPT' ? 'allowed' : 'blocked' },
    }));
    evidence = { key, versionId: copy.VersionId };
  }
  await app.send(new DeleteObjectCommand({ Bucket: BUCKET.staging, Key: stagingKey }));
  const outcome = evidence ? 'SUCCESS' : (verdict.outcome === 'REJECT_UNAVAILABLE' ? 'FAILURE' : 'DENIED');
  await auditDb.query(
    `insert into audit_events (actor_type, action, outcome, reason_code, resource_type, resource_id, metadata)
     values ('SYSTEM', 'document.upload', $1, $2, 'DOCUMENT', $3, $4)`,
    [outcome, verdict.reasons[0] || null, evidence ? evidence.key.split('/')[4] : 'none', { scan: verdict.outcome, macro: verdict.macro.present }],
  );
  const stagingGone = (await app.send(new HeadObjectCommand({ Bucket: BUCKET.staging, Key: stagingKey })).then(() => false, (e) => e.$metadata?.httpStatusCode === 404));
  return { verdict, evidence, stagingGone, auditOutcome: outcome };
}

const auditDb = db('app');
// Idle pooled connections die when PostgreSQL restarts; the pool replaces them.
auditDb.on('error', () => {});

/** Real readiness (Docker's health status lags right after a restart). */
async function waitUntil(label, probe, limitMs = 300000) {
  const t0 = Date.now();
  for (;;) {
    try { if (await probe()) return Date.now() - t0; } catch { /* not ready yet */ }
    if (Date.now() - t0 > limitMs) throw new Error(`${label} not ready after ${limitMs} ms`);
    await new Promise((r) => setTimeout(r, 1000));
  }
}
const pgReady = () => waitUntil('postgres', async () => { const p = db('app'); try { await p.query('select 1'); return true; } finally { await p.end(); } });
const kcReady = () => waitUntil('keycloak', async () => (await fetch(`http://localhost:${env.KEYCLOAK_PORT || 8080}/realms/abhilekh/.well-known/openid-configuration`)).ok);
test.after(async () => { await auditDb.end(); app.destroy(); });

test('T-INT-01 all four services are running and healthy', () => {
  const status = Object.fromEntries(Object.entries(C).map(([k, c]) => [k, health(c)]));
  note('T-INT-01', { status });
  assert.deepEqual(status, { postgres: 'healthy', keycloak: 'healthy', objectstore: 'healthy', clamav: 'healthy' });
});

test('T-INT-02 networks: data-tier services are only on "data"; services reach each other by name', () => {
  const nets = Object.fromEntries(Object.entries(C).map(([k, c]) => [k, Object.keys(JSON.parse(docker('inspect', '-f', '{{json .NetworkSettings.Networks}}', c))).sort()]));
  note('T-INT-02', { nets });
  assert.deepEqual(nets.postgres, ['abhilekh_data']);
  assert.deepEqual(nets.objectstore, ['abhilekh_data']);
  assert.deepEqual(nets.clamav, ['abhilekh_data']);
  assert.deepEqual(nets.keycloak, ['abhilekh_app', 'abhilekh_data']);
  // From the keycloak container (bash /dev/tcp): every data-tier service by its service name.
  for (const [host, port] of [['postgres', 5432], ['objectstore', 8333], ['clamav', 3310]]) {
    docker('exec', C.keycloak, 'bash', '-c', `exec 3<>/dev/tcp/${host}/${port}`);
  }
  // ClamAV answers PING over the internal network.
  const pong = docker('exec', C.keycloak, 'bash', '-c', 'exec 3<>/dev/tcp/clamav/3310; printf "zPING\\0" >&3; head -c 4 <&3');
  assert.equal(pong, 'PONG');
});

test('T-INT-03 every published port is bound to 127.0.0.1 only', () => {
  const bindings = {};
  for (const [k, c] of Object.entries(C)) bindings[k] = docker('port', c).split('\n').filter(Boolean);
  note('T-INT-03', { bindings });
  for (const lines of Object.values(bindings)) for (const l of lines) assert.match(l, /-> 127\.0\.0\.1:\d+$/, l);
  assert.equal(bindings.keycloak.length, 1, 'Keycloak management port 9000 is not published');
});

test('T-INT-04 Keycloak: OIDC discovery, client-credentials token, signing keys', async () => {
  const base = `http://localhost:${env.KEYCLOAK_PORT || 8080}/realms/abhilekh`;
  const disc = await (await fetch(`${base}/.well-known/openid-configuration`)).json();
  assert.equal(disc.issuer, base);
  const tok = await fetch(disc.token_endpoint, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: 'abhilekh-backend-admin', client_secret: env.KC_BACKEND_ADMIN_CLIENT_SECRET }),
  });
  assert.equal(tok.status, 200);
  const { access_token: at } = await tok.json();
  const header = JSON.parse(Buffer.from(at.split('.')[0], 'base64url'));
  const jwks = await (await fetch(disc.jwks_uri)).json();
  assert.ok(jwks.keys.some((k) => k.kid === header.kid && k.alg === 'RS256'), 'token signed by a published RS256 key');
  const bad = await fetch(disc.token_endpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'client_credentials', client_id: 'abhilekh-backend-admin', client_secret: 'wrong' }) });
  assert.equal(bad.status, 401);
});

test('T-INT-05 clean upload: staged, scanned, promoted under GOVERNANCE lock, audited; app cannot delete it', async () => {
  const content = fx.clean(256 * 1024);
  const r = await uploadPipeline(content, 'report.pdf', auditDb);
  note('T-INT-05', { outcome: r.verdict.outcome, stagingGone: r.stagingGone });
  assert.equal(r.verdict.outcome, 'ACCEPT');
  assert.ok(r.evidence && r.stagingGone);
  const ret = await s3('BACKUP').send(new GetObjectRetentionCommand({ Bucket: BUCKET.evidence, Key: r.evidence.key, VersionId: r.evidence.versionId }));
  assert.equal(ret.Retention.Mode, 'GOVERNANCE');
  const got = await app.send(new GetObjectCommand({ Bucket: BUCKET.evidence, Key: r.evidence.key, VersionId: r.evidence.versionId }));
  assert.equal(sha256(Buffer.from(await got.Body.transformToByteArray())), sha256(content));
  assert.equal(got.Metadata.preview, 'allowed');
  await assert.rejects(app.send(new DeleteObjectCommand({ Bucket: BUCKET.evidence, Key: r.evidence.key, VersionId: r.evidence.versionId })), (e) => e.$metadata.httpStatusCode === 403);
});

test('T-INT-06 EICAR upload: rejected, removed from staging, never reaches evidence, audited as DENIED', async () => {
  const before = (await auditDb.query(`select count(*)::int n from audit_events where reason_code = 'MALWARE_DETECTED'`)).rows[0].n;
  const r = await uploadPipeline(fx.eicar(), 'invoice.pdf', auditDb);
  assert.equal(r.verdict.outcome, 'REJECT_MALWARE');
  assert.equal(r.evidence, null);
  assert.equal(r.stagingGone, true);
  const after = (await auditDb.query(`select count(*)::int n from audit_events where reason_code = 'MALWARE_DETECTED' and outcome = 'DENIED'`)).rows[0].n;
  assert.equal(after, before + 1);
});

test('T-INT-07 macro document: kept, flagged preview=blocked, not treated as malware', async () => {
  const r = await uploadPipeline(fx.docx({ macro: true }), 'minutes.docx', auditDb);
  assert.equal(r.verdict.outcome, 'ACCEPT_NO_PREVIEW');
  const head = await app.send(new HeadObjectCommand({ Bucket: BUCKET.evidence, Key: r.evidence.key, VersionId: r.evidence.versionId }));
  assert.equal(head.Metadata.preview, 'blocked');
});

test('T-INT-08 ClamAV unavailable: upload fails closed (nothing promoted, staging cleaned), then recovers', async () => {
  docker('stop', C.clamav);
  try {
    const r = await uploadPipeline(fx.clean(), 'a.pdf', auditDb);
    note('T-INT-08', { outcome: r.verdict.outcome, reasons: r.verdict.reasons });
    assert.equal(r.verdict.outcome, 'REJECT_UNAVAILABLE');
    assert.equal(r.evidence, null);
    assert.equal(r.stagingGone, true);
  } finally {
    docker('start', C.clamav);
  }
  const ms = await waitHealthy(C.clamav);
  note('T-INT-08', { clamavHealthyAfterMs: ms });
  assert.equal((await uploadPipeline(fx.clean(), 'a.pdf', auditDb)).verdict.outcome, 'ACCEPT');
});

test('T-INT-09 object store unavailable: upload errors (no false success), then recovers with data intact', async () => {
  const keep = await uploadPipeline(fx.clean(), 'keep.pdf', auditDb);
  docker('stop', C.objectstore);
  try {
    await assert.rejects(uploadPipeline(fx.clean(), 'b.pdf', auditDb));
  } finally {
    docker('start', C.objectstore);
  }
  note('T-INT-09', { objectstoreHealthyAfterMs: await waitHealthy(C.objectstore) });
  // Reads can fail briefly while the volume topology loads (see evaluation): retry for up to 60 s.
  let got; const t0 = Date.now();
  for (;;) {
    try { got = await app.send(new GetObjectCommand({ Bucket: BUCKET.evidence, Key: keep.evidence.key, VersionId: keep.evidence.versionId })); break; } catch (e) {
      if (Date.now() - t0 > 60000) throw e;
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  note('T-INT-09', { firstReadAfterStartMs: Date.now() - t0 });
  assert.ok(Buffer.from(await got.Body.transformToByteArray()).length > 0);
});

test('T-INT-10 restarts: PostgreSQL, Keycloak and ClamAV data survive (counts and definitions unchanged)', async () => {
  const kcCount = () => docker('exec', '-e', 'PGPASSWORD', C.postgres, 'sh', '-c',
    'PGPASSWORD=$POSTGRES_PASSWORD psql -U postgres -d keycloak -At -c "select (select count(*) from realm)||\'|\'||(select count(*) from user_entity)||\'|\'||(select count(*) from client)||\'|\'||(select count(*) from keycloak_role)"');
  const auditCount = async () => (await auditDb.query('select count(*)::int n, max(id)::text m from audit_events')).rows[0];
  const clamVersion = () => docker('exec', C.clamav, 'sh', '-c', 'printf "zVERSION\\0" | nc 127.0.0.1 3310').replace(/\0/g, '');
  const before = { kc: kcCount(), audit: await auditCount(), clam: clamVersion() };
  docker('restart', C.postgres);
  const pgMs = await pgReady();
  docker('restart', C.keycloak);
  docker('restart', C.clamav);
  const kcMs = await kcReady();
  const clamMs = await waitUntil('clamav', () => /Clamd is up/.test(docker('exec', C.clamav, 'clamdcheck.sh')));
  note('T-INT-10', { postgresReadyMs: pgMs, keycloakReadyMs: kcMs, clamavReadyMs: clamMs });
  const fresh = db('app');
  const after = { kc: kcCount(), audit: (await fresh.query('select count(*)::int n, max(id)::text m from audit_events')).rows[0], clam: clamVersion() };
  await fresh.end();
  note('T-INT-10', { before, after });
  assert.deepEqual(after, before);
});

test('T-INT-11 the development database has exactly the repository migrations applied, and no other tables', async () => {
  // Expected migrations = the directories in database/prisma/migrations (each applied once, finished, not rolled back).
  const migDir = path.join(REPO, 'database', 'prisma', 'migrations');
  const expected = fs.readdirSync(migDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
  const owner = db('owner', 'abhilekh');
  const { rows } = await owner.query(`select migration_name, finished_at is not null as done, rolled_back_at is null as not_rolled_back from _prisma_migrations order by migration_name`);
  const tables = (await owner.query(`select tablename from pg_tables where schemaname='public' order by 1`)).rows.map((r) => r.tablename);
  await owner.end();
  assert.deepEqual(rows, expected.map((m) => ({ migration_name: m, done: true, not_rolled_back: true })));
  // Explicit list: a table that no migration declares is a failure, and so is a missing one.
  // Phase 4: audit_events. Phase 5: users, auth_sessions. Phase 6: departments, department_memberships,
  // department_membership_history, roles, user_role_assignments. Phase 7 (20261209000000_cases):
  // case_categories, cases, case_reference_sequences, case_members, case_events.
  // Order: pg_tables.tablename is of type "name", which always sorts with the "C" collation (byte order).
  assert.deepEqual(tables, [
    '_prisma_migrations', 'audit_events', 'auth_sessions',
    'case_categories', 'case_events', 'case_members', 'case_reference_sequences', 'cases',
    'department_membership_history', 'department_memberships', 'departments',
    'roles', 'user_role_assignments', 'users',
  ]);
});

test('T-INT-12 no secret value from .env or .env.eval appears in any file Git would commit', () => {
  const secrets = [];
  for (const f of [path.join(REPO, '.env'), path.join(REPO, 'tools', 'storage-conformance', '.env.eval')]) {
    if (!fs.existsSync(f)) continue;
    for (const line of fs.readFileSync(f, 'utf8').split(/\r?\n/)) {
      const i = line.indexOf('=');
      if (i < 0 || line.startsWith('#')) continue;
      const v = line.slice(i + 1).trim();
      if (v.length >= 12 && !/^https?:/.test(v) && v !== 'CHANGE_ME') secrets.push(v);
    }
  }
  assert.ok(secrets.length >= 20, 'secrets were loaded');
  // Tracked files plus untracked files that are NOT ignored (= what `git add -A` would stage).
  const files = execFileSync('git', ['-C', REPO, 'ls-files', '--cached', '--others', '--exclude-standard'], { encoding: 'utf8' }).split('\n').filter(Boolean);
  const leaks = [];
  for (const f of files) {
    const p = path.join(REPO, f);
    if (!fs.existsSync(p) || fs.statSync(p).size > 5 * 1024 * 1024) continue;
    const text = fs.readFileSync(p, 'latin1');
    if (secrets.some((s) => text.includes(s))) leaks.push(f);
  }
  note('T-INT-12', { filesChecked: files.length, secretsChecked: secrets.length, leaks });
  assert.deepEqual(leaks, []);
  for (const ignored of ['.env', 'tools/storage-conformance/.env.eval']) {
    execFileSync('git', ['-C', REPO, 'check-ignore', '-q', ignored]); // throws if NOT ignored
  }
});
