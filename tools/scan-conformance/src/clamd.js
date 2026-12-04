'use strict';
// Minimal clamd client (TCP, zINSTREAM / zVERSION / zPING). No dependencies.
// Reference implementation for the backend's scanning adapter: every failure
// mode resolves to a verdict the caller must treat as "not clean" (fail closed).
const net = require('node:net');

const CHUNK = 64 * 1024;

/**
 * Sends one null-terminated command and collects the full reply (clamd closes
 * the connection after replying). Rejects on connect error or timeout.
 */
function command(opts, cmd, writeBody) {
  const { host = '127.0.0.1', port = 3310, timeoutMs = 120000 } = opts;
  return new Promise((resolve, reject) => {
    const sock = net.createConnection({ host, port });
    const chunks = [];
    let settled = false;
    const done = (err, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      sock.destroy();
      if (err) reject(err); else resolve(val);
    };
    const timer = setTimeout(() => done(Object.assign(new Error('clamd timeout'), { code: 'SCAN_TIMEOUT' })), timeoutMs);
    sock.on('error', (e) => done(Object.assign(new Error(`clamd connection error: ${e.code || e.message}`), { code: 'SCAN_UNAVAILABLE', cause: e.code })));
    sock.on('data', (d) => chunks.push(d));
    sock.on('end', () => done(null, Buffer.concat(chunks).toString('utf8').replace(/\0/g, '\n').trim()));
    sock.on('connect', async () => {
      try {
        sock.write(`z${cmd}\0`);
        if (writeBody) await writeBody(sock);
      } catch (e) {
        // clamd may close early (e.g. size limit); the reply still explains why.
        if (!settled && e.code !== 'EPIPE' && e.code !== 'ECONNRESET') done(e);
      }
    });
  });
}

function writeAsync(sock, buf) {
  return new Promise((resolve, reject) => {
    if (sock.destroyed || !sock.writable) return reject(Object.assign(new Error('socket closed'), { code: 'EPIPE' }));
    sock.write(buf, (err) => (err ? reject(err) : resolve()));
  });
}

/** Streams a Buffer or async-iterable of Buffers to clamd with INSTREAM framing. */
async function instream(opts, source) {
  return command(opts, 'INSTREAM', async (sock) => {
    const iterable = Buffer.isBuffer(source) ? [source] : source;
    for await (const piece of iterable) {
      for (let off = 0; off < piece.length; off += CHUNK) {
        const part = piece.subarray(off, off + CHUNK);
        const len = Buffer.alloc(4);
        len.writeUInt32BE(part.length);
        await writeAsync(sock, Buffer.concat([len, part]));
      }
    }
    await writeAsync(sock, Buffer.alloc(4)); // zero-length chunk = end of stream
  });
}

const ping = (opts) => command({ timeoutMs: 5000, ...opts }, 'PING');
const version = (opts) => command({ timeoutMs: 5000, ...opts }, 'VERSION');

module.exports = { instream, ping, version, command };
