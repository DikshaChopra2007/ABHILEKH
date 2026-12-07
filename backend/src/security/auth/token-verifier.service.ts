// Access-token validation (AUTHORIZATION_DESIGN §2.3; AUTH-002, AUTH-006).
//
// Every check from the design, in order:
//
//   presence      `Authorization: Bearer <JWS compact>`         AUTH_TOKEN_MISSING
//   algorithm     header alg ∈ {RS256}: `none`, HS*, ES* refused AUTH_TOKEN_INVALID
//   signature     realm key from the JWKS, matched by `kid`     AUTH_TOKEN_INVALID
//   issuer        `iss` == OIDC_ISSUER exactly                  AUTH_TOKEN_INVALID
//   audience      `aud` contains OIDC_AUDIENCE (abhilekh-api)   AUTH_TOKEN_INVALID
//   party         `azp` ∈ OIDC_ALLOWED_AZP (abhilekh-web)       AUTH_TOKEN_INVALID
//   type          `typ` == "Bearer" (no ID or refresh tokens)   AUTH_TOKEN_INVALID
//   time          exp in the future                             AUTH_TOKEN_EXPIRED
//                 nbf, iat not in the future (30 s tolerance)   AUTH_TOKEN_INVALID
//   subject       `sub` present, 1..255 characters              AUTH_TOKEN_INVALID
//
// JWKS: fetched from the issuer's discovery document, cached 10 minutes, and
// refetched on an unknown `kid` at most once per 30 s cooldown (jose
// createRemoteJWKSet), so a flood of random `kid`s cannot hammer Keycloak.
//
// Failure to REACH the identity provider is not the caller's fault: it is a
// 503 DEPENDENCY_UNAVAILABLE, never a 401 (which would tell a client with a
// perfectly good token to log in again).
//
// Only `sub`, `sid` and the standard validation claims are used. Roles in the
// token (realm_access, resource_access, groups…) are ignored (AD-03, §11).
import { Inject, Injectable } from '@nestjs/common';
import { createRemoteJWKSet, errors as joseErrors, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from 'jose';
import { APP_CONFIG } from '../../platform/config/config.module';
import type { AppConfig } from '../../platform/config/app-config';
import { AuthenticationError, DependencyUnavailableError } from '../../platform/common/errors/domain-error';

export const ALLOWED_ALGORITHMS = ['RS256'];
export const CLOCK_TOLERANCE_S = 30;
const JWKS_CACHE_MS = 10 * 60_000;
const JWKS_COOLDOWN_MS = 30_000;
const MAX_TOKEN_LENGTH = 8192;
const BEARER = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/;

export interface VerifiedToken {
  subject: string;
  /** Keycloak session id (`sid`). Required since Phase 6 (D-12a): a token without it is refused. */
  sessionId: string;
  /** For logs and audit only; never used for identity mapping (AUTHORIZATION_DESIGN §2.4). */
  preferredUsername?: string;
  expiresAt: number;
}

@Injectable()
export class TokenVerifier {
  private jwks?: Promise<JWTVerifyGetKey>;

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  /** Extracts the bearer token from the Authorization header value. */
  static extract(header: string | undefined): string {
    if (header === undefined || header.trim() === '') throw new AuthenticationError('AUTH_TOKEN_MISSING', 'absent');
    if (!/^Bearer\s/i.test(header)) throw new AuthenticationError('AUTH_TOKEN_MISSING', 'scheme');
    if (header.length > MAX_TOKEN_LENGTH + 7) throw new AuthenticationError('AUTH_TOKEN_INVALID', 'length');
    const m = BEARER.exec(header);
    if (!m) throw new AuthenticationError('AUTH_TOKEN_INVALID', 'format');
    return m[1];
  }

  async verify(token: string): Promise<VerifiedToken> {
    const { oidc } = this.config;
    let payload: JWTPayload;
    try {
      ({ payload } = await jwtVerify(token, await this.keySet(), {
        algorithms: ALLOWED_ALGORITHMS,
        issuer: oidc.issuer,
        audience: oidc.audience,
        clockTolerance: CLOCK_TOLERANCE_S,
        requiredClaims: ['exp', 'iat', 'sub'],
      }));
    } catch (err) {
      throw this.mapError(err);
    }

    const now = Math.floor(Date.now() / 1000);
    if (typeof payload.iat !== 'number' || payload.iat > now + CLOCK_TOLERANCE_S) throw new AuthenticationError('AUTH_TOKEN_INVALID', 'iat');
    if (payload.typ !== 'Bearer') throw new AuthenticationError('AUTH_TOKEN_INVALID', 'typ');
    if (typeof payload.azp !== 'string' || !oidc.allowedAzp.includes(payload.azp)) throw new AuthenticationError('AUTH_TOKEN_INVALID', 'azp');
    const sub = payload.sub;
    if (typeof sub !== 'string' || sub.length === 0 || sub.length > 255) throw new AuthenticationError('AUTH_TOKEN_INVALID', 'sub');
    // D-12a (approved 2026-12-07): every access token must carry a session id, so logout and
    // deactivation can always be enforced through auth_sessions. Phase 5 accepted tokens without it.
    const sid = payload.sid;
    if (typeof sid !== 'string' || sid.length === 0 || sid.length > 255) throw new AuthenticationError('AUTH_TOKEN_INVALID', 'sid');
    const pu = typeof payload.preferred_username === 'string' ? payload.preferred_username.slice(0, 64) : undefined;
    return { subject: sub, sessionId: sid, preferredUsername: pu, expiresAt: payload.exp! };
  }

  /** Lazily resolves jwks_uri from discovery; a failed lookup is retried on the next request. */
  private keySet(): Promise<JWTVerifyGetKey> {
    if (!this.jwks) {
      this.jwks = this.discoverJwksUri().then((uri) => createRemoteJWKSet(new URL(uri), {
        timeoutDuration: this.config.oidc.jwksTimeoutMs,
        cacheMaxAge: JWKS_CACHE_MS,
        cooldownDuration: JWKS_COOLDOWN_MS,
      }));
      this.jwks.catch(() => { this.jwks = undefined; });
    }
    return this.jwks;
  }

  private async discoverJwksUri(): Promise<string> {
    const { issuer, jwksTimeoutMs } = this.config.oidc;
    let res: Response;
    try {
      res = await fetch(`${issuer}/.well-known/openid-configuration`, { signal: AbortSignal.timeout(jwksTimeoutMs) });
    } catch {
      throw new DependencyUnavailableError();
    }
    if (!res.ok) throw new DependencyUnavailableError();
    const doc = (await res.json()) as { issuer?: string; jwks_uri?: string };
    // The discovery document must describe the configured issuer (no silent redirection to another realm).
    if (doc.issuer !== issuer || typeof doc.jwks_uri !== 'string') throw new DependencyUnavailableError();
    return doc.jwks_uri;
  }

  private mapError(err: unknown): Error {
    if (err instanceof DependencyUnavailableError) return err;
    if (err instanceof joseErrors.JWTExpired) return new AuthenticationError('AUTH_TOKEN_EXPIRED', 'exp');
    if (err instanceof joseErrors.JWTClaimValidationFailed) return new AuthenticationError('AUTH_TOKEN_INVALID', err.claim || 'claim');
    if (err instanceof joseErrors.JOSEAlgNotAllowed) return new AuthenticationError('AUTH_TOKEN_INVALID', 'alg');
    if (err instanceof joseErrors.JWSSignatureVerificationFailed) return new AuthenticationError('AUTH_TOKEN_INVALID', 'signature');
    if (err instanceof joseErrors.JWKSNoMatchingKey) return new AuthenticationError('AUTH_TOKEN_INVALID', 'kid');
    if (err instanceof joseErrors.JWKSMultipleMatchingKeys) return new AuthenticationError('AUTH_TOKEN_INVALID', 'kid');
    // The key set could not be fetched or parsed: the identity provider is at fault, not the token.
    if (err instanceof joseErrors.JWKSTimeout || err instanceof joseErrors.JWKSInvalid) return new DependencyUnavailableError();
    if (err instanceof joseErrors.JOSEError && err.code === 'ERR_JOSE_GENERIC') return new DependencyUnavailableError();
    if (err instanceof joseErrors.JOSEError) return new AuthenticationError('AUTH_TOKEN_INVALID', 'malformed');
    // Network failures from fetch (TypeError: fetch failed) while loading the key set.
    // (Only those: a TypeError caused by a crafted token must stay a 401.)
    const name = (err as { name?: string })?.name;
    if ((err instanceof TypeError && /fetch failed/i.test(err.message)) || name === 'AbortError' || name === 'TimeoutError') return new DependencyUnavailableError();
    return new AuthenticationError('AUTH_TOKEN_INVALID', 'malformed');
  }
}
