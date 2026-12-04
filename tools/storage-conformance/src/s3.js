'use strict';
const crypto = require('node:crypto');
const { Readable } = require('node:stream');
const { S3Client, HeadBucketCommand } = require('@aws-sdk/client-s3');

/**
 * S3 client with the settings the ABHILEKH backend will use:
 * path-style addressing, explicit region, no automatic retries (a retry
 * could hide a flaky provider), checksums only when the API requires them.
 */
function client(cfg, identity, endpoint = cfg.endpoint) {
  const credentials = cfg.identities[identity];
  if (!credentials || !credentials.accessKeyId) throw new Error(`Unknown identity ${identity}`);
  return new S3Client({
    endpoint,
    region: cfg.region,
    forcePathStyle: true,
    credentials,
    maxAttempts: 1,
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });
}

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

/** Synthetic, random content of `size` bytes as a stream, with its SHA-256 available when done. */
function syntheticStream(size, chunk = 1024 * 1024) {
  const hash = crypto.createHash('sha256');
  let left = size;
  const stream = new Readable({
    read() {
      if (left <= 0) { this.push(null); return; }
      const n = Math.min(chunk, left);
      const buf = crypto.randomBytes(n);
      hash.update(buf);
      left -= n;
      this.push(buf);
    },
  });
  return { stream, digest: () => hash.digest('hex') };
}

async function bodyToBuffer(body) {
  const chunks = [];
  for await (const c of body) chunks.push(c);
  return Buffer.concat(chunks);
}

async function bodySha256(body) {
  const hash = crypto.createHash('sha256');
  let bytes = 0;
  for await (const c of body) { hash.update(c); bytes += c.length; }
  return { sha256: hash.digest('hex'), bytes };
}

/**
 * Runs an S3 call and returns { ok, status, code } instead of throwing, so
 * tests can assert on denials precisely and record the provider's exact answer.
 */
async function attempt(fn) {
  try {
    const res = await fn();
    return { ok: true, status: res?.$metadata?.httpStatusCode ?? 200, res };
  } catch (e) {
    return { ok: false, status: e?.$metadata?.httpStatusCode ?? 0, code: e?.name || e?.Code || String(e) };
  }
}

/** Waits until the admin identity can reach the endpoint (provider ready). */
async function waitReady(cfg, { endpoint = cfg.endpoint, bucket, timeoutMs = 120000 } = {}) {
  const c = client(cfg, 'admin', endpoint);
  const start = Date.now();
  let last;
  while (Date.now() - start < timeoutMs) {
    try {
      if (bucket) await c.send(new HeadBucketCommand({ Bucket: bucket }));
      else await fetch(endpoint, { method: 'GET' });
      return Date.now() - start;
    } catch (e) {
      last = e;
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  throw new Error(`Provider not ready after ${timeoutMs} ms: ${last?.name || last}`);
}

const uuid = () => crypto.randomUUID();
const evidenceKey = () => `v1/cases/${uuid()}/documents/${uuid()}/versions/${uuid()}`;

module.exports = { client, sha256, syntheticStream, bodyToBuffer, bodySha256, attempt, waitReady, uuid, evidenceKey };
