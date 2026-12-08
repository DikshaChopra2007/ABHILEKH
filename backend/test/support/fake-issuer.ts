// TEST-ONLY OIDC issuer on loopback: discovery + JWKS for a locally generated
// RSA key, and a token factory. It lets the tests forge every kind of bad
// token (expired, wrongly signed, wrong audience, alg none, HS256 key
// confusion, …) deterministically, which the real Keycloak cannot produce.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { exportJWK, generateKeyPair, SignJWT, type CryptoKey, type JWK, type JWTPayload } from 'jose';

/** TEST-ONLY in-memory Keycloak Admin REST API (the subset KeycloakAdminClient uses). */
export interface FakeKeycloakUser { id: string; username: string; email?: string; enabled: boolean; attributes: Record<string, string[]>; requiredActions: string[] }
export interface FakeKeycloakAdmin {
  users: Map<string, FakeKeycloakUser>;
  /** Execute-actions emails "sent" (user id, actions). */
  emails: Array<{ userId: string; actions: string[] }>;
  logouts: string[];
  /** false: execute-actions-email answers 500 "Failed to send…" (no SMTP). */
  smtp: boolean;
  /** true: every admin call answers 503. */
  down: boolean;
  /**
   * Off by default: the issuer then has NO admin API (token endpoint and admin routes 404),
   * the Phase 5 behaviour some tests rely on (B-AUTH-09). Tests that need it opt in.
   */
  enabled: boolean;
}

export interface FakeIssuer {
  /** The fake Keycloak admin API on the same origin (admin URL is derived from the issuer). */
  kc: FakeKeycloakAdmin;
  issuer: string;
  /** A valid access token for `sub`, with overridable claims and header. */
  token(claims?: Partial<JWTPayload> & Record<string, unknown>, opts?: { kid?: string; key?: CryptoKey; alg?: string; typHeader?: string }): Promise<string>;
  /** A second key pair that is NOT in the JWKS (for "incorrectly signed" tokens). */
  foreignKey: CryptoKey;
  publicJwk: JWK;
  jwksRequests: () => number;
  /** Makes the JWKS endpoint answer 503 (identity provider down). */
  setJwksDown(down: boolean): void;
  close(): Promise<void>;
}

export async function startFakeIssuer(): Promise<FakeIssuer> {
  const { publicKey, privateKey } = await generateKeyPair('RS256', { extractable: true });
  const foreign = await generateKeyPair('RS256');
  const publicJwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
  let jwksCount = 0;
  let jwksDown = false;
  let issuer = '';

  const kc: FakeKeycloakAdmin = { users: new Map(), emails: [], logouts: [], smtp: false, down: false, enabled: false };
  const json = (res: http.ServerResponse, status: number, body?: unknown) => {
    res.writeHead(status, body !== undefined ? { 'content-type': 'application/json' } : {}).end(body !== undefined ? JSON.stringify(body) : undefined);
  };
  const readBody = (req: http.IncomingMessage) => new Promise<unknown>((r) => {
    let b = '';
    req.on('data', (c) => { b += c; });
    req.on('end', () => { try { r(b ? JSON.parse(b) : undefined); } catch { r(undefined); } });
  });
  const taken = (field: 'username' | 'email', v: string | undefined, except?: string) =>
    v !== undefined && [...kc.users.values()].some((u) => u.id !== except && u[field]?.toLowerCase() === v.toLowerCase());
  async function admin(req: http.IncomingMessage, res: http.ServerResponse, path: string): Promise<void> {
    if (kc.down) return json(res, 503);
    if (req.headers.authorization !== 'Bearer fake-admin-token') return json(res, 401);
    const url = new URL(path, 'http://x');
    const seg = url.pathname.split('/').filter(Boolean); // users, <id>, <sub>
    if (req.method === 'POST' && seg.length === 1 && seg[0] === 'users') {
      const b = (await readBody(req)) as Partial<FakeKeycloakUser> & { username: string };
      if (taken('username', b.username) || taken('email', b.email)) return json(res, 409, { errorMessage: 'User exists' });
      const id = randomUUID();
      kc.users.set(id, { id, username: b.username, email: b.email?.toLowerCase(), enabled: b.enabled ?? true, attributes: b.attributes ?? {}, requiredActions: b.requiredActions ?? [] });
      res.writeHead(201, { location: `${issuer.replace('/realms/', '/admin/realms/')}/users/${id}` }).end();
      return;
    }
    if (req.method === 'GET' && seg.length === 1 && seg[0] === 'users') {
      const m = /^abhilekh_user_id:(.+)$/.exec(url.searchParams.get('q') ?? '');
      return json(res, 200, [...kc.users.values()].filter((u) => m && u.attributes.abhilekh_user_id?.[0] === m[1]));
    }
    if (seg[0] === 'sessions' && req.method === 'DELETE') return json(res, 204);
    const u = seg[0] === 'users' ? kc.users.get(seg[1]) : undefined;
    if (!u) return json(res, 404);
    if (req.method === 'PUT' && seg.length === 2) {
      const b = (await readBody(req)) as Partial<FakeKeycloakUser>;
      if (b.email !== undefined && taken('email', b.email, u.id)) return json(res, 409, { errorMessage: 'email exists' });
      if (b.enabled !== undefined) u.enabled = b.enabled;
      if (b.email !== undefined) u.email = b.email.toLowerCase();
      return json(res, 204);
    }
    if (req.method === 'POST' && seg[2] === 'logout') { kc.logouts.push(u.id); return json(res, 204); }
    if (req.method === 'PUT' && seg[2] === 'execute-actions-email') {
      // Answers as Keycloak 26.8.2 does (characterised on the test realm, 2026-12-07).
      if (!u.email) return json(res, 400, { errorMessage: 'User email missing' });
      if (!u.enabled) return json(res, 400, { errorMessage: 'User is disabled' });
      if (!kc.smtp) return json(res, 500, { errorMessage: "Failed to send execute actions email: Invalid sender address 'null'" });
      kc.emails.push({ userId: u.id, actions: (await readBody(req)) as string[] });
      return json(res, 204);
    }
    return json(res, 404);
  }

  const server = http.createServer((req, res) => {
    const adminPrefix = issuer ? new URL(issuer.replace('/realms/', '/admin/realms/')).pathname : '';
    if (!kc.enabled && (req.url?.startsWith(adminPrefix + '/') || (req.method === 'POST' && req.url?.endsWith('/protocol/openid-connect/token')))) {
      res.writeHead(404).end();
    } else if (adminPrefix && req.url?.startsWith(adminPrefix + '/')) {
      void admin(req, res, req.url.slice(adminPrefix.length));
    } else if (req.method === 'POST' && req.url?.endsWith('/protocol/openid-connect/token')) {
      json(res, 200, { access_token: 'fake-admin-token', expires_in: 300 });
    } else if (req.url?.endsWith('/.well-known/openid-configuration')) {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ issuer, jwks_uri: `${issuer}/protocol/openid-connect/certs` }));
    } else if (req.url?.endsWith('/protocol/openid-connect/certs')) {
      jwksCount++;
      if (jwksDown) { res.writeHead(503).end(); return; }
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ keys: [publicJwk] }));
    } else {
      res.writeHead(404).end();
    }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}/realms/fake`;

  return {
    issuer,
    kc,
    foreignKey: foreign.privateKey,
    publicJwk,
    jwksRequests: () => jwksCount,
    setJwksDown: (d) => { jwksDown = d; },
    async token(claims = {}, opts = {}) {
      const now = Math.floor(Date.now() / 1000);
      const payload: JWTPayload & Record<string, unknown> = {
        iss: issuer, aud: ['abhilekh-api', 'account'], azp: 'abhilekh-web', typ: 'Bearer',
        sub: randomUUID(), sid: randomUUID(), iat: now, exp: now + 300, jti: randomUUID(), ...claims,
      };
      for (const [k, v] of Object.entries(payload)) if (v === undefined) delete payload[k];
      return new SignJWT(payload)
        .setProtectedHeader({ alg: opts.alg ?? 'RS256', kid: opts.kid ?? 'k1', typ: opts.typHeader ?? 'JWT' })
        .sign(opts.key ?? privateKey);
    },
    close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }),
  };
}

/** Builds an unsigned `alg: none` token (jose refuses to create one). */
export function unsignedToken(payload: Record<string, unknown>): string {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${b64({ alg: 'none', typ: 'JWT', kid: 'k1' })}.${b64(payload)}.`;
}
