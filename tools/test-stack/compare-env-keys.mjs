#!/usr/bin/env node
// OPTIONAL, PRODUCT-OWNER-RUN tool (PHASE_6_TEST_ISOLATION_DESIGN.md §6.4 L-2).
// Reports whether any secret in .env.test equals its counterpart in .env.
// Prints KEY NAMES ONLY, never a value. Not part of any test process, and not
// run by Claude (it reads the real .env).
//
//   node tools/test-stack/compare-env-keys.mjs
import fs from 'node:fs';
import path from 'node:path';
import { parseEnv } from 'node:util';

const root = path.resolve(import.meta.dirname, '..', '..');
const read = (f) => parseEnv(fs.readFileSync(path.join(root, f), 'utf8'));
const dev = read('.env');
const test = read('.env.test');

// Test key -> the development keys it must differ from.
const PAIRS = {
  ABHILEKH_OWNER_PASSWORD: ['ABHILEKH_OWNER_PASSWORD'],
  ABHILEKH_APP_PASSWORD: ['ABHILEKH_APP_PASSWORD'],
  KC_WEB_CLIENT_SECRET: ['KC_WEB_CLIENT_SECRET'],
  KC_BACKEND_ADMIN_CLIENT_SECRET: ['KC_BACKEND_ADMIN_CLIENT_SECRET'],
  TEST_POSTGRES_SUPERUSER_PASSWORD: ['POSTGRES_PASSWORD'],
  TEST_KC_BOOTSTRAP_ADMIN_PASSWORD: ['KC_BOOTSTRAP_ADMIN_PASSWORD'],
};

const devSecrets = Object.entries(dev).filter(([k, v]) => v && /PASSWORD|SECRET|_KEY$/.test(k));
const equal = [];
for (const [tk, dks] of Object.entries(PAIRS)) {
  const tv = test[tk];
  if (!tv) continue;
  for (const dk of dks) if (dev[dk] && dev[dk] === tv) equal.push(`${tk} = .env ${dk}`);
  // Also any other development secret with the same value.
  for (const [dk, dv] of devSecrets) if (!dks.includes(dk) && dv === tv) equal.push(`${tk} = .env ${dk}`);
}

if (equal.length) {
  console.log('NOT all different. Regenerate these .env.test values:');
  for (const e of equal) console.log(`  - ${e}`);
  process.exit(1);
}
console.log('All compared .env.test secrets differ from .env (no values printed).');
