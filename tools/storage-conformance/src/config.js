'use strict';
// Shared configuration for the conformance suite. Select the provider with
// PROVIDER=seaweedfs|rustfs. Secrets come from .env.eval (never logged).
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const RUNTIME = path.join(ROOT, '.runtime');

function loadEnvFile(file = path.join(ROOT, '.env.eval')) {
  if (!fs.existsSync(file)) throw new Error(`Missing ${path.basename(file)} (evaluation: run "npm run gen-env"; dev: copy .env.example to .env)`);
  const env = {};
  for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const i = line.indexOf('=');
    env[line.slice(0, i)] = line.slice(i + 1);
  }
  return env;
}

const PROVIDERS = {
  // The PROVISIONAL development object store of the main Compose stack
  // (docker compose --profile storage). Credentials come from the root .env.
  dev: {
    adapter: 'seaweedfs',
    envFile: path.join(ROOT, '..', '..', '.env'),
    prefix: 'OBJECTSTORE',
    adminName: 'ADMIN',
    endpoint: `http://127.0.0.1:${process.env.OBJECTSTORE_PORT || 9000}`,
    container: 'abhilekh-objectstore-1',
    fixedBuckets: { staging: 'abhilekh-staging', evidence: 'abhilekh-evidence' },
  },
  seaweedfs: {
    prefix: 'SW',
    adminName: 'ADMIN',
    endpoint: 'http://127.0.0.1:19000',
    restoreEndpoint: 'http://127.0.0.1:19001',
    container: 'abhilekh-eval-seaweedfs',
    restoreContainer: 'abhilekh-eval-seaweedfs-restore',
    composeFile: path.join(ROOT, 'compose', 'seaweedfs.yml'),
  },
  rustfs: {
    prefix: 'RF',
    adminName: 'ROOT',
    endpoint: 'http://127.0.0.1:19100',
    restoreEndpoint: 'http://127.0.0.1:19101',
    container: 'abhilekh-eval-rustfs',
    restoreContainer: 'abhilekh-eval-rustfs-restore',
    composeFile: path.join(ROOT, 'compose', 'rustfs.yml'),
  },
};

function getConfig() {
  const name = process.env.PROVIDER;
  const p = PROVIDERS[name];
  if (!p) throw new Error('Set PROVIDER=seaweedfs, rustfs or dev');
  const env = loadEnvFile(p.envFile);
  const cred = (id) => ({
    accessKeyId: env[`${p.prefix}_${id}_ACCESS_KEY`],
    secretAccessKey: env[`${p.prefix}_${id}_SECRET_KEY`],
  });
  return {
    provider: name,
    ...p,
    region: 'us-east-1',
    identities: {
      admin: cred(p.adminName),
      app: cred('APP'),
      ops: cred('OPS'),
      ...(name === 'dev' ? {} : { opsnb: cred('OPSNB') }),
      backup: cred('BACKUP'),
    },
    runtimeDir: RUNTIME,
    runFile: path.join(RUNTIME, `${name}-run.json`),
  };
}

/** Bucket names for one suite run (fresh buckets per run: locked objects cannot be cleaned up). */
function bucketsFor(runId) {
  return {
    staging: `abk-${runId}-staging`,
    evidence: `abk-${runId}-evidence`,
    other: `abk-${runId}-other`,
  };
}

module.exports = { getConfig, bucketsFor, ROOT, RUNTIME };
