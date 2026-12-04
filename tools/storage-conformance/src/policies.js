'use strict';
// Storage identities and permissions exactly as DOCUMENT_STORAGE_DESIGN.md §6.
// Allow-only on purpose: the suite must prove the provider DENIES BY DEFAULT
// everything not listed here (explicit Deny statements would hide that).

const arn = (bucket, objects = false) => `arn:aws:s3:::${bucket}${objects ? '/*' : ''}`;

function appPolicy(b) {
  return {
    Version: '2012-10-17',
    Statement: [
      {
        Sid: 'StagingObjects',
        Effect: 'Allow',
        Action: ['s3:PutObject', 's3:GetObject', 's3:DeleteObject', 's3:AbortMultipartUpload', 's3:ListMultipartUploadParts'],
        Resource: [arn(b.staging, true)],
      },
      {
        Sid: 'EvidenceWriteRead',
        Effect: 'Allow',
        Action: ['s3:PutObject', 's3:GetObject', 's3:GetObjectVersion', 's3:GetObjectRetention'],
        Resource: [arn(b.evidence, true)],
      },
      {
        Sid: 'EvidenceLockConfigRead',
        Effect: 'Allow',
        Action: ['s3:GetBucketObjectLockConfiguration'],
        Resource: [arn(b.evidence)],
      },
    ],
  };
}

function opsPolicy(b) {
  return {
    Version: '2012-10-17',
    Statement: [
      {
        Sid: 'EvidenceBucketList',
        Effect: 'Allow',
        Action: ['s3:ListBucket', 's3:ListBucketVersions'],
        Resource: [arn(b.evidence)],
      },
      {
        Sid: 'EvidenceObjectsWithBypass',
        Effect: 'Allow',
        Action: [
          's3:GetObject', 's3:GetObjectVersion', 's3:GetObjectRetention',
          's3:DeleteObject', 's3:DeleteObjectVersion', 's3:BypassGovernanceRetention',
        ],
        Resource: [arn(b.evidence, true)],
      },
    ],
  };
}

// Same rights as ops EXCEPT governance bypass (T-STORE-06: delete must fail even with the header).
function opsNoBypassPolicy(b) {
  const p = opsPolicy(b);
  p.Statement[1].Action = p.Statement[1].Action.filter((a) => a !== 's3:BypassGovernanceRetention');
  return p;
}

function backupPolicy(b) {
  return {
    Version: '2012-10-17',
    Statement: [
      {
        Sid: 'EvidenceBucketList',
        Effect: 'Allow',
        Action: ['s3:ListBucket', 's3:ListBucketVersions'],
        Resource: [arn(b.evidence)],
      },
      {
        Sid: 'EvidenceObjectsRead',
        Effect: 'Allow',
        Action: ['s3:GetObject', 's3:GetObjectVersion', 's3:GetObjectRetention'],
        Resource: [arn(b.evidence, true)],
      },
    ],
  };
}

module.exports = { appPolicy, opsPolicy, opsNoBypassPolicy, backupPolicy };
