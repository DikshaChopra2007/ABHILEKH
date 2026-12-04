'use strict';
// Live tests against the running clamd (docker compose --profile scan up -d clamav).
// T-SCAN-01..12. Synthetic files only; EICAR is built in memory.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const clamd = require('../src/clamd');
const { scanUpload, configFromEnv } = require('../src/scan-policy');
const f = require('../src/fixtures');

const cfg = configFromEnv({ ...process.env, SCAN_MODE: 'required' });
const results = [];
const run = async (id, name, buf, opts = {}, over = {}) => {
  const t0 = Date.now();
  const r = await scanUpload(buf, { ...cfg, ...over }, opts);
  results.push({ id, name, bytes: buf.length, ms: Date.now() - t0, outcome: r.outcome, reasons: r.reasons, signatures: r.signatures, macro: r.macro.present, definitions: r.definitions && { status: r.definitions.status, ageHours: r.definitions.ageHours, dailyVersion: r.definitions.dailyVersion } });
  return r;
};
test.after(() => {
  const dir = path.join(__dirname, '..', '.runtime');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'live-results.json'), JSON.stringify({ at: new Date().toISOString(), results }, null, 2));
});

test('T-SCAN-00 clamd answers PING and VERSION', async () => {
  assert.equal(await clamd.ping(cfg), 'PONG');
  assert.match(await clamd.version(cfg), /^ClamAV 1\.4\.7\/\d+\//);
});

test('T-SCAN-01 clean PDF-like file is ACCEPT', async () => {
  const r = await run('T-SCAN-01', 'clean', f.clean(), { filename: 'a.pdf' });
  assert.equal(r.outcome, 'ACCEPT');
  assert.ok(['OK', 'WARN'].includes(r.definitions.status));
});

test('T-SCAN-02 EICAR is REJECT_MALWARE', async () => {
  const r = await run('T-SCAN-02', 'eicar', f.eicar(), { filename: 'a.pdf' });
  assert.equal(r.outcome, 'REJECT_MALWARE');
  assert.ok(r.signatures.some((s) => /eicar/i.test(s)), r.signatures.join());
});

test('T-SCAN-03 EICAR inside a ZIP is REJECT_MALWARE', async () => {
  const r = await run('T-SCAN-03', 'eicar-in-zip', f.eicarInZip(), { filename: 'a.zip' });
  assert.equal(r.outcome, 'REJECT_MALWARE');
});

test('T-SCAN-04 clean DOCX is ACCEPT; DOCX carrying vbaProject.bin is ACCEPT_NO_PREVIEW (macro, not malware)', async () => {
  assert.equal((await run('T-SCAN-04a', 'docx-clean', f.docx(), { filename: 'a.docx' })).outcome, 'ACCEPT');
  const m = await run('T-SCAN-04b', 'docx-with-macro-part', f.docx({ macro: true }), { filename: 'a.docx' });
  assert.equal(m.outcome, 'ACCEPT_NO_PREVIEW');
  assert.equal(m.macro.present, true);
  assert.ok(!m.reasons.includes('MALWARE_DETECTED'));
});

test('T-SCAN-05 OLE2 document with VBA storages is ACCEPT_NO_PREVIEW', async () => {
  const r = await run('T-SCAN-05', 'ole2-with-macro-names', f.ole2({ macro: true }), { filename: 'a.doc' });
  assert.equal(r.outcome, 'ACCEPT_NO_PREVIEW');
});

test('T-SCAN-06 macro document that ALSO carries malware is REJECT_MALWARE (malware wins)', async () => {
  const r = await run('T-SCAN-06', 'docm-with-eicar', f.eicarInDocm(), { filename: 'a.docm' });
  assert.equal(r.outcome, 'REJECT_MALWARE');
  assert.equal(r.macro.present, true);
});

test('T-SCAN-07 ZIP member that inflates beyond the scan limit is REJECT_INCOMPLETE', async () => {
  const r = await run('T-SCAN-07a', 'zip-member-110MiB', f.zipBombLite(), { filename: 'a.docx' });
  assert.equal(r.outcome, 'REJECT_INCOMPLETE', JSON.stringify(r));
  assert.deepEqual(r.reasons, ['ARCHIVE_MEMBER_TOO_LARGE']);
  // Forged header: declares 1 KiB, really inflates to 110 MiB. Measured, not trusted.
  const forged = Buffer.from(f.zipBombLite());
  forged.writeUInt32LE(1024, 22);
  forged.writeUInt32LE(1024, forged.lastIndexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])) + 24);
  const r2 = await run('T-SCAN-07b', 'zip-member-110MiB-forged-size', forged, { filename: 'a.docx' });
  assert.equal(r2.outcome, 'REJECT_INCOMPLETE');
});

test('T-SCAN-07c KNOWN CLAMAV GAP (regression marker): clamd alone answers OK for an oversized ZIP member', async () => {
  const raw = await clamd.instream(cfg, f.zipBombLite());
  results.push({ id: 'T-SCAN-07c', name: 'raw-clamd-oversized-member', rawReply: raw });
  // If this ever changes to a Heuristics.Limits.Exceeded alert, update the evaluation notes.
  assert.equal(raw, 'stream: OK');
});

test('T-SCAN-07d too many entries and too deep nesting are REJECT_INCOMPLETE (clamd also alerts)', async () => {
  const many = f.zip(Array.from({ length: 10050 }, (_, i) => ({ name: `f${i}.txt`, data: Buffer.from(`x${i}`) })));
  assert.equal((await run('T-SCAN-07d1', 'zip-10050-entries', many)).outcome, 'REJECT_INCOMPLETE');
  assert.match(await clamd.instream(cfg, many), /Heuristics\.Limits\.Exceeded\.MaxFiles FOUND/);
  let nested = Buffer.from('inner');
  for (let i = 0; i < 20; i++) nested = f.zip([{ name: `l${i}.zip`, data: nested }]);
  assert.equal((await run('T-SCAN-07d2', 'zip-nested-20', nested)).outcome, 'REJECT_INCOMPLETE');
  assert.match(await clamd.instream(cfg, nested), /Heuristics\.Limits\.Exceeded\.MaxRecursion FOUND/);
});

test('T-SCAN-08 encrypted archive is REJECT_INCOMPLETE', async () => {
  const r = await run('T-SCAN-08', 'encrypted-zip', f.encryptedZip(), { filename: 'a.zip' });
  assert.equal(r.outcome, 'REJECT_INCOMPLETE', JSON.stringify(r.signatures));
  // clamd independently reports it too (defence in depth).
  assert.match(await clamd.instream(cfg, f.encryptedZip()), /Heuristics\.Encrypted\.Zip FOUND/);
});

test('T-SCAN-09 a 100 MiB clean file is scanned completely and ACCEPTED', async () => {
  const r = await run('T-SCAN-09', 'clean-100MiB', f.random(100 * f.MiB), { filename: 'big.pdf' });
  assert.equal(r.outcome, 'ACCEPT', JSON.stringify(r));
});

test('T-SCAN-10 oversized: 100 MiB + 1 byte rejected by policy; >101 MiB rejected by clamd itself', async () => {
  const r = await run('T-SCAN-10a', 'policy-100MiB+1', f.random(100 * f.MiB + 1));
  assert.equal(r.outcome, 'REJECT_INCOMPLETE');
  assert.deepEqual(r.reasons, ['FILE_TOO_LARGE']);
  // Bypass the policy limit to prove clamd's own StreamMaxLength also refuses.
  const r2 = await run('T-SCAN-10b', 'clamd-102MiB', f.random(102 * f.MiB), {}, { maxBytes: 200 * f.MiB });
  assert.equal(r2.outcome, 'REJECT_INCOMPLETE', JSON.stringify(r2));
  assert.deepEqual(r2.reasons, ['SCAN_SIZE_LIMIT']);
});

test('T-SCAN-11 scan that times out is REJECT_INCOMPLETE (never clean)', async () => {
  const r = await run('T-SCAN-11', 'timeout-1ms', f.random(50 * f.MiB), {}, { timeoutMs: 50 });
  // VERSION itself may time out first (then UNAVAILABLE); both are fail-closed rejections.
  assert.ok(['REJECT_INCOMPLETE', 'REJECT_UNAVAILABLE'].includes(r.outcome), r.outcome);
});

test('T-SCAN-12 scanner unreachable is REJECT_UNAVAILABLE (fail closed), even for EICAR-free clean files', async () => {
  const r = await run('T-SCAN-12', 'unreachable-port', f.clean(), {}, { port: 3399, timeoutMs: 3000 });
  assert.equal(r.outcome, 'REJECT_UNAVAILABLE');
});

test('T-SCAN-13 definitions older than the rejection threshold: REJECT_UNAVAILABLE; between thresholds: WARN', async () => {
  const tooOld = await run('T-SCAN-13a', 'defs-reject-threshold', f.clean(), {}, { defsWarnHours: 0.001, defsRejectHours: 0.002 });
  assert.equal(tooOld.outcome, 'REJECT_UNAVAILABLE');
  assert.deepEqual(tooOld.reasons, ['DEFINITIONS_TOO_OLD']);
  const warn = await run('T-SCAN-13b', 'defs-warn-threshold', f.clean(), {}, { defsWarnHours: 0.001, defsRejectHours: 100000 });
  assert.equal(warn.outcome, 'ACCEPT');
  assert.ok(warn.warnings.includes('DEFINITIONS_STALE'));
});

test('T-SCAN-14 SCAN_MODE=disabled never claims a file is clean', async () => {
  const r = await run('T-SCAN-14', 'mode-disabled', f.eicar(), {}, { mode: 'disabled' });
  assert.deepEqual(r.reasons, ['NOT_SCANNED']);
});
