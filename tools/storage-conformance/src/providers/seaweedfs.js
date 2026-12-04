'use strict';
// SeaweedFS adapter: identities and IAM-style policies are managed with the
// documented `weed shell` commands (stored in the filer). Buckets, Object Lock
// and lifecycle use the standard S3 API (see src/setup.js).
const { execFileSync } = require('node:child_process');


function shell(cfg, commands, container = cfg.container) {
  const out = execFileSync('docker', ['exec', '-i', container, 'weed', 'shell'], {
    input: commands.join('\n') + '\nexit\n',
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  // weed shell reports command errors on stdout and still exits 0.
  const bad = out.split('\n').filter((l) => /error|failed|invalid|not found/i.test(l) && !/already/i.test(l));
  return { out, errors: bad };
}

function writeFileInContainer(cfg, file, content) {
  execFileSync('docker', ['exec', '-i', cfg.container, 'sh', '-c', `cat > ${file}`], { input: content });
}

/** Creates the five evaluation users if missing. Secrets are passed as -flag=value (never printed). */
function ensureIdentities(cfg) {
  const { out } = shell(cfg, ['s3.user.list']);
  const cmds = [];
  // Admin first, so authentication keeps working when the filer takes over.
  const users = ['admin', ...Object.keys(cfg.identities).filter((u) => u !== 'admin')];
  for (const u of users) {
    if (new RegExp(`\\b${u}\\b`).test(out)) continue;
    const c = cfg.identities[u];
    cmds.push(`s3.user.create -name=${u} -access_key=${c.accessKeyId} -secret_key=${c.secretAccessKey}`);
  }
  if (cmds.length) {
    // Admin first, with full rights, so authentication keeps working when the
    // filer configuration takes over from the bootstrap environment variables.
    writeFileInContainer(cfg, '/tmp/abk-admin.json', JSON.stringify({
      Version: '2012-10-17',
      Statement: [{ Effect: 'Allow', Action: ['s3:*'], Resource: ['arn:aws:s3:::*'] }],
    }));
    const r = shell(cfg, [...cmds, 's3.policy -put -name=abk-admin -file=/tmp/abk-admin.json', 's3.policy.attach -policy=abk-admin -user=admin']);
    if (r.errors.length) throw new Error('weed shell errors: ' + r.errors.join(' | '));
  }
  return cmds.length;
}

/** Puts (create/replace) and attaches the per-run policies. */
function applyPolicies(cfg, policies) {
  const cmds = [];
  for (const [user, doc] of Object.entries(policies)) {
    const name = `abk-${user}`;
    writeFileInContainer(cfg, `/tmp/${name}.json`, JSON.stringify(doc));
    cmds.push(`s3.policy -put -name=${name} -file=/tmp/${name}.json`);
    cmds.push(`s3.policy.attach -policy=${name} -user=${user}`);
  }
  const r = shell(cfg, cmds);
  if (r.errors.length) throw new Error('weed shell errors: ' + r.errors.join(' | '));
}

function describeIam(cfg) {
  return shell(cfg, ['s3.config.show']).out;
}

module.exports = { ensureIdentities, applyPolicies, describeIam, shell };
