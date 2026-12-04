'use strict';
// Unit tests: reply parsing, classification, definition freshness, macro detection.
// No ClamAV needed.
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseReply, classifySignatures, gradeDefinitions, configFromEnv } = require('../src/scan-policy');
const { detectMacros } = require('../src/macro-detect');
const f = require('../src/fixtures');

test('parseReply: OK, FOUND (one and several), size-limit ERROR, garbage', () => {
  assert.equal(parseReply('stream: OK').kind, 'OK');
  assert.deepEqual(parseReply('stream: Eicar-Test-Signature FOUND').signatures, ['Eicar-Test-Signature']);
  const multi = parseReply('stream: Heuristics.OLE2.ContainsMacros FOUND\nstream: Win.Trojan.X FOUND\nstream: OK');
  assert.equal(multi.kind, 'FOUND');
  assert.equal(multi.signatures.length, 2);
  assert.equal(parseReply('INSTREAM size limit exceeded. ERROR').kind, 'ERROR');
  assert.equal(parseReply('').kind, 'ERROR');
  assert.equal(parseReply('hello').kind, 'ERROR');
});

test('classifySignatures: malware outranks incomplete outranks macro', () => {
  assert.deepEqual(classifySignatures(['Heuristics.OLE2.ContainsMacros']).macro, ['Heuristics.OLE2.ContainsMacros']);
  assert.equal(classifySignatures(['Heuristics.Limits.Exceeded.MaxFileSize']).incomplete.length, 1);
  assert.equal(classifySignatures(['Heuristics.Encrypted.Zip']).incomplete.length, 1);
  assert.equal(classifySignatures(['Heuristics.Phishing.Email.SpoofedDomain']).malware.length, 1, 'unknown heuristics count as malware');
  const mixed = classifySignatures(['Heuristics.OLE2.ContainsMacros', 'Doc.Downloader.Agent-1']);
  assert.equal(mixed.malware.length, 1);
});

test('gradeDefinitions: OK / WARN / REJECT / unparseable', () => {
  const now = new Date('2026-12-04T12:00:00Z');
  const v = (d) => `ClamAV 1.4.7/27840/${d}`;
  assert.equal(gradeDefinitions(v('Fri Dec  4 08:00:00 2026'), { warnHours: 24, rejectHours: 72, now }).status, 'OK');
  assert.equal(gradeDefinitions(v('Wed Dec  2 08:00:00 2026'), { warnHours: 24, rejectHours: 72, now }).status, 'WARN');
  const old = gradeDefinitions(v('Sun Nov 29 08:00:00 2026'), { warnHours: 24, rejectHours: 72, now });
  assert.equal(old.status, 'REJECT');
  assert.equal(old.reason, 'DEFINITIONS_TOO_OLD');
  assert.equal(gradeDefinitions('ClamAV 1.4.7', { warnHours: 24, rejectHours: 72, now }).status, 'REJECT');
});

test('configFromEnv: defaults and validation', () => {
  const c = configFromEnv({});
  assert.equal(c.mode, 'required');
  assert.equal(c.maxBytes, 100 * 1024 * 1024);
  assert.throws(() => configFromEnv({ SCAN_MODE: 'optional' }));
  assert.throws(() => configFromEnv({ SCAN_DEFS_WARN_HOURS: '48', SCAN_DEFS_REJECT_HOURS: '24' }));
});

test('detectMacros: OOXML, OLE2, ODF and clean files', () => {
  assert.equal(detectMacros(f.docx(), 'a.docx').present, false);
  const m = detectMacros(f.docx({ macro: true }), 'a.docx');
  assert.equal(m.present, true);
  assert.ok(m.indicators.includes('word/vbaProject.bin'));
  assert.equal(detectMacros(f.docx(), 'renamed.docm').present, true, 'macro-enabled extension is flagged');
  assert.equal(detectMacros(f.ole2(), 'a.doc').present, false);
  assert.equal(detectMacros(f.ole2({ macro: true }), 'a.doc').present, true);
  const odt = f.zip([{ name: 'mimetype', data: Buffer.from('application/vnd.oasis.opendocument.text') }, { name: 'Basic/Standard/Module1.xml', data: Buffer.from('<x/>') }]);
  assert.equal(detectMacros(odt, 'a.odt').present, true);
  assert.equal(detectMacros(f.clean(), 'a.pdf').present, false);
});

test('checkArchiveLimits: measured sizes, forged headers, entries, depth, encryption', () => {
  const { checkArchiveLimits } = require('../src/archive-limits');
  assert.equal(checkArchiveLimits(f.clean()).applicable, false);
  assert.equal(checkArchiveLimits(f.docx({ macro: true })).ok, true);
  const big = f.zip([{ name: 'b', data: Buffer.alloc(2 * 1024 * 1024), deflate: true }]);
  assert.equal(checkArchiveLimits(big, { maxMemberBytes: 1024 * 1024 }).reason, 'ARCHIVE_MEMBER_TOO_LARGE');
  const forged = Buffer.from(big); forged.writeUInt32LE(10, 22);
  forged.writeUInt32LE(10, forged.lastIndexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])) + 24);
  assert.equal(checkArchiveLimits(forged, { maxMemberBytes: 1024 * 1024 }).reason, 'ARCHIVE_MEMBER_TOO_LARGE');
  const two = f.zip([{ name: 'a', data: Buffer.alloc(700 * 1024), deflate: true }, { name: 'b', data: Buffer.alloc(700 * 1024), deflate: true }]);
  assert.equal(checkArchiveLimits(two, { maxMemberBytes: 1024 * 1024, maxTotalBytes: 1024 * 1024 }).reason, 'ARCHIVE_TOO_LARGE_EXPANDED');
  assert.equal(checkArchiveLimits(f.encryptedZip()).reason, 'ARCHIVE_ENCRYPTED');
  let nested = Buffer.from('x'); for (let i = 0; i < 6; i++) nested = f.zip([{ name: `n${i}.zip`, data: nested }]);
  assert.equal(checkArchiveLimits(nested).reason, 'ARCHIVE_TOO_DEEP');
  const many = f.zip(Array.from({ length: 12 }, (_, i) => ({ name: `f${i}`, data: Buffer.from('x') })));
  assert.equal(checkArchiveLimits(many, { maxEntries: 10 }).reason, 'ARCHIVE_TOO_MANY_ENTRIES');
  const truncated = f.docx().subarray(0, 60);
  assert.equal(checkArchiveLimits(truncated).ok, false, 'unreadable ZIP fails closed');
});
