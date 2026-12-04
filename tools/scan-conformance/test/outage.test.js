'use strict';
// T-SCAN-15..17: scanner outage and recovery against the real container.
// Stops/starts only abhilekh-clamav-1 (reversible; its volume is untouched).
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const clamd = require('../src/clamd');
const { scanUpload, configFromEnv } = require('../src/scan-policy');
const f = require('../src/fixtures');

const CONTAINER = process.env.CLAMAV_CONTAINER || 'abhilekh-clamav-1';
const cfg = configFromEnv({ ...process.env, SCAN_MODE: 'required', SCAN_TIMEOUT_MS: '60000' });
const docker = (...a) => execFileSync('docker', a, { encoding: 'utf8' }).trim();
async function waitPong(limitMs = 300000) {
  const t0 = Date.now();
  for (;;) {
    try { if ((await clamd.ping(cfg)) === 'PONG') return Date.now() - t0; } catch { /* starting */ }
    if (Date.now() - t0 > limitMs) throw new Error('clamd did not come back');
    await new Promise((r) => setTimeout(r, 1000));
  }
}

test('T-SCAN-15 container stopped: every upload is REJECT_UNAVAILABLE (clean files too)', async () => {
  docker('stop', CONTAINER);
  try {
    for (const [name, buf] of [['clean', f.clean()], ['docx', f.docx()], ['eicar', f.eicar()]]) {
      const r = await scanUpload(buf, cfg);
      assert.equal(r.outcome, 'REJECT_UNAVAILABLE', name);
    }
  } finally {
    docker('start', CONTAINER);
  }
});

test('T-SCAN-16 after restart the scanner recovers and verdicts are correct again', async () => {
  const ms = await waitPong();
  console.log(`clamd back after ${ms} ms`);
  assert.equal((await scanUpload(f.clean(), cfg)).outcome, 'ACCEPT');
  assert.equal((await scanUpload(f.eicar(), cfg)).outcome, 'REJECT_MALWARE');
});

test('T-SCAN-17 scanner killed DURING a 100 MiB scan: that upload is rejected, not accepted', async () => {
  const pending = scanUpload(f.random(100 * f.MiB), cfg);
  await new Promise((r) => setTimeout(r, 1500));
  docker('kill', CONTAINER);
  const r = await pending;
  console.log(`in-flight outcome: ${r.outcome} ${r.reasons}`);
  assert.ok(['REJECT_UNAVAILABLE', 'REJECT_INCOMPLETE'].includes(r.outcome), r.outcome);
  docker('start', CONTAINER);
  await waitPong();
  assert.equal((await scanUpload(f.eicar(), cfg)).outcome, 'REJECT_MALWARE');
});
