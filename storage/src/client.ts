// The one place an S3 client is constructed. Standard AWS SDK v3 settings
// only: no provider-specific options.
import { S3Client } from '@aws-sdk/client-s3';
import type { S3Credentials, StorageConfig } from './config.ts';

export function createS3Client(cfg: StorageConfig, credentials: S3Credentials = cfg.credentials): S3Client {
  return new S3Client({
    endpoint: cfg.endpoint,
    region: cfg.region,
    forcePathStyle: cfg.forcePathStyle,
    credentials,
    // Standard retry mode retries 5xx, throttling and network errors with
    // backoff. This covers the short 500/503 window SeaweedFS shows after a
    // restart (OBJECT_STORE_EVALUATION condition C-4). Longer outages surface
    // as StorageError UNAVAILABLE, and the caller fails closed.
    maxAttempts: cfg.maxAttempts,
    retryMode: 'standard',
    requestHandler: { connectionTimeout: cfg.connectionTimeoutMs, requestTimeout: cfg.requestTimeoutMs },
    // The backend computes SHA-256 itself (DOCUMENT_STORAGE_DESIGN §7). Only
    // send or validate SDK checksums where the API requires them, because
    // provider support for flexible checksums varies.
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });
}
