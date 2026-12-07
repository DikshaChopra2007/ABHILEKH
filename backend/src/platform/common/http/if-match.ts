// Optimistic concurrency (API_DESIGN §1.5): mutating a versioned resource
// requires `If-Match: "<rowVersion>"`. Missing → 428; stale → 412. The
// response carries `ETag: "<rowVersion>"`.
import { DomainError, PreconditionFailedError } from '../errors/domain-error';

export class PreconditionRequiredError extends DomainError {
  constructor() {
    super('PRECONDITION_REQUIRED', 428, 'Precondition required', 'Send If-Match with the current version (the ETag of your last read).');
  }
}

/** Parses `If-Match` into a row version. Accepts `"3"`, `W/"3"` and `3`. */
export function parseIfMatch(header: string | string[] | undefined): number {
  const raw = Array.isArray(header) ? header[0] : header;
  if (raw === undefined || raw.trim() === '') throw new PreconditionRequiredError();
  const m = /^\s*(?:W\/)?"?(\d{1,9})"?\s*$/.exec(raw);
  if (!m) throw new PreconditionFailedError();
  return Number(m[1]);
}

export const etag = (rowVersion: number) => `"${rowVersion}"`;
