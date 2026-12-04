'use strict';
// Prepares one suite run: identities, fresh per-run buckets, Object Lock
// default retention, staging lifecycle, and per-run allow-only policies.
// Usage: PROVIDER=seaweedfs node src/setup.js
const fs = require('node:fs');
const crypto = require('node:crypto');
const {
  CreateBucketCommand, PutObjectLockConfigurationCommand, PutBucketLifecycleConfigurationCommand,
} = require('@aws-sdk/client-s3');
const { getConfig, bucketsFor } = require('./config');
const { client, waitReady } = require('./s3');
const policies = require('./policies');

async function main() {
  const cfg = getConfig();
  const adapter = require(`./providers/${cfg.adapter || cfg.provider}`);
  await waitReady(cfg);

  const created = await adapter.ensureIdentities(cfg);
  // Evaluation: fresh buckets per run. Dev stack: fixed buckets, created once.
  const runId = cfg.fixedBuckets ? 'dev' : `${Date.now().toString(36)}${crypto.randomBytes(2).toString('hex')}`;
  const b = cfg.fixedBuckets || bucketsFor(runId);
  const admin = client(cfg, 'admin');
  const create = async (input) => {
    try { await admin.send(new CreateBucketCommand(input)); } catch (e) {
      if (!['BucketAlreadyOwnedByYou', 'BucketAlreadyExists'].includes(e.name)) throw e;
    }
  };

  await create({ Bucket: b.evidence, ObjectLockEnabledForBucket: true });
  await admin.send(new PutObjectLockConfigurationCommand({
    Bucket: b.evidence,
    ObjectLockConfiguration: { ObjectLockEnabled: 'Enabled', Rule: { DefaultRetention: { Mode: 'GOVERNANCE', Days: 1 } } },
  }));
  await create({ Bucket: b.staging });
  await admin.send(new PutBucketLifecycleConfigurationCommand({
    Bucket: b.staging,
    LifecycleConfiguration: {
      Rules: [{
        ID: 'expire-staging',
        Status: 'Enabled',
        Filter: { Prefix: '' },
        Expiration: { Days: 1 },
        AbortIncompleteMultipartUpload: { DaysAfterInitiation: 1 },
      }],
    },
  }));
  if (b.other) await create({ Bucket: b.other });

  await adapter.applyPolicies(cfg, {
    app: policies.appPolicy(b),
    ops: policies.opsPolicy(b),
    ...(cfg.identities.opsnb ? { opsnb: policies.opsNoBypassPolicy(b) } : {}),
    backup: policies.backupPolicy(b),
  });

  fs.mkdirSync(cfg.runtimeDir, { recursive: true });
  const run = { provider: cfg.provider, runId, buckets: b, createdAt: new Date().toISOString() };
  fs.writeFileSync(cfg.runFile, JSON.stringify(run, null, 2));
  console.log(`setup ok: provider=${cfg.provider} run=${runId} identitiesCreated=${created}`);
}

main().catch((e) => { console.error('setup failed:', e.message); process.exit(1); });
