'use strict';
// Scan policy for ABHILEKH uploads (Q-08). Pure functions, unit-tested; the
// backend's scanning adapter is to implement the same rules.
//
// Outcomes:
//   ACCEPT             clean, no macros: normal processing (preview allowed)
//   ACCEPT_NO_PREVIEW  clean but contains macros: kept, flagged, never previewed
//   REJECT_MALWARE     a malware signature matched: rejected, staging object deleted, audited
//   REJECT_INCOMPLETE  the file could not be fully scanned (limits, encryption, timeout,
//                      size): rejected — never treated as clean
//   REJECT_UNAVAILABLE scanning is required but clamd is unreachable, errors, or its
//                      definitions are older than the rejection threshold (fail closed)
const clamd = require('./clamd');
const { detectMacros } = require('./macro-detect');
const { checkArchiveLimits } = require('./archive-limits');

// Heuristic names that mean "the scan did not cover the whole file".
const INCOMPLETE_PATTERNS = [/^Heuristics\.Limits\.Exceeded/, /^Heuristics\.Encrypted/, /^Heuristics\.Broken/];
// Heuristic names that only report macro presence (not malware).
const MACRO_PATTERNS = [/^Heuristics\.OLE2\.ContainsMacros/];

/** Parses a clamd INSTREAM reply into { kind, signatures, raw }. */
function parseReply(raw) {
  const lines = String(raw).split('\n').map((l) => l.trim()).filter(Boolean);
  const signatures = [];
  let error = null; let ok = false;
  for (const line of lines) {
    let m;
    if ((m = /^stream: (.+) FOUND$/.exec(line))) signatures.push(m[1]);
    else if (/^stream: OK$/.test(line)) ok = true;
    else if (/ERROR$/.test(line)) error = line;
    else error = error || `unexpected reply: ${line}`;
  }
  if (error) return { kind: 'ERROR', signatures, error, raw };
  if (signatures.length) return { kind: 'FOUND', signatures, raw };
  if (ok) return { kind: 'OK', signatures, raw };
  return { kind: 'ERROR', signatures, error: 'empty reply', raw };
}

/** Classifies parsed signatures: malware wins over incomplete, incomplete over macro. */
function classifySignatures(signatures) {
  const malware = []; const incomplete = []; const macro = [];
  for (const s of signatures) {
    if (MACRO_PATTERNS.some((p) => p.test(s))) macro.push(s);
    else if (INCOMPLETE_PATTERNS.some((p) => p.test(s))) incomplete.push(s);
    else malware.push(s); // any other match, including other Heuristics.*, is treated as malware
  }
  return { malware, incomplete, macro };
}

/**
 * Parses the clamd VERSION reply, e.g. "ClamAV 1.4.7/27840/Wed Dec  3 08:24:01 2026",
 * and grades definition freshness against configurable thresholds (hours).
 */
function gradeDefinitions(versionReply, { warnHours, rejectHours, now = new Date() }) {
  const m = /^ClamAV ([^/]+)\/(\d+)\/(.+)$/.exec(String(versionReply).trim());
  if (!m) return { status: 'REJECT', reason: 'DEFINITIONS_UNKNOWN', raw: versionReply };
  const builtAt = new Date(`${m[3].replace(/\s+/g, ' ')} UTC`);
  if (Number.isNaN(builtAt.getTime())) return { status: 'REJECT', reason: 'DEFINITIONS_UNKNOWN', raw: versionReply };
  const ageHours = (now - builtAt) / 3.6e6;
  const base = { engine: m[1], dailyVersion: Number(m[2]), builtAt: builtAt.toISOString(), ageHours: Number(ageHours.toFixed(1)) };
  if (ageHours > rejectHours) return { ...base, status: 'REJECT', reason: 'DEFINITIONS_TOO_OLD' };
  if (ageHours > warnHours) return { ...base, status: 'WARN', reason: 'DEFINITIONS_STALE' };
  return { ...base, status: 'OK' };
}

/** Loads policy settings from the environment (names match INFRASTRUCTURE_DESIGN §8). */
function configFromEnv(env = process.env) {
  const num = (k, d) => (env[k] === undefined || env[k] === '' ? d : Number(env[k]));
  const cfg = {
    mode: env.SCAN_MODE || 'required', // 'required' | 'disabled'
    host: env.CLAMAV_HOST || '127.0.0.1',
    port: num('CLAMAV_PORT', 3310),
    timeoutMs: num('SCAN_TIMEOUT_MS', 120000),
    maxBytes: num('UPLOAD_MAX_BYTES', 100 * 1024 * 1024),
    defsWarnHours: num('SCAN_DEFS_WARN_HOURS', 24),
    defsRejectHours: num('SCAN_DEFS_REJECT_HOURS', 72),
  };
  if (!['required', 'disabled'].includes(cfg.mode)) throw new Error(`Invalid SCAN_MODE ${cfg.mode}`);
  if (!(cfg.defsWarnHours > 0 && cfg.defsRejectHours >= cfg.defsWarnHours)) throw new Error('Need 0 < SCAN_DEFS_WARN_HOURS <= SCAN_DEFS_REJECT_HOURS');
  return cfg;
}

/**
 * Full decision for one upload. `content` is a Buffer (the backend will stream
 * from staging; buffers keep this reference simple). Never throws for scanner
 * problems: they become REJECT_UNAVAILABLE / REJECT_INCOMPLETE.
 */
async function scanUpload(content, cfg, { filename = '' } = {}) {
  const macro = detectMacros(content, filename);
  const result = { outcome: null, reasons: [], signatures: [], macro, definitions: null, warnings: [] };

  if (content.length > cfg.maxBytes) {
    return { ...result, outcome: 'REJECT_INCOMPLETE', reasons: ['FILE_TOO_LARGE'] };
  }
  // ClamAV silently skips oversized ZIP members (T-SCAN-07), so ZIP containers
  // are checked structurally first; anything it would skip is "incomplete".
  const archive = checkArchiveLimits(content);
  if (!archive.ok) {
    return { ...result, outcome: 'REJECT_INCOMPLETE', reasons: [archive.reason], detail: archive.detail };
  }
  if (cfg.mode === 'disabled') {
    // Explicit local-development mode only: never "clean", always NOT_SCANNED.
    return { ...result, outcome: macro.present ? 'ACCEPT_NO_PREVIEW' : 'ACCEPT', reasons: ['NOT_SCANNED'] };
  }

  const opts = { host: cfg.host, port: cfg.port, timeoutMs: cfg.timeoutMs };
  try {
    result.definitions = gradeDefinitions(await clamd.version(opts), { warnHours: cfg.defsWarnHours, rejectHours: cfg.defsRejectHours });
  } catch (e) {
    return { ...result, outcome: 'REJECT_UNAVAILABLE', reasons: [e.code || 'SCAN_UNAVAILABLE'] };
  }
  if (result.definitions.status === 'REJECT') {
    return { ...result, outcome: 'REJECT_UNAVAILABLE', reasons: [result.definitions.reason] };
  }
  if (result.definitions.status === 'WARN') result.warnings.push(result.definitions.reason);

  let reply;
  try {
    reply = parseReply(await clamd.instream(opts, content));
  } catch (e) {
    const code = e.code === 'SCAN_TIMEOUT' ? 'SCAN_TIMEOUT' : 'SCAN_UNAVAILABLE';
    return { ...result, outcome: code === 'SCAN_TIMEOUT' ? 'REJECT_INCOMPLETE' : 'REJECT_UNAVAILABLE', reasons: [code] };
  }
  result.signatures = reply.signatures;
  if (reply.kind === 'ERROR') {
    const sizeLimit = /size limit exceeded/i.test(reply.error);
    return { ...result, outcome: sizeLimit ? 'REJECT_INCOMPLETE' : 'REJECT_UNAVAILABLE', reasons: [sizeLimit ? 'SCAN_SIZE_LIMIT' : 'SCAN_ERROR'], detail: reply.error };
  }
  const cls = classifySignatures(reply.signatures);
  if (cls.malware.length) return { ...result, outcome: 'REJECT_MALWARE', reasons: ['MALWARE_DETECTED'] };
  if (cls.incomplete.length) return { ...result, outcome: 'REJECT_INCOMPLETE', reasons: ['SCAN_INCOMPLETE'] };
  if (cls.macro.length) result.macro = { ...result.macro, present: true, sources: [...(result.macro.sources || []), 'clamav'] };
  return { ...result, outcome: result.macro.present ? 'ACCEPT_NO_PREVIEW' : 'ACCEPT', reasons: result.macro.present ? ['MACROS_PRESENT'] : [] };
}

module.exports = { parseReply, classifySignatures, gradeDefinitions, configFromEnv, scanUpload };
