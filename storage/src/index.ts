// Public API of the storage package. The backend imports from here only.
export { storageConfigFromEnv, describeConfig } from './config.ts';
export type { StorageConfig, S3Credentials } from './config.ts';
export { createS3Client } from './client.ts';
export { StorageError, toStorageError } from './errors.ts';
export type { StorageErrorCode } from './errors.ts';
export { EvidenceStore, evidenceKey } from './evidence-store.ts';
export type { EvidenceRef, EvidenceTarget, PromotedEvidence, StagedUpload, Preview, ByteRange } from './evidence-store.ts';
