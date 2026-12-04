// Idempotent provisioning of the V1 object store (INFRASTRUCTURE_DESIGN §5,
// DOCUMENT_STORAGE_DESIGN §5–§6). It replaces the "objectstore-init" one-shot
// until Q-06 is approved.
//
// Everything except identities and policies uses the standard S3 API. The
// function never deletes a bucket, an object or an identity. With
// `check: true` it changes nothing and only verifies.
import {
  CreateBucketCommand, GetBucketLifecycleConfigurationCommand, GetBucketVersioningCommand,
  GetObjectLockConfigurationCommand, HeadBucketCommand, ListObjectsV2Command, ListObjectVersionsCommand,
  PutBucketLifecycleConfigurationCommand, PutObjectLockConfigurationCommand, type S3Client,
} from '@aws-sdk/client-s3';
import { createS3Client } from '../client.ts';
import type { S3Credentials, StorageConfig } from '../config.ts';
import { toStorageError } from '../errors.ts';
import { appPolicy, backupPolicy, opsPolicy } from './policies.ts';
import type { IdentityName, ProviderAdmin } from './providers/types.ts';

export interface ProvisionOptions {
  cfg: StorageConfig;                                  // endpoint, region, bucket names
  identities: Record<IdentityName, S3Credentials>;
  evidenceRetentionDays: number;                       // Q-18 (development: 1)
  stagingExpiryDays: number;                           // DOCUMENT_STORAGE_DESIGN §4: 1
  provider: ProviderAdmin;
  check?: boolean;
  log?: (msg: string) => void;
}

export interface ProvisionReport {
  provider: string;
  mode: 'provision' | 'check';
  identitiesCreated: string[];
  bucketsCreated: string[];
  evidence: { bucket: string; versioning?: string; objectLock?: string; retentionMode?: string; retentionDays?: number };
  staging: { bucket: string; versioning: string; expiryDays?: number; abortIncompleteDays?: number };
  checks: Record<string, 'pass'>;
}

class ProvisionError extends Error {}

async function bucketExists(s3: S3Client, bucket: string): Promise<boolean> {
  try {
    await s3.send(new HeadBucketCommand({ Bucket: bucket }));
    return true;
  } catch (e) {
    const err = toStorageError('bucket.head', e);
    if (err.code === 'NOT_FOUND') return false;
    throw err;
  }
}

async function expectDenied(label: string, fn: () => Promise<unknown>): Promise<void> {
  try { await fn(); } catch (e) {
    if (toStorageError(label, e).code === 'DENIED') return;
    throw toStorageError(label, e);
  }
  throw new ProvisionError(`${label}: expected AccessDenied, but the request succeeded`);
}

export async function provision(o: ProvisionOptions): Promise<ProvisionReport> {
  const log = o.log ?? (() => undefined);
  const { staging, evidence } = o.cfg.buckets;
  const admin = createS3Client(o.cfg, o.identities.admin);
  const report: ProvisionReport = {
    provider: o.provider.name, mode: o.check ? 'check' : 'provision', identitiesCreated: [], bucketsCreated: [],
    evidence: { bucket: evidence }, staging: { bucket: staging, versioning: 'Off' }, checks: {},
  };
  if (!Number.isInteger(o.evidenceRetentionDays) || o.evidenceRetentionDays < 1) throw new ProvisionError('evidence retention days must be >= 1');
  if (!Number.isInteger(o.stagingExpiryDays) || o.stagingExpiryDays < 1) throw new ProvisionError('staging expiry days must be >= 1');

  // 1. Identities (provider-specific).
  if (!o.check) {
    report.identitiesCreated = await o.provider.ensureIdentities(o.identities);
    log(`identities created: ${report.identitiesCreated.join(', ') || 'none (all present)'}`);
  }

  // 2. Evidence bucket: Object Lock must be enabled AT CREATION (it cannot be added later).
  if (!(await bucketExists(admin, evidence))) {
    if (o.check) throw new ProvisionError(`bucket ${evidence} does not exist`);
    await admin.send(new CreateBucketCommand({ Bucket: evidence, ObjectLockEnabledForBucket: true }));
    report.bucketsCreated.push(evidence);
  }
  const lockBefore = await admin.send(new GetObjectLockConfigurationCommand({ Bucket: evidence })).catch(() => undefined);
  if (lockBefore?.ObjectLockConfiguration?.ObjectLockEnabled !== 'Enabled') {
    throw new ProvisionError(`bucket ${evidence} exists WITHOUT Object Lock. It cannot be enabled later: an operator must migrate it to a new lock-enabled bucket. Nothing was changed.`);
  }
  if (!o.check) {
    await admin.send(new PutObjectLockConfigurationCommand({
      Bucket: evidence,
      ObjectLockConfiguration: { ObjectLockEnabled: 'Enabled', Rule: { DefaultRetention: { Mode: 'GOVERNANCE', Days: o.evidenceRetentionDays } } },
    }));
  }

  // 3. Staging bucket: no versioning, no lock, expiry lifecycle.
  if (!(await bucketExists(admin, staging))) {
    if (o.check) throw new ProvisionError(`bucket ${staging} does not exist`);
    await admin.send(new CreateBucketCommand({ Bucket: staging }));
    report.bucketsCreated.push(staging);
  }
  if (!o.check) {
    await admin.send(new PutBucketLifecycleConfigurationCommand({
      Bucket: staging,
      LifecycleConfiguration: {
        Rules: [{
          ID: 'expire-staging',
          Status: 'Enabled',
          Filter: { Prefix: '' },
          Expiration: { Days: o.stagingExpiryDays },
          AbortIncompleteMultipartUpload: { DaysAfterInitiation: o.stagingExpiryDays },
        }],
      },
    }));
  }

  // 4. Policies (provider-specific).
  if (!o.check) {
    await o.provider.applyPolicies({ app: appPolicy(o.cfg.buckets), ops: opsPolicy(o.cfg.buckets), backup: backupPolicy(o.cfg.buckets) });
    log('policies applied: app, ops, backup');
  }

  // 5. Read back and verify everything (both modes).
  const ver = await admin.send(new GetBucketVersioningCommand({ Bucket: evidence }));
  report.evidence.versioning = ver.Status;
  if (ver.Status !== 'Enabled') throw new ProvisionError(`evidence versioning is ${ver.Status ?? 'off'}, expected Enabled`);
  report.checks.evidenceVersioning = 'pass';

  const lock = await admin.send(new GetObjectLockConfigurationCommand({ Bucket: evidence }));
  const rule = lock.ObjectLockConfiguration?.Rule?.DefaultRetention;
  report.evidence.objectLock = lock.ObjectLockConfiguration?.ObjectLockEnabled;
  report.evidence.retentionMode = rule?.Mode;
  report.evidence.retentionDays = rule?.Days;
  if (rule?.Mode !== 'GOVERNANCE') throw new ProvisionError(`evidence default retention is ${rule?.Mode ?? 'none'}, expected GOVERNANCE`);
  if (!o.check && rule.Days !== o.evidenceRetentionDays) throw new ProvisionError('evidence retention period was not applied');
  report.checks.evidenceObjectLock = 'pass';

  const sver = await admin.send(new GetBucketVersioningCommand({ Bucket: staging }));
  report.staging.versioning = sver.Status ?? 'Off';
  if (sver.Status === 'Enabled') throw new ProvisionError('staging must not be versioned (expired objects would linger as old versions)');
  const lc = await admin.send(new GetBucketLifecycleConfigurationCommand({ Bucket: staging }));
  const r = lc.Rules?.find((x) => x.ID === 'expire-staging' && x.Status === 'Enabled');
  report.staging.expiryDays = r?.Expiration?.Days;
  report.staging.abortIncompleteDays = r?.AbortIncompleteMultipartUpload?.DaysAfterInitiation;
  if (!r?.Expiration?.Days || !r.AbortIncompleteMultipartUpload?.DaysAfterInitiation) throw new ProvisionError('staging expiry lifecycle rule missing');
  report.checks.stagingLifecycle = 'pass';

  // 6. Identities work, and policies are in force (not admin-equivalent, no anonymous access).
  const app = createS3Client(o.cfg, o.identities.app);
  const ops = createS3Client(o.cfg, o.identities.ops);
  const backup = createS3Client(o.cfg, o.identities.backup);
  await app.send(new GetObjectLockConfigurationCommand({ Bucket: evidence }));
  await expectDenied('app.listEvidence', () => app.send(new ListObjectsV2Command({ Bucket: evidence, MaxKeys: 1 })));
  report.checks.appIdentity = 'pass';
  await ops.send(new ListObjectVersionsCommand({ Bucket: evidence, MaxKeys: 1 }));
  await expectDenied('ops.listStaging', () => ops.send(new ListObjectsV2Command({ Bucket: staging, MaxKeys: 1 })));
  report.checks.opsIdentity = 'pass';
  await backup.send(new ListObjectVersionsCommand({ Bucket: evidence, MaxKeys: 1 }));
  await expectDenied('backup.listStaging', () => backup.send(new ListObjectsV2Command({ Bucket: staging, MaxKeys: 1 })));
  report.checks.backupIdentity = 'pass';

  const anon = await fetch(`${o.cfg.endpoint.replace(/\/$/, '')}/${evidence}?list-type=2`);
  if (anon.status !== 403) throw new ProvisionError(`anonymous listing returned HTTP ${anon.status}, expected 403 (store must never run unauthenticated)`);
  report.checks.anonymousDenied = 'pass';

  return report;
}
