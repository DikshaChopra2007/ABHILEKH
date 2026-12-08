// TEST-ONLY helpers for the ISOLATED TEST Keycloak (localhost:8081, realm
// abhilekh-test; PHASE_6_TEST_ISOLATION_DESIGN.md §7). Base URL and realm come
// from the verified issuer; every admin request is asserted to target only
// /admin/realms/abhilekh-test/ on the test Keycloak. Formerly: dev realm abhilekh.
// Helpers:
// a real browser-style login (Authorization Code + PKCE through the
// abhilekh-web client, exactly as the BFF will do it) and the few admin
// operations the tests need on the synthetic users they create.
//
// Passwords are random per test run, held in memory only, never printed.
// Admin calls use the backend's own service account (manage-users).
import { createHash, randomBytes } from 'node:crypto';
import { before } from 'node:test';
import { loadDevelopmentEnvFile } from '../../src/platform/config/load-env';
import { assertTestAdminUrl, TEST_ISSUER, TEST_KC_ORIGIN } from './test-environment';

loadDevelopmentEnvFile();
export const KC_ISSUER = TEST_ISSUER;
export const KC_BASE = TEST_KC_ORIGIN;
const KC_REALM = new URL(KC_ISSUER).pathname.split('/').pop()!; // abhilekh-test

// G-8 for Keycloak: before any test in the importing file, the discovery
// document must report exactly the test issuer, and the realm must be abhilekh-test.
before(async () => {
  const disc = (await (await fetch(`${KC_ISSUER}/.well-known/openid-configuration`)).json()) as { issuer?: string };
  const realm = (await (await fetch(KC_ISSUER)).json()) as { realm?: string };
  if (disc.issuer !== KC_ISSUER || realm.realm !== 'abhilekh-test') {
    throw new Error('TEST-STACK PREFLIGHT REFUSED: the Keycloak at localhost:8081 is not the test realm abhilekh-test');
  }
});

/** Every Keycloak Admin API URL used by the tests; asserted before each request. */
export function adminUrl(path: string): string {
  const url = `${KC_BASE}/admin/realms/${KC_REALM}${path}`;
  assertTestAdminUrl(url);
  return url;
}
const REDIRECT_URI = process.env.KC_WEB_REDIRECT_URI ?? 'http://localhost:3001/api/auth/callback';

export const randomPassword = () => `T-${randomBytes(18).toString('base64url')}!9a`;

async function adminToken(): Promise<string> {
  const res = await fetch(`${KC_ISSUER}/protocol/openid-connect/token`, {
    method: 'POST',
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: 'abhilekh-backend-admin', client_secret: process.env.KC_BACKEND_ADMIN_CLIENT_SECRET ?? '' }),
  });
  if (!res.ok) throw new Error(`admin token: HTTP ${res.status}`);
  return ((await res.json()) as { access_token: string }).access_token;
}

async function admin(method: string, path: string, body?: unknown): Promise<Response> {
  return fetch(adminUrl(path), {
    method, headers: { authorization: `Bearer ${await adminToken()}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
}

/** Raw admin request on the TEST realm only (adminUrl asserts it); for tests that inspect or change Keycloak state. */
export const kcAdmin = admin;

/** Sets a permanent password and clears required actions (test users only; production uses Q-16). */
export async function setTestPassword(kcUserId: string, password: string): Promise<void> {
  const r1 = await admin('PUT', `/users/${kcUserId}/reset-password`, { type: 'password', value: password, temporary: false });
  if (r1.status !== 204) throw new Error(`reset-password: HTTP ${r1.status}`);
  const r2 = await admin('PUT', `/users/${kcUserId}`, { requiredActions: [] });
  if (r2.status !== 204) throw new Error(`clear required actions: HTTP ${r2.status}`);
}

export async function getKcUser(kcUserId: string): Promise<{ id: string; username: string; enabled: boolean; firstName?: string; lastName?: string; requiredActions?: string[]; attributes?: Record<string, string[]> } | null> {
  const r = await admin('GET', `/users/${kcUserId}`);
  return r.status === 404 ? null : r.json() as never;
}

export async function kcUserSessions(kcUserId: string): Promise<Array<{ id: string }>> {
  return (await admin('GET', `/users/${kcUserId}/sessions`)).json() as never;
}

/** A Keycloak user that exists ONLY in Keycloak (never provisioned in ABHILEKH). */
export async function createKcOnlyUser(username: string, password: string): Promise<string> {
  const r = await admin('POST', '/users', { username, email: `${username}@example.test`, firstName: 'Kc', lastName: 'Only', enabled: true });
  if (r.status !== 201) throw new Error(`create user: HTTP ${r.status}`);
  const id = r.headers.get('location')!.split('/').pop()!;
  await setTestPassword(id, password);
  return id;
}

/** Removes a synthetic user this test run created. */
export async function deleteKcUser(kcUserId: string): Promise<void> {
  const r = await admin('DELETE', `/users/${kcUserId}`);
  if (r.status !== 204 && r.status !== 404) throw new Error(`delete user: HTTP ${r.status}`);
}

class CookieJar {
  private readonly cookies = new Map<string, string>();
  store(res: Response): void {
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      this.cookies.set(pair.slice(0, i).trim(), pair.slice(i + 1));
    }
  }
  header(): string { return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '); }
}

export interface Tokens { access_token: string; refresh_token: string; id_token: string }

/** Authorization Code + PKCE login with username and password, through the real Keycloak login form. */
export async function login(username: string, password: string): Promise<Tokens> {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const state = randomBytes(12).toString('hex');
  const jar = new CookieJar();
  const auth = new URL(`${KC_ISSUER}/protocol/openid-connect/auth`);
  auth.search = new URLSearchParams({
    client_id: 'abhilekh-web', response_type: 'code', scope: 'openid', redirect_uri: REDIRECT_URI,
    state, nonce: randomBytes(12).toString('hex'), code_challenge: challenge, code_challenge_method: 'S256',
  }).toString();

  const page = await fetch(auth, { redirect: 'manual' });
  jar.store(page);
  const html = await page.text();
  const action = /<form[^>]*id="kc-form-login"[^>]*action="([^"]+)"/.exec(html)?.[1];
  if (!action) throw new Error(`login form not found (HTTP ${page.status})`);

  const submit = await fetch(action.replace(/&amp;/g, '&'), {
    method: 'POST', redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: jar.header() },
    body: new URLSearchParams({ username, password, credentialId: '' }),
  });
  const location = submit.headers.get('location');
  if (submit.status !== 302 || !location?.startsWith(REDIRECT_URI)) throw new Error(`login failed (HTTP ${submit.status})`);
  const cb = new URL(location);
  if (cb.searchParams.get('state') !== state) throw new Error('state mismatch');

  const tok = await fetch(`${KC_ISSUER}/protocol/openid-connect/token`, {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'authorization_code', code: cb.searchParams.get('code')!, redirect_uri: REDIRECT_URI,
      client_id: 'abhilekh-web', client_secret: process.env.KC_WEB_CLIENT_SECRET ?? '', code_verifier: verifier,
    }),
  });
  if (!tok.ok) throw new Error(`token exchange: HTTP ${tok.status}`);
  return tok.json() as Promise<Tokens>;
}

/** Uses a refresh token; returns the HTTP status (400 once the session is gone). */
export async function refreshStatus(refreshToken: string): Promise<number> {
  const r = await fetch(`${KC_ISSUER}/protocol/openid-connect/token`, {
    method: 'POST',
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: 'abhilekh-web', client_secret: process.env.KC_WEB_CLIENT_SECRET ?? '' }),
  });
  await r.arrayBuffer();
  return r.status;
}

export const claims = (jwt: string): Record<string, unknown> => JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString('utf8'));
