// Application configuration (BACKEND_DESIGN §12, INFRASTRUCTURE_DESIGN §8).
//
// All configuration comes from environment variables and is validated once,
// at startup. Invalid or missing keys stop the process with a list of key
// names. Values are never printed, because several of them are secrets.
//
// Reuse, not duplication:
//   - the database URL for abhilekh_app comes from the database package
//     (databaseUrl), so the password exists only once in .env;
//   - all S3 settings are parsed and validated by the storage package
//     (storageConfigFromEnv), the single owner of the provider-neutral S3_* contract.
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { databaseUrl } from 'abhilekh-database';
import { storageConfigFromEnv, type StorageConfig } from 'abhilekh-storage';

export type AppEnv = 'development' | 'test' | 'production';
export type ScanMode = 'required' | 'disabled';

export interface AppConfig {
  env: AppEnv;
  http: { host: string; port: number; corsOrigins: string[]; trustProxyHops: number };
  database: { url: string; poolMax: number };
  oidc: {
    issuer: string;
    /** Required in every access token's `aud` (AUTHORIZATION_DESIGN §2.3). */
    audience: string;
    /** Allowed values of `azp` (the client that obtained the token). */
    allowedAzp: string[];
    jwksTimeoutMs: number;
    /** Keycloak Admin REST API (service account abhilekh-backend-admin); secret absent = provisioning unavailable. */
    admin: { baseUrl: string; realm: string; clientId: string; clientSecret?: string; timeoutMs: number };
  };
  storage: StorageConfig;
  scan: { mode: ScanMode; host: string; port: number; timeoutMs: number };
  health: { checkTimeoutMs: number; checkRetries: number; startupGraceMs: number };
  log: { level: string };
  swagger: { enabled: boolean };
  /**
   * HMAC key for opaque pagination cursors (API_DESIGN §1.3; case history from Phase 7 M3).
   * CURSOR_SIGNING_KEY is required in production; elsewhere a random per-process key is used
   * when it is unset (cursors then stop working after a restart, which only costs a reload).
   */
  cursor: { signingKey: Buffer };
}

export class ConfigValidationError extends Error {
  constructor(readonly problems: string[]) {
    super(`Invalid configuration:\n  - ${problems.join('\n  - ')}`);
    this.name = 'ConfigValidationError';
  }
}

const bool = z.enum(['true', 'false']).transform((v) => v === 'true');
const int = (min: number, max: number) => z.coerce.number().int().min(min).max(max);

const schema = z.object({
  APP_ENV: z.enum(['development', 'test', 'production']).default('development'),
  APP_HOST: z.string().min(1).default('127.0.0.1'),
  APP_PORT: int(0, 65535).default(3000),
  APP_CORS_ORIGINS: z.string().default(''),
  APP_TRUST_PROXY_HOPS: int(0, 10).default(0),
  DATABASE_URL: z.string().startsWith('postgresql://').optional(),
  DATABASE_POOL_MAX: int(1, 100).default(10),
  OIDC_ISSUER: z.url({ protocol: /^https?$/ }).optional(),
  KEYCLOAK_PORT: int(1, 65535).default(8080),
  OIDC_AUDIENCE: z.string().min(1).max(255).default('abhilekh-api'),
  OIDC_ALLOWED_AZP: z.string().min(1).default('abhilekh-web'),
  OIDC_JWKS_TIMEOUT_MS: int(500, 30000).default(5000),
  KC_BACKEND_ADMIN_CLIENT_ID: z.string().min(1).max(255).default('abhilekh-backend-admin'),
  KC_BACKEND_ADMIN_CLIENT_SECRET: z.string().min(16).optional(),
  KC_ADMIN_TIMEOUT_MS: int(500, 60000).default(10000),
  SCAN_MODE: z.enum(['required', 'disabled']).default('required'),
  CLAMAV_HOST: z.string().min(1).default('127.0.0.1'),
  CLAMAV_PORT: int(1, 65535).default(3310),
  SCAN_TIMEOUT_MS: int(1000, 600000).default(120000),
  HEALTH_CHECK_TIMEOUT_MS: int(100, 60000).default(3000),
  HEALTH_CHECK_RETRIES: int(0, 3).default(1),
  HEALTH_STARTUP_GRACE_MS: int(0, 600000).default(120000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  SWAGGER_ENABLED: bool.optional(),
  CURSOR_SIGNING_KEY: z.string().min(32).max(512).optional(),
});

type Env = Record<string, string | undefined>;

/** Validates the environment and returns the typed configuration, or throws ConfigValidationError (key names only). */
export function loadConfig(env: Env): AppConfig {
  // Empty strings mean "not set" (as in .env.example placeholders left blank).
  const cleaned = Object.fromEntries(Object.entries(env).filter(([, v]) => v !== undefined && v !== ''));
  const parsed = schema.safeParse(cleaned);
  if (!parsed.success) {
    throw new ConfigValidationError(parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.code}`));
  }
  const e = parsed.data;
  const problems: string[] = [];
  const production = e.APP_ENV === 'production';

  let dbUrl = e.DATABASE_URL;
  if (!dbUrl) {
    if (production) problems.push('DATABASE_URL: required in production');
    else {
      // databaseUrl() reads ABHILEKH_APP_PASSWORD, POSTGRES_HOST/PORT and
      // ABHILEKH_DB_NAME from process.env (development .env).
      try { dbUrl = databaseUrl('app'); } catch { problems.push('DATABASE_URL: not set, and ABHILEKH_APP_PASSWORD is missing'); }
    }
  }

  let issuer = e.OIDC_ISSUER;
  if (!issuer) {
    if (production) problems.push('OIDC_ISSUER: required in production');
    else issuer = `http://localhost:${e.KEYCLOAK_PORT}/realms/abhilekh`;
  } else if (production && !issuer.startsWith('https://')) {
    problems.push('OIDC_ISSUER: must use https in production');
  }

  // The admin API base and realm are derived from the issuer (…/realms/<realm>).
  const realmMatch = issuer ? /^(https?:\/\/.+)\/realms\/([^/]+)\/?$/.exec(issuer) : null;
  if (issuer && !realmMatch) problems.push('OIDC_ISSUER: must have the form <base>/realms/<realm>');
  if (production && !e.KC_BACKEND_ADMIN_CLIENT_SECRET) problems.push('KC_BACKEND_ADMIN_CLIENT_SECRET: required in production');
  const allowedAzp = e.OIDC_ALLOWED_AZP.split(',').map((s) => s.trim()).filter(Boolean);

  if (production && !e.CURSOR_SIGNING_KEY) problems.push('CURSOR_SIGNING_KEY: required in production');
  if (production && e.SCAN_MODE !== 'required') problems.push('SCAN_MODE: must be "required" in production (Q-08)');

  const corsOrigins = e.APP_CORS_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean);
  for (const origin of corsOrigins) {
    if (origin === '*' || !URL.canParse(origin)) problems.push('APP_CORS_ORIGINS: each entry must be an explicit origin URL (no "*")');
  }

  let storage: StorageConfig | undefined;
  try {
    storage = storageConfigFromEnv({ ...cleaned, NODE_ENV: e.APP_ENV });
  } catch (err) {
    problems.push(`S3: ${(err as Error).message}`); // storage package messages name keys, never values
  }

  if (problems.length) throw new ConfigValidationError(problems);
  return {
    env: e.APP_ENV,
    http: { host: e.APP_HOST, port: e.APP_PORT, corsOrigins, trustProxyHops: e.APP_TRUST_PROXY_HOPS },
    database: { url: dbUrl!, poolMax: e.DATABASE_POOL_MAX },
    oidc: {
      issuer: issuer!.replace(/\/$/, ''),
      audience: e.OIDC_AUDIENCE,
      allowedAzp,
      jwksTimeoutMs: e.OIDC_JWKS_TIMEOUT_MS,
      admin: {
        baseUrl: realmMatch![1],
        realm: decodeURIComponent(realmMatch![2]),
        clientId: e.KC_BACKEND_ADMIN_CLIENT_ID,
        clientSecret: e.KC_BACKEND_ADMIN_CLIENT_SECRET,
        timeoutMs: e.KC_ADMIN_TIMEOUT_MS,
      },
    },
    storage: storage!,
    scan: { mode: e.SCAN_MODE, host: e.CLAMAV_HOST, port: e.CLAMAV_PORT, timeoutMs: e.SCAN_TIMEOUT_MS },
    health: { checkTimeoutMs: e.HEALTH_CHECK_TIMEOUT_MS, checkRetries: e.HEALTH_CHECK_RETRIES, startupGraceMs: e.HEALTH_STARTUP_GRACE_MS },
    log: { level: e.LOG_LEVEL },
    swagger: { enabled: e.SWAGGER_ENABLED ?? !production },
    cursor: { signingKey: e.CURSOR_SIGNING_KEY ? Buffer.from(e.CURSOR_SIGNING_KEY, 'utf8') : randomBytes(32) },
  };
}
