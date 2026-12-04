'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { getConfig } = require('../src/config');
const s3 = require('../src/s3');

const cfg = getConfig();
if (!fs.existsSync(cfg.runFile)) throw new Error(`No run file — run "PROVIDER=${cfg.provider} npm run setup" first.`);
const run = JSON.parse(fs.readFileSync(cfg.runFile, 'utf8'));
const b = run.buckets;

const clients = {};
for (const id of Object.keys(cfg.identities)) clients[id] = s3.client(cfg, id);

/** Appends one observation (exact provider answers) for the report. Never contains secrets or content. */
function record(test, data) {
  const file = path.join(cfg.runtimeDir, `${cfg.provider}-observations.jsonl`);
  fs.appendFileSync(file, JSON.stringify({ at: new Date().toISOString(), run: run.runId, test, ...data }) + '\n');
}

const denied = (r) => !r.ok && (r.status === 403 || r.code === 'AccessDenied');

function docker(...args) {
  return execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

module.exports = { cfg, run, b, clients, record, denied, docker, ...s3 };

// Close keep-alive sockets so Jest exits cleanly.
if (typeof afterAll === 'function') afterAll(() => { for (const x of Object.values(clients)) x.destroy(); });
