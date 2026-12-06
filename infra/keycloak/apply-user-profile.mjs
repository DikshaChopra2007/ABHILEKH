// Applies infra/keycloak/user-profile.json to the LIVE realm `abhilekh`
// (AUTHORIZATION_DESIGN §2.1, §3). Needed because the realm file is imported
// on first start only (infra/README.md), so a running realm never sees edits.
//
// What the profile adds to Keycloak 26's default:
//   - attribute `abhilekh_user_id` (admin-only view/edit). Keycloak 26 silently
//     DROPS attributes the profile does not declare, and provisioning relies on
//     this one to find a user idempotently after a partial failure.
//   - username, email, first and last name: editable by administrators only
//     (Q-27 proposal: ABHILEKH owns the profile; users manage credentials/OTP).
//
// Usage (repository root, development stack running):
//   node infra/keycloak/apply-user-profile.mjs           apply, then verify
//   node infra/keycloak/apply-user-profile.mjs --check   verify only (exit 1 on mismatch)
//
// Authenticates as the Keycloak bootstrap admin from the git-ignored .env.
// Prints no credential or token.
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..', '..');
try { process.loadEnvFile(path.join(root, '.env')); } catch { /* explicit env (CI) */ }
const base = process.env.KEYCLOAK_URL ?? `http://127.0.0.1:${process.env.KEYCLOAK_PORT ?? 8080}`;
const want = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'user-profile.json'), 'utf8'));
const checkOnly = process.argv.includes('--check');

const { KC_BOOTSTRAP_ADMIN_USERNAME: user, KC_BOOTSTRAP_ADMIN_PASSWORD: pass } = process.env;
if (!user || !pass) { console.error('KC_BOOTSTRAP_ADMIN_USERNAME / KC_BOOTSTRAP_ADMIN_PASSWORD are not set'); process.exit(1); }

const tok = await fetch(`${base}/realms/master/protocol/openid-connect/token`, {
  method: 'POST', body: new URLSearchParams({ grant_type: 'password', client_id: 'admin-cli', username: user, password: pass }),
});
if (!tok.ok) { console.error(`admin login failed: HTTP ${tok.status}`); process.exit(1); }
const headers = { authorization: `Bearer ${(await tok.json()).access_token}`, 'content-type': 'application/json' };
const url = `${base}/admin/realms/abhilekh/users/profile`;

const summary = (p) => JSON.stringify(p.attributes.map((a) => [a.name, a.permissions, a.required ?? null]));
if (!checkOnly) {
  const put = await fetch(url, { method: 'PUT', headers, body: JSON.stringify(want) });
  if (!put.ok) { console.error(`update failed: HTTP ${put.status}`); process.exit(1); }
}
const live = await (await fetch(url, { headers })).json();
const ok = summary(live) === summary(want);
console.log(ok ? 'user profile: up to date' : 'user profile: DIFFERS from infra/keycloak/user-profile.json');
process.exitCode = ok ? 0 : 1; // not process.exit(): avoids a libuv assertion on Windows with open sockets
