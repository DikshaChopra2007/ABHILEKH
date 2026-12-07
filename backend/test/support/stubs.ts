// TEST-ONLY in-process protocol stubs for the ISOLATED PHASE 6 TEST STACK
// (PHASE_6_TEST_ISOLATION_DESIGN.md §4, Option B). They replace the dev object
// store and dev ClamAV, which Phase 6 tests must never contact.
//
// S3 stub: exactly the readiness calls of storage/src/evidence-store.ts
//   GET  /{evidence}?object-lock   -> Object Lock enabled, GOVERNANCE default retention
//   PUT  /{staging}/uploads/<id>   -> 200 (probe object; nothing is kept)
//   DELETE /{staging}/uploads/<id> -> 204
// Anything else answers 501, so an unexpected call fails loudly.
// clamd stub: answers zPING\0 with PONG\0.
//
// What they do NOT prove: the S3 wire format beyond these three calls, Object
// Lock enforcement, signature checking, or real malware scanning. The Phase 4
// conformance suites remain the real-service proof (design §4).
import http from 'node:http';
import net from 'node:net';
import type { AddressInfo } from 'node:net';

export interface Stub { port: number; requests: () => number; close: () => Promise<void> }

export async function startS3ReadinessStub(buckets: { evidence: string; staging: string }): Promise<Stub> {
  let count = 0;
  const server = http.createServer((req, res) => {
    count++;
    const url = new URL(req.url ?? '/', 'http://stub');
    // Path-style: "/<bucket>/" (bucket operations, trailing slash) or "/<bucket>/<key...>".
    const [, bucket, ...rest] = url.pathname.split('/');
    const key = rest.filter((p) => p !== '');
    req.resume();
    req.on('end', () => {
      if (req.method === 'GET' && bucket === buckets.evidence && url.searchParams.has('object-lock') && key.length === 0) {
        res.writeHead(200, { 'content-type': 'application/xml' }).end(
          '<?xml version="1.0" encoding="UTF-8"?><ObjectLockConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/">'
          + '<ObjectLockEnabled>Enabled</ObjectLockEnabled><Rule><DefaultRetention><Mode>GOVERNANCE</Mode><Days>1</Days></DefaultRetention></Rule>'
          + '</ObjectLockConfiguration>');
      } else if (req.method === 'PUT' && bucket === buckets.staging && key[0] === 'uploads') {
        res.writeHead(200, { etag: '"d41d8cd98f00b204e9800998ecf8427e"' }).end();
      } else if (req.method === 'DELETE' && bucket === buckets.staging && key[0] === 'uploads') {
        res.writeHead(204).end();
      } else {
        res.writeHead(501, { 'content-type': 'application/xml' }).end('<Error><Code>NotImplemented</Code><Message>test stub</Message></Error>');
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return {
    port: (server.address() as AddressInfo).port,
    requests: () => count,
    close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }),
  };
}

export async function startClamdStub(): Promise<Stub> {
  let count = 0;
  const sockets = new Set<net.Socket>();
  const server = net.createServer((s) => {
    sockets.add(s);
    s.on('close', () => sockets.delete(s));
    let buf = '';
    s.on('data', (d) => {
      buf += d.toString('latin1');
      if (buf.includes('\0')) {
        count++;
        if (buf.startsWith('zPING\0')) s.end('PONG\0'); else s.end('UNKNOWN COMMAND\0');
      }
    });
    s.on('error', () => undefined);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return {
    port: (server.address() as AddressInfo).port,
    requests: () => count,
    close: () => new Promise<void>((r) => { for (const s of sockets) s.destroy(); server.close(() => r()); }),
  };
}
