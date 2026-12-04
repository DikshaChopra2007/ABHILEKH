'use strict';
// Fail-closed archive limits for ZIP-based uploads (DOCX/XLSX/PPTX/ODF, which
// are ZIP containers). Added after T-SCAN-07: ClamAV 1.4.7 silently skips a ZIP
// member larger than MaxFileSize / MaxScanSize and still answers "OK", even
// with AlertExceedsMax enabled. Anything ClamAV would skip must therefore be
// rejected here as "could not be fully scanned".
//
// Sizes are MEASURED by inflating each member with a hard output cap; declared
// sizes in the headers are never trusted (they can be forged).
const zlib = require('node:zlib');

const DEFAULTS = {
  maxMemberBytes: 101 * 1024 * 1024, // = clamd MaxFileSize
  maxTotalBytes: 400 * 1024 * 1024,  // = clamd MaxScanSize
  maxEntries: 10000,                 // = clamd MaxFiles
  maxDepth: 4,                       // nested ZIPs inspected; deeper nesting = incomplete
};

class LimitError extends Error {
  constructor(reason, detail) { super(`${reason}: ${detail}`); this.reason = reason; }
}

const isZip = (buf) => buf.length >= 4 && buf.readUInt32LE(0) === 0x04034b50;

function centralDirectory(buf) {
  const min = Math.max(0, buf.length - 22 - 0xffff);
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      const count = buf.readUInt16LE(i + 10);
      const offset = buf.readUInt32LE(i + 16);
      if (count === 0xffff || offset === 0xffffffff) throw new LimitError('ARCHIVE_UNSUPPORTED', 'ZIP64');
      return { count, offset };
    }
  }
  throw new LimitError('ARCHIVE_UNREADABLE', 'no end of central directory');
}

function inspect(buf, opts, state, depth) {
  if (depth > opts.maxDepth) throw new LimitError('ARCHIVE_TOO_DEEP', `nesting > ${opts.maxDepth}`);
  const { count, offset } = centralDirectory(buf);
  let off = offset;
  for (let k = 0; k < count; k++) {
    if (off + 46 > buf.length || buf.readUInt32LE(off) !== 0x02014b50) throw new LimitError('ARCHIVE_UNREADABLE', 'bad central directory');
    const flags = buf.readUInt16LE(off + 8);
    const method = buf.readUInt16LE(off + 10);
    const csize = buf.readUInt32LE(off + 20);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const localOff = buf.readUInt32LE(off + 42);
    const name = buf.toString('utf8', off + 46, off + 46 + nameLen);
    off += 46 + nameLen + extraLen + commentLen;

    if (++state.entries > opts.maxEntries) throw new LimitError('ARCHIVE_TOO_MANY_ENTRIES', `> ${opts.maxEntries}`);
    if (flags & 0x0001) throw new LimitError('ARCHIVE_ENCRYPTED', name);
    if (localOff + 30 > buf.length || buf.readUInt32LE(localOff) !== 0x04034b50) throw new LimitError('ARCHIVE_UNREADABLE', name);
    const dataStart = localOff + 30 + buf.readUInt16LE(localOff + 26) + buf.readUInt16LE(localOff + 28);
    const body = buf.subarray(dataStart, dataStart + csize);

    let data;
    if (method === 0) data = body;
    else if (method === 8) {
      try {
        data = zlib.inflateRawSync(body, { maxOutputLength: opts.maxMemberBytes + 1 });
      } catch (e) {
        if (e.code === 'ERR_BUFFER_TOO_LARGE' || e instanceof RangeError) throw new LimitError('ARCHIVE_MEMBER_TOO_LARGE', name);
        throw new LimitError('ARCHIVE_UNREADABLE', `${name}: ${e.code || e.message}`);
      }
    } else throw new LimitError('ARCHIVE_UNSUPPORTED', `${name}: method ${method}`);

    if (data.length > opts.maxMemberBytes) throw new LimitError('ARCHIVE_MEMBER_TOO_LARGE', name);
    state.totalBytes += data.length;
    if (state.totalBytes > opts.maxTotalBytes) throw new LimitError('ARCHIVE_TOO_LARGE_EXPANDED', `> ${opts.maxTotalBytes}`);
    if (isZip(data)) inspect(data, opts, state, depth + 1);
  }
}

/** Returns { ok: true, stats } or { ok: false, reason, detail }. Non-ZIP input is ok (not applicable). */
function checkArchiveLimits(buf, options = {}) {
  if (!isZip(buf)) return { ok: true, applicable: false };
  const opts = { ...DEFAULTS, ...options };
  const state = { entries: 0, totalBytes: 0 };
  try {
    inspect(buf, opts, state, 1);
    return { ok: true, applicable: true, stats: state };
  } catch (e) {
    if (e instanceof LimitError) return { ok: false, applicable: true, reason: e.reason, detail: e.message };
    return { ok: false, applicable: true, reason: 'ARCHIVE_UNREADABLE', detail: e.message };
  }
}

module.exports = { checkArchiveLimits, DEFAULTS };
