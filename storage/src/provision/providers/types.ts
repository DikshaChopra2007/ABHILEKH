// The provider-specific part of provisioning. S3 has no standard API for
// creating identities or attaching identity policies, so each provider
// implements this interface. Buckets, versioning, Object Lock and lifecycle
// use the standard S3 API (src/provision/provision.ts) for every provider.
//
// Replacing the provider (Q-06) means adding one adapter here, for example
// Ceph RGW (radosgw-admin / IAM API) or AWS S3 (IAM). The runtime code in
// src/ does not change.
import type { S3Credentials } from '../../config.ts';
import type { PolicyDocument } from '../policies.ts';

export type IdentityName = 'admin' | 'app' | 'ops' | 'backup';

export interface ProviderAdmin {
  readonly name: string;
  /** Creates missing identities with the given keys. Never prints secrets. Returns the names created. */
  ensureIdentities(identities: Record<IdentityName, S3Credentials>): Promise<string[]>;
  /** Creates or replaces each identity's policy and attaches it. */
  applyPolicies(policies: Record<Exclude<IdentityName, 'admin'>, PolicyDocument>): Promise<void>;
}
