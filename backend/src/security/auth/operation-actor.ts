// Who performs an administrative operation: a user over HTTP (Phase 6) or
// SYSTEM (the operator CLI). Carried into audit rows and membership history.
import type { AuditActorInput } from '../audit/audit.service';
import type { Actor } from './actor';

export type OperationActor = AuditActorInput & ({ type: 'USER'; userId: string } | { type: 'SYSTEM' });

/** The HTTP actor as an OperationActor, keeping subject, username and session for audit. */
export const operationActorOf = (a: Actor): OperationActor =>
  ({ type: 'USER', userId: a.userId, subject: a.keycloakSubject, username: a.username, sessionId: a.sessionId });

/** History actor columns (CHECK: actor_user_id NULL exactly when SYSTEM). */
export const historyActor = (by: OperationActor) =>
  by.type === 'USER' ? { actorType: 'USER' as const, actorUserId: by.userId } : { actorType: 'SYSTEM' as const, actorUserId: null };

export const actorUserId = (by: OperationActor): string | null => (by.type === 'USER' ? by.userId : null);
