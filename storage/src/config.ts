// Provider-neutral storage configuration (INFRASTRUCTURE_DESIGN §8, AD-05).
//
// The backend sees ONLY these S3_* settings. Nothing here names a provider:
// replacing SeaweedFS with another S3-compatible store (Q-06) changes the
// endpoint and credentials, not code. Provider-specific administration
// (identities, policies) lives in src/provision/providers/ and is never used
// at runtime.
//
// Credentials are never logged. describeConfig() returns a redacted view.

export interface S3Credentials {
  accessKeyId: string;
  secretAccessKey: string;
}

export interface StorageConfig {
  endpoint: string;
  region: string;
  forcePathStyle: boolean;
  buckets: { staging: string; evidence: string };
  credentials: S3Credentials;
  /** SDK attempts per request (standard retry mode: 5xx, throttling, network errors). */
  maxAttempts: number;
  connectionTimeoutMs: number;
  requestTimeoutMs: number;
  /** Multipart part size for staging uploads. */
  partSizeBytes: number;
}

type Env = Record<string, string | undefined>;

function int(env: Env, name: string, fallback: number, min: number): number {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min) throw new Error(`${name} must be an integer >= ${min}`);
  return n;
}

/**
 * Reads the backend's storage settings.
 *
 * S3_ACCESS_KEY / S3_SECRET_KEY are the runtime (app) identity. In local
 * development they may be omitted, and the app identity provisioned for the
 * Compose object store (OBJECTSTORE_APP_*) is used instead, so the secret
 * exists in only one place in .env. Deployments set S3_ACCESS_KEY explicitly
 * and never give the backend the ops, backup or admin keys.
 */
export function storageConfigFromEnv(env: Env = process.env): StorageConfig {
  const endpoint = env.S3_ENDPOINT || `http://127.0.0.1:${env.OBJECTSTORE_PORT || 9000}`;
  let url: URL;
  try { url = new URL(endpoint); } catch { throw new Error('S3_ENDPOINT is not a valid URL'); }
  if (env.NODE_ENV === 'production' && url.protocol !== 'https:') {
    throw new Error('S3_ENDPOINT must use https in production (DOCUMENT_STORAGE_DESIGN §5)');
  }

  const accessKeyId = env.S3_ACCESS_KEY || env.OBJECTSTORE_APP_ACCESS_KEY;
  const secretAccessKey = env.S3_SECRET_KEY || env.OBJECTSTORE_APP_SECRET_KEY;
  if (!accessKeyId || !secretAccessKey) throw new Error('S3_ACCESS_KEY and S3_SECRET_KEY must be set (see .env.example)');

  const staging = env.S3_STAGING_BUCKET || 'abhilekh-staging';
  const evidence = env.S3_EVIDENCE_BUCKET || 'abhilekh-evidence';
  if (staging === evidence) throw new Error('S3_STAGING_BUCKET and S3_EVIDENCE_BUCKET must differ');

  return {
    endpoint,
    region: env.S3_REGION || 'us-east-1',
    forcePathStyle: (env.S3_FORCE_PATH_STYLE ?? 'true') !== 'false',
    buckets: { staging, evidence },
    credentials: { accessKeyId, secretAccessKey },
    maxAttempts: int(env, 'S3_MAX_ATTEMPTS', 3, 1),
    connectionTimeoutMs: int(env, 'S3_CONNECT_TIMEOUT_MS', 5000, 100),
    requestTimeoutMs: int(env, 'S3_REQUEST_TIMEOUT_MS', 120000, 1000),
    partSizeBytes: int(env, 'S3_PART_SIZE_BYTES', 8 * 1024 * 1024, 5 * 1024 * 1024),
  };
}

/** Configuration with credentials redacted, safe to log. */
export function describeConfig(cfg: StorageConfig): Record<string, unknown> {
  const { credentials, ...rest } = cfg;
  return { ...rest, credentials: { accessKeyId: `${credentials.accessKeyId.slice(0, 4)}…`, secretAccessKey: '[redacted]' } };
}
