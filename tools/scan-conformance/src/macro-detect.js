'use strict';
// Structural macro detection, independent of ClamAV signatures (Q-08: macro
// documents are flagged and never previewed, but are not malware by default).
//
//  - OOXML (docx/xlsx/pptx and the macro-enabled variants): a ZIP entry named
//    ".../vbaProject.bin" or a content type containing "macroEnabled".
//  - ODF (odt/ods/odp): entries under "Basic/" or "Scripts/".
//  - OLE2 (legacy doc/xls/ppt): a directory entry named "_VBA_PROJECT", "VBA"
//    or "Macros" (UTF-16LE names in the compound-file directory).
// The detector reads only the ZIP central directory / OLE2 names; it never
// executes or decompresses document content.

const OLE2_MAGIC = Buffer.from('d0cf11e0a1b11ae1', 'hex');
const utf16 = (s) => Buffer.from(s, 'utf16le');
const OLE2_MACRO_NAMES = ['_VBA_PROJECT', 'VBA', 'Macros'].map((n) => ({ n, b: Buffer.concat([utf16(n), Buffer.alloc(2)]) }));

/** Lists ZIP entry names from the central directory (no decompression). Returns null if not a readable ZIP. */
function zipEntryNames(buf) {
  if (buf.length < 22 || buf.readUInt32LE(0) !== 0x04034b50) return null;
  // End of central directory: search backwards (comment up to 64 KiB).
  const min = Math.max(0, buf.length - 22 - 0xffff);
  let eocd = -1;
  for (let i = buf.length - 22; i >= min; i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) return null;
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const names = [];
  for (let k = 0; k < count; k++) {
    if (off + 46 > buf.length || buf.readUInt32LE(off) !== 0x02014b50) return null;
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    names.push(buf.toString('utf8', off + 46, off + 46 + nameLen));
    off += 46 + nameLen + extraLen + commentLen;
  }
  return names;
}

function detectMacros(buf, filename = '') {
  if (buf.subarray(0, 8).equals(OLE2_MAGIC)) {
    const hits = OLE2_MACRO_NAMES.filter(({ b }) => buf.indexOf(b) >= 0).map(({ n }) => n);
    return { present: hits.length > 0, container: 'OLE2', sources: hits.length ? ['structure'] : [], indicators: hits };
  }
  const names = zipEntryNames(buf);
  if (names) {
    const indicators = names.filter((n) => /(^|\/)vbaProject\.bin$/i.test(n) || /^(Basic|Scripts)\//.test(n));
    const ctIdx = names.indexOf('[Content_Types].xml');
    // Content type text is compressed, so it is not inspected here; vbaProject.bin is the reliable marker.
    const ext = /\.(docm|xlsm|pptm|dotm|xltm|potm|ppsm|xlam|ppam)$/i.test(filename);
    if (ext) indicators.push(`extension:${filename.split('.').pop().toLowerCase()}`);
    return { present: indicators.length > 0, container: ctIdx >= 0 ? 'OOXML' : 'ZIP', sources: indicators.length ? ['structure'] : [], indicators };
  }
  return { present: false, container: 'OTHER', sources: [], indicators: [] };
}

module.exports = { detectMacros, zipEntryNames };
