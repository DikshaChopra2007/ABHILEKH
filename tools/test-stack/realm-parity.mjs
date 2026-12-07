#!/usr/bin/env node
// Realm parity check (PHASE_6_TEST_ISOLATION_DESIGN.md §2.3).
// Fails on ANY difference between infra/keycloak/realm-abhilekh-test.json and
// infra/keycloak/realm-abhilekh.json other than the realm name and display
// name. Secrets and URLs are ${...} placeholders in both files, substituted by
// each Keycloak from its own environment, so they must be identical text here.
// Reads only the two realm files; no network, no secrets.
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';

const dir = path.resolve(import.meta.dirname, '..', '..', 'infra', 'keycloak');
const dev = JSON.parse(fs.readFileSync(path.join(dir, 'realm-abhilekh.json'), 'utf8'));
const test = JSON.parse(fs.readFileSync(path.join(dir, 'realm-abhilekh-test.json'), 'utf8'));

const problems = [];
if (test.realm !== 'abhilekh-test') problems.push(`test realm name is "${test.realm}", expected "abhilekh-test"`);
if (dev.realm !== 'abhilekh') problems.push(`dev realm name is "${dev.realm}", expected "abhilekh"`);

const strip = ({ realm: _r, displayName: _d, ...rest }) => rest;
const a = strip(dev);
const b = strip(test);

function diff(x, y, at) {
  if (isDeepStrictEqual(x, y)) return;
  if (x && y && typeof x === 'object' && typeof y === 'object' && Array.isArray(x) === Array.isArray(y)) {
    for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) diff(x[k], y[k], `${at}${Array.isArray(x) ? `[${k}]` : `.${k}`}`);
    return;
  }
  problems.push(`differs at ${at || '(root)'}`);
}
diff(a, b, '');

// No user other than the backend-admin service account (no human users).
const humans = (test.users ?? []).filter((u) => !u.serviceAccountClientId);
if (humans.length) problems.push(`test realm contains ${humans.length} non-service-account user(s)`);

if (problems.length) {
  console.log('Realm parity: FAIL');
  for (const p of problems) console.log(`  - ${p}`);
  process.exit(1);
}
console.log('Realm parity: PASS (only realm name and display name differ; secrets and URLs are placeholders in both; no human users)');
