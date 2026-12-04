'use strict';
// Synthetic test files, built in memory at run time. Nothing is written to
// disk, so host antivirus never sees the EICAR test string in a file.
const zlib = require('node:zlib');
const crypto = require('node:crypto');

// The standard EICAR anti-malware test string (harmless by definition),
// assembled from parts so this source file itself is not a test signature.
function eicar() {
  const parts = ['X5O!P%@AP[4\\PZX54(P^)7CC)7}$', 'EICAR-STANDARD-ANTIVIRUS', '-TEST-FILE!$H+H*'];
  return Buffer.from(parts.join(''), 'ascii');
}

/**
 * Minimal ZIP writer. entries: [{ name, data, deflate?, encrypted? }].
 * `encrypted` sets the general-purpose "encrypted" flag (contents are random
 * bytes), which is enough for scanners to classify the entry as encrypted.
 */
function zip(entries) {
  const locals = []; const centrals = []; let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const raw = e.data;
    const body = e.deflate ? zlib.deflateRawSync(raw, { level: 9 }) : raw;
    const method = e.deflate ? 8 : 0;
    const flags = e.encrypted ? 0x0001 : 0;
    const crc = zlib.crc32(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8); local.writeUInt32LE(0, 10); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18); local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26); local.writeUInt16LE(0, 28);
    locals.push(local, name, body);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8); central.writeUInt16LE(method, 10); central.writeUInt32LE(0, 12);
    central.writeUInt32LE(crc, 16); central.writeUInt32LE(body.length, 20); central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(name.length, 28); central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += 30 + name.length + body.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

const CT_DOCX = '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>';
const DOC_XML = '<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Synthetic test document</w:t></w:r></w:p></w:body></w:document>';

function docx({ macro = false, extra = [] } = {}) {
  const entries = [
    { name: '[Content_Types].xml', data: Buffer.from(CT_DOCX), deflate: true },
    { name: 'word/document.xml', data: Buffer.from(DOC_XML), deflate: true },
  ];
  if (macro) entries.push({ name: 'word/vbaProject.bin', data: crypto.randomBytes(2048), deflate: true });
  return zip([...entries, ...extra]);
}

/** A minimal OLE2-shaped buffer: compound-file magic plus directory entry names. */
function ole2({ macro = false } = {}) {
  const header = Buffer.alloc(512);
  Buffer.from('d0cf11e0a1b11ae1', 'hex').copy(header, 0);
  const names = ['Root Entry', 'WordDocument', ...(macro ? ['Macros', 'VBA', '_VBA_PROJECT'] : [])];
  const dir = Buffer.concat(names.map((n) => { const e = Buffer.alloc(128); Buffer.from(n, 'utf16le').copy(e, 0); e.writeUInt16LE((n.length + 1) * 2, 64); return e; }));
  return Buffer.concat([header, dir, crypto.randomBytes(4096)]);
}

const MiB = 1024 * 1024;

module.exports = {
  eicar,
  zip,
  docx,
  ole2,
  clean: (n = 64 * 1024) => Buffer.concat([Buffer.from('%PDF-1.7\n% synthetic\n'), crypto.randomBytes(n)]),
  random: (n) => crypto.randomBytes(n),
  eicarInZip: () => zip([{ name: 'readme.txt', data: eicar() }]),
  eicarInDocm: () => docx({ macro: true, extra: [{ name: 'word/media/payload.bin', data: eicar() }] }),
  // 110 MiB of zeros compresses to ~110 KiB: exceeds clamd MaxFileSize (101M) once extracted.
  zipBombLite: () => zip([{ name: 'big.bin', data: Buffer.alloc(110 * MiB), deflate: true }]),
  encryptedZip: () => zip([{ name: 'secret.txt', data: crypto.randomBytes(4096), encrypted: true }]),
  MiB,
};
