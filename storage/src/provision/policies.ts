// Storage identities and permissions (DOCUMENT_STORAGE_DESIGN §6), as
// standard AWS IAM policy documents. These are the same documents that passed
// the Q-06 evaluation (tools/storage-conformance/src/policies.js, T-STORE-05…07).
// They are allow-only on purpose: everything not listed is denied by default,
// and the tests prove the provider enforces that.

export interface PolicyDocument {
  Version: '2012-10-17';
  Statement: Array<{ Sid: string; Effect: 'Allow'; Action: string[]; Resource: string[] }>;
}
export interface Buckets { staging: string; evidence: string }

const arn = (bucket: string, objects = false) => `arn:aws:s3:::${bucket}${objects ? '/*' : ''}`;

/** Backend runtime: write/read staging; write (no overwrite, no delete) and pinned-read evidence; no listing. */
export function appPolicy(b: Buckets): PolicyDocument {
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

/** Operators: reconciliation and recovery. Only identity allowed to bypass GOVERNANCE retention. */
export function opsPolicy(b: Buckets): PolicyDocument {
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

/** Backup job: read-only list and get of every evidence version. */
export function backupPolicy(b: Buckets): PolicyDocument {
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
