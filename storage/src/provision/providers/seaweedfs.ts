// SeaweedFS adapter (PROVISIONAL provider, Q-06 awaiting approval).
//
// Identities and IAM-style policies are managed with the documented
// `weed shell` commands and stored in the filer. Ported from the evaluated
// harness (tools/storage-conformance/src/providers/seaweedfs.js).
//
// Important: SeaweedFS serves S3 WITHOUT authentication when it has no
// identities. The Compose service always starts with a bootstrap admin key
// (docker-compose.yml), and provision.ts verifies that anonymous access is
// refused.
import { execFileSync } from 'node:child_process';
import type { S3Credentials } from '../../config.ts';
import type { PolicyDocument } from '../policies.ts';
import type { IdentityName, ProviderAdmin } from './types.ts';

// Policy names are kept from the evaluation ("abk-<identity>"), so
// re-provisioning a store set up earlier replaces its policies instead of
// attaching a second set.
const policyName = (identity: string) => `abk-${identity}`;

const ADMIN_POLICY: PolicyDocument = {
  Version: '2012-10-17',
  Statement: [{ Sid: 'Bootstrap', Effect: 'Allow', Action: ['s3:*'], Resource: ['arn:aws:s3:::*'] }],
};

export class SeaweedFsAdmin implements ProviderAdmin {
  readonly name = 'seaweedfs';
  constructor(private readonly container: string) {}

  private shell(commands: string[]): string {
    const out = execFileSync('docker', ['exec', '-i', this.container, 'weed', 'shell'], {
      input: `${commands.join('\n')}\nexit\n`,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    // weed shell reports command errors on stdout and still exits 0.
    const errors = out.split('\n').filter((l) => /error|failed|invalid|not found/i.test(l) && !/already/i.test(l));
    if (errors.length) throw new Error(`weed shell reported errors: ${errors.join(' | ')}`);
    return out;
  }

  private writeFile(file: string, content: string): void {
    execFileSync('docker', ['exec', '-i', this.container, 'sh', '-c', `cat > ${file}`], { input: content });
  }

  async ensureIdentities(identities: Record<IdentityName, S3Credentials>): Promise<string[]> {
    const existing = this.shell(['s3.user.list']);
    // Admin first, so authentication keeps working when the filer
    // configuration takes over from the bootstrap environment variables.
    const order: IdentityName[] = ['admin', 'app', 'ops', 'backup'];
    const missing = order.filter((u) => !new RegExp(`\\b${u}\\b`).test(existing));
    if (!missing.length) return [];
    for (const u of missing) {
      if (!/^[A-Za-z0-9]{16,128}$/.test(identities[u].accessKeyId)) throw new Error(`${u} access key must be 16-128 letters or digits`);
    }
    const cmds = missing.map((u) => `s3.user.create -name=${u} -access_key=${identities[u].accessKeyId} -secret_key=${identities[u].secretAccessKey}`);
    const file = `/tmp/${policyName('admin')}.json`;
    this.writeFile(file, JSON.stringify(ADMIN_POLICY));
    this.shell([...cmds, `s3.policy -put -name=${policyName('admin')} -file=${file}`, `s3.policy.attach -policy=${policyName('admin')} -user=admin`]);
    return missing;
  }

  async applyPolicies(policies: Record<'app' | 'ops' | 'backup', PolicyDocument>): Promise<void> {
    const cmds: string[] = [];
    for (const [identity, doc] of Object.entries(policies)) {
      const file = `/tmp/${policyName(identity)}.json`;
      this.writeFile(file, JSON.stringify(doc));
      cmds.push(`s3.policy -put -name=${policyName(identity)} -file=${file}`, `s3.policy.attach -policy=${policyName(identity)} -user=${identity}`);
    }
    this.shell(cmds);
  }
}
