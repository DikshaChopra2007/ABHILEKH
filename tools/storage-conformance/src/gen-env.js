'use strict';
// Generates .env.eval with random, evaluation-only credentials.
// The file is git-ignored (root .gitignore: ".env.*"). Values are never printed.
// Idempotent: existing values are kept; only missing keys are appended.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const target = path.join(__dirname, '..', '.env.eval');
const existing = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : '';
const have = new Set(existing.split(/\r?\n/).map((l) => l.split('=')[0]));

const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const key = (n) => Array.from(crypto.randomBytes(n), (b) => ALNUM[b % ALNUM.length]).join('');
const secret = () => crypto.randomBytes(30).toString('base64url');

const wanted = [];
for (const prefix of ['SW', 'RF']) {
  const admin = prefix === 'SW' ? 'ADMIN' : 'ROOT';
  // OPSNB = ops WITHOUT s3:BypassGovernanceRetention (proves the bypass permission is enforced).
  for (const id of [admin, 'APP', 'OPS', 'OPSNB', 'BACKUP']) {
    wanted.push([`${prefix}_${id}_ACCESS_KEY`, key(20)], [`${prefix}_${id}_SECRET_KEY`, secret()]);
  }
}

const add = wanted.filter(([k]) => !have.has(k)).map(([k, v]) => `${k}=${v}`);
if (add.length === 0) {
  console.log('.env.eval is complete — nothing to add.');
  process.exit(0);
}
const header = existing ? '' : '# Q-06 evaluation credentials (generated; git-ignored; disposable).\n';
fs.writeFileSync(target, existing + header + add.join('\n') + '\n', { encoding: 'utf8', mode: 0o600 });
console.log(existing ? 'Appended' : 'Created .env.eval with', add.length, 'values.');
