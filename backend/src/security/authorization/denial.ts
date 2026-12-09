// Audited refusals inside transactions (AUDIT_AND_SECURITY_DESIGN §2.4).
//
// A policy refusal discovered INSIDE a transaction must be audited, but the
// transaction rolls back. Writing the DENIED row from inside the transaction on
// a second pool connection could exhaust the pool under load (each request
// holding one connection and waiting for another). So the refusal is thrown as
// an AuditedDenial, the transaction rolls back and releases its connection, and
// withDenialAudit() writes the DENIED row afterwards, then rethrows the
// client-facing DomainError.
import type { DomainError } from '../../platform/common/errors/domain-error';
import type { AuditEventInput, AuditService } from '../audit/audit.service';
import { errorFor, type Decision } from './decision';

export type DenialEvent = Omit<AuditEventInput, 'outcome' | 'reasonCode'>;

export class AuditedDenial extends Error {
  /** reasonCode: the audit row's reason when it differs from the client-facing code (a 404 that hides why). */
  constructor(readonly error: DomainError, readonly event: DenialEvent, readonly reasonCode?: string) {
    super(error.message);
    this.name = 'AuditedDenial';
  }
}

/** Throws an AuditedDenial for a non-ALLOW decision. */
export function requireAllowed(d: Decision, event: DenialEvent): void {
  if (d.kind !== 'ALLOW') throw new AuditedDenial(errorFor(d), event, d.reason);
}

/** Throws an AuditedDenial carrying a ready DomainError (for state refusals such as LAST_SUPER_ADMIN). */
export function refuse(error: DomainError, event: DenialEvent, reasonCode?: string): never {
  throw new AuditedDenial(error, event, reasonCode);
}

export async function withDenialAudit<T>(audit: AuditService, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (!(e instanceof AuditedDenial)) throw e;
    await audit.recordOutsideTransaction({ ...e.event, outcome: 'DENIED', reasonCode: e.reasonCode ?? e.error.code });
    throw e.error;
  }
}
