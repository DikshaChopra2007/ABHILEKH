// Host-side provisioning command for the development object store.
//
//   npm run provision          create/repair buckets, lock, lifecycle, identities, policies; then verify
//   npm run provision:check    verify only (changes nothing)
//
// Reads the repository's git-ignored .env. Prints no secrets.
import path from 'node:path';
import { storageConfigFromEnv } from '../config.ts';
import { provision } from './provision.ts';
import { SeaweedFsAdmin } from './providers/seaweedfs.ts';
import type { ProviderAdmin } from './providers/types.ts';
import type { S3Credentials } from '../config.ts';

try { process.loadEnvFile(path.resolve(import.meta.dirname, '..', '..', '..', '.env')); } catch { /* CI: variables come from the environment */ }
const env = process.env;

function cred(prefix: string): S3Credentials {
  const accessKeyId = env[`OBJECTSTORE_${prefix}_ACCESS_KEY`];
  const secretAccessKey = env[`OBJECTSTORE_${prefix}_SECRET_KEY`];
  if (!accessKeyId || !secretAccessKey || accessKeyId === 'CHANGE_ME' || secretAccessKey === 'CHANGE_ME') {
    throw new Error(`OBJECTSTORE_${prefix}_ACCESS_KEY / _SECRET_KEY must be set to generated values (see .env.example)`);
  }
  return { accessKeyId, secretAccessKey };
}

function providerFor(name: string): ProviderAdmin {
  switch (name) {
    case 'seaweedfs': return new SeaweedFsAdmin(env.OBJECTSTORE_CONTAINER || 'abhilekh-objectstore-1');
    default: throw new Error(`No provisioning adapter for OBJECTSTORE_PROVIDER=${name} (available: seaweedfs)`);
  }
}

const check = process.argv.includes('--check');
const days = (name: string) => Number(env[name] ?? 1);

try {
  const report = await provision({
    cfg: storageConfigFromEnv(env),
    identities: { admin: cred('ADMIN'), app: cred('APP'), ops: cred('OPS'), backup: cred('BACKUP') },
    evidenceRetentionDays: days('OBJECTSTORE_EVIDENCE_RETENTION_DAYS'),
    stagingExpiryDays: days('OBJECTSTORE_STAGING_EXPIRY_DAYS'),
    provider: providerFor(env.OBJECTSTORE_PROVIDER || 'seaweedfs'),
    check,
    log: (m) => console.log(m),
  });
  console.log(JSON.stringify(report, null, 2));
  console.log(check ? 'storage check: OK' : 'storage provisioning: OK');
} catch (e) {
  console.error(`storage ${check ? 'check' : 'provisioning'} FAILED: ${(e as Error).message}`);
  process.exit(1);
}
