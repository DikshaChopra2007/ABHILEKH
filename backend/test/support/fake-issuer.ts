// TEST-ONLY OIDC issuer on loopback: discovery + JWKS for a locally generated
// RSA key, and a token factory. It lets the tests forge every kind of bad
// token (expired, wrongly signed, wrong audience, alg none, HS256 key
// confusion, …) deterministically, which the real Keycloak cannot produce.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { exportJWK, generateKeyPair, SignJWT, type CryptoKey, type JWK, type JWTPayload } from 'jose';

export interface FakeIssuer {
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

  const server = http.createServer((req, res) => {
    if (req.url?.endsWith('/.well-known/openid-configuration')) {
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
