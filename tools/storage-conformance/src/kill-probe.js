'use strict';
// Investigation helper for the intermittent post-kill read failure (T-STORE-12):
// N cycles of write -> SIGKILL -> start -> one immediate read pass over every
// object, recording each failing status/code. Usage: PROVIDER=x node src/kill-probe.js 5
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { PutObjectCommand, GetObjectCommand, HeadObjectCommand } = require('@aws-sdk/client-s3');
const { getConfig } = require('./config');
const { client, attempt, sha256, bodyToBuffer, evidenceKey } = require('./s3');

(async () => {
  const cfg = getConfig();
  const run = JSON.parse(fs.readFileSync(cfg.runFile, 'utf8'));
  const app = client(cfg, 'app'); const backup = client(cfg, 'backup');
  const cycles = Number(process.argv[2] || 5);
  const objects = []; const out = [];
  for (let c = 1; c <= cycles; c++) {
    for (let i = 0; i < 30; i++) {
      const body = crypto.randomBytes(32 * 1024); const key = evidenceKey();
      const r = await app.send(new PutObjectCommand({ Bucket: run.buckets.evidence, Key: key, Body: body }));
      objects.push({ key, v: r.VersionId, sha: sha256(body) });
    }
    execFileSync('docker', ['kill', cfg.container]);
    execFileSync('docker', ['start', cfg.container]);
    const t0 = Date.now();
    // Same readiness rule as the suite: the first object is readable.
    for (;;) {
      const r = await attempt(() => backup.send(new HeadObjectCommand({ Bucket: run.buckets.evidence, Key: objects[0].key, VersionId: objects[0].v })));
      if (r.ok) break;
      await new Promise((res) => setTimeout(res, 250));
    }
    const readyMs = Date.now() - t0;
    const fails = []; let mismatch = 0; const t1 = Date.now();
    for (const o of objects) {
      const g = await attempt(() => backup.send(new GetObjectCommand({ Bucket: run.buckets.evidence, Key: o.key, VersionId: o.v })));
      if (!g.ok) { fails.push(`${g.status}:${g.code}`); continue; }
      if (sha256(await bodyToBuffer(g.res.Body)) !== o.sha) mismatch++;
    }
    const row = { cycle: c, objects: objects.length, readyMs, readPassMs: Date.now() - t1, failures: fails.length, failureCodes: [...new Set(fails)], mismatch };
    out.push(row); console.log(JSON.stringify(row));
  }
  fs.writeFileSync(path.join(cfg.runtimeDir, `${cfg.provider}-kill-probe.json`), JSON.stringify(out, null, 2));
  app.destroy(); backup.destroy();
})().catch((e) => { console.error(e); process.exit(1); });
