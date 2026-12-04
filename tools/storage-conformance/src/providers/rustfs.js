'use strict';
// RustFS adapter: identities and policies through the documented admin REST
// API (/rustfs/admin/v3, AWS SigV4-signed by the root credential). Buckets,
// Object Lock and lifecycle use the standard S3 API (see src/setup.js).
const { SignatureV4 } = require('@smithy/signature-v4');
const { Sha256 } = require('@aws-crypto/sha256-js');

const USERS = ['app', 'ops', 'opsnb', 'backup']; // root is the admin; it is configured by environment

// Retries only while the server reports it is still starting (HTTP 503).
async function adminCall(cfg, method, pathAndQuery, body) {
  const t0 = Date.now();
  for (;;) {
    try {
      return await adminCallOnce(cfg, method, pathAndQuery, body);
    } catch (e) {
      if (!/HTTP 503/.test(e.message) || Date.now() - t0 > 90000) throw e;
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

async function adminCallOnce(cfg, method, pathAndQuery, body) {
  const url = new URL(cfg.endpoint + pathAndQuery);
  const payload = body === undefined ? '' : JSON.stringify(body);
  const signer = new SignatureV4({ credentials: cfg.identities.admin, region: cfg.region, service: 's3', sha256: Sha256 });
  const signed = await signer.sign({
    method,
    protocol: url.protocol,
    hostname: url.hostname,
    port: Number(url.port),
    path: url.pathname,
    query: Object.fromEntries(url.searchParams),
    headers: { host: url.host, 'content-type': 'application/json' },
    body: payload,
  });
  const headers = { ...signed.headers };
  delete headers.host; // fetch sets Host itself (same value that was signed)
  const res = await fetch(url, { method, headers, body: method === 'GET' ? undefined : payload });
  const text = await res.text();
  if (!res.ok) throw new Error(`RustFS admin ${method} ${url.pathname} -> HTTP ${res.status}: ${text.slice(0, 300)}`);
  return text;
}

async function ensureIdentities(cfg) {
  for (const u of USERS) {
    const c = cfg.identities[u];
    await adminCall(cfg, 'PUT', `/rustfs/admin/v3/add-user?accessKey=${encodeURIComponent(c.accessKeyId)}`, {
      secretKey: c.secretAccessKey,
      status: 'enabled',
    });
  }
  return USERS.length;
}

async function applyPolicies(cfg, policies) {
  for (const [user, doc] of Object.entries(policies)) {
    const name = `abk-${user}`;
    await adminCall(cfg, 'PUT', `/rustfs/admin/v3/add-canned-policy?name=${name}`, doc);
    // set-user-or-group-policy REPLACES the binding: deterministic across runs.
    const ak = encodeURIComponent(cfg.identities[user].accessKeyId);
    await adminCall(cfg, 'PUT', `/rustfs/admin/v3/set-user-or-group-policy?policyName=${name}&userOrGroup=${ak}&isGroup=false`);
  }
}

async function describeIam(cfg) {
  return adminCall(cfg, 'GET', '/rustfs/admin/v3/list-users');
}

module.exports = { ensureIdentities, applyPolicies, describeIam, adminCall };
