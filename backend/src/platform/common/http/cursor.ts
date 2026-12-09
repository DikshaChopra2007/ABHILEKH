// Opaque, HMAC-signed cursors for keyset pagination (API_DESIGN §1.3).
//
//   cursor = base64url(JSON payload) "." base64url(HMAC-SHA256(key, scope "\n" payload))
//
// The scope (for example "case-history:<caseId>") is signed but not sent, so a cursor issued
// for one list is refused on another. A cursor that is malformed, tampered with or signed with
// another key (a restart without CURSOR_SIGNING_KEY) → 400 INVALID_CURSOR. The payload holds
// only the position (the last id), never anything the caller may not already see.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { DomainError } from '../errors/domain-error';

export class InvalidCursorError extends DomainError {
  constructor() {
    super('INVALID_CURSOR', 400, 'Invalid cursor', 'The cursor is not valid. Start again from the first page.');
  }
}

const mac = (key: Buffer, scope: string, body: string): Buffer => createHmac('sha256', key).update(`${scope}\n${body}`).digest();

export function signCursor(key: Buffer, scope: string, position: Record<string, string | number>): string {
  const body = Buffer.from(JSON.stringify(position), 'utf8').toString('base64url');
  return `${body}.${mac(key, scope, body).toString('base64url')}`;
}

/** Returns the signed position, or throws InvalidCursorError. */
export function verifyCursor(key: Buffer, scope: string, cursor: string): Record<string, unknown> {
  const parts = cursor.split('.');
  if (parts.length !== 2 || !/^[A-Za-z0-9_-]+$/.test(parts[0]) || !/^[A-Za-z0-9_-]+$/.test(parts[1])) throw new InvalidCursorError();
  const expected = mac(key, scope, parts[0]);
  const given = Buffer.from(parts[1], 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw new InvalidCursorError();
  try {
    const v: unknown = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>;
  } catch { /* fall through */ }
  throw new InvalidCursorError();
}
