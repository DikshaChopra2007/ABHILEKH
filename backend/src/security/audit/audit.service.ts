// Audit writing (BACKEND_DESIGN §11, AUDIT_AND_SECURITY_DESIGN §2).
//
// Phase 5 scope: the writer only, for authentication and user-lifecycle events.
// The query API, the full action catalogue and per-route denial auditing arrive
// with the phases that need them (Phase 9 owns the audit module as a whole).
//
//   record(tx, event)               inside the caller's transaction: if the audit
//                                   insert fails, the change rolls back (§2.7)
//   recordOutsideTransaction(event) own statement, for denials and auth events:
//                                   a failure is logged and never turns a denial
//                                   into success
//
// The request context (request ID, IP, user agent, method, route, principal)
// is filled in automatically. Metadata is allow-listed per action and
// truncated (§2.5): tokens, passwords and secrets have no key to travel in.
import { Injectable, Logger } from '@nestjs/common';
import type { Prisma } from 'abhilekh-database';
import { RequestContext } from '../../platform/common/context/request-context';
import { PrismaService } from '../../platform/database/prisma.service';

export type AuditOutcomeValue = 'SUCCESS' | 'FAILURE' | 'DENIED';

/** Allowed metadata keys per action. An action missing here cannot be recorded. */
const METADATA_ALLOW_LIST = {
  'auth.login': [],
  'auth.logout': ['idpSessionEnded'],
  'auth.token_rejected': ['check', 'suppressedSincePrevious'],
  'auth.access_denied': ['suppressedSincePrevious'],
  'user.provision': ['stage', 'username', 'idpError', 'departmentId', 'roles', 'permission'],
  'user.provision_retry': ['stage', 'idpError', 'linkedExisting', 'mismatch', 'permission'],
  'user.update': ['fields', 'primaryDepartmentBefore', 'primaryDepartmentAfter', 'self', 'idpSyncPending', 'permission'],
  'user.activate': ['reason', 'idpSyncPending', 'permission'],
  'user.deactivate': ['reason', 'sessionsEnded', 'idpSyncPending', 'membershipsEnded', 'rolesRevoked', 'primaryCleared', 'permission'],
  'user.credential_reset': ['actions', 'idpError', 'permission'],
  'user.idp_sync': ['enabled', 'emailSynced', 'idpError', 'permission'],
  'user.idp_sync_failed': ['operation', 'idpError'],
  // Phase 6: DENIED-only read actions, so a refused list or view names what was attempted (§2.4).
  'user.read': ['permission', 'departmentId'],
  'department.read': ['permission', 'departmentId'],
  'role.assign': ['role', 'departmentId', 'assignmentId', 'rolesBefore', 'rolesAfter', 'permission'],
  'role.revoke': ['role', 'departmentId', 'assignmentId', 'reason', 'cause', 'rolesBefore', 'rolesAfter', 'permission'],
  'department.create': ['code', 'name', 'permission'],
  'department.update': ['fields', 'nameBefore', 'nameAfter', 'permission'],
  'department.deactivate': ['reason', 'permission'],
  'department.reactivate': ['reason', 'permission'],
  'department.membership_add': ['membershipId', 'departmentId', 'userId', 'reinstated', 'permission'],
  'department.membership_end': ['membershipId', 'departmentId', 'userId', 'reason', 'rolesRevoked', 'primaryCleared', 'permission'],
  'system.bootstrap_super_admin': ['username', 'stage', 'idpError'],
} as const satisfies Record<string, readonly string[]>;

export type AuditAction = keyof typeof METADATA_ALLOW_LIST;

/**
 * Actions recorded only as refusals (AUDIT_AND_SECURITY_DESIGN §2.2): successful reads of
 * metadata are not audited by design. A SUCCESS or FAILURE row for one is a coding error.
 * user.read and department.read approved 2026-12-07 (M1–M4 audit).
 */
export const DENIED_ONLY_ACTIONS: ReadonlySet<AuditAction> = new Set<AuditAction>(['user.read', 'department.read']);

export interface AuditActorInput {
  type: 'USER' | 'SYSTEM' | 'ANONYMOUS';
  userId?: string;
  subject?: string;
  username?: string;
  sessionId?: string;
}

export interface AuditEventInput {
  action: AuditAction;
  outcome: AuditOutcomeValue;
  reasonCode?: string;
  /** Defaults to the request's principal (USER), or ANONYMOUS when there is none. */
  actor?: AuditActorInput;
  resourceType?: string;
  resourceId?: string;
  /** Context column: the department the action concerns (searchable trail, §2.1). */
  departmentId?: string | null;
  metadata?: Record<string, unknown>;
}

const MAX_STRING = 500;

/**
 * Keeps allow-listed keys only; strings truncated; only primitives, null and arrays of
 * primitives. null is kept at the top level so before/after states such as "no primary
 * department" are recorded (rule 5), not silently dropped.
 */
export function sanitizeMetadata(action: AuditAction, metadata: Record<string, unknown> | undefined): Prisma.InputJsonObject | undefined {
  if (!metadata) return undefined;
  const allowed = new Set<string>(METADATA_ALLOW_LIST[action]);
  const clean = (v: unknown): Prisma.InputJsonValue | undefined => {
    if (typeof v === 'string') return v.slice(0, MAX_STRING);
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    if (typeof v === 'boolean') return v;
    if (Array.isArray(v)) return v.slice(0, 50).map(clean).filter((x): x is Prisma.InputJsonValue => x !== undefined);
    return undefined;
  };
  const out: Record<string, Prisma.InputJsonValue | null> = {};
  for (const [k, v] of Object.entries(metadata)) {
    if (!allowed.has(k)) continue;
    if (v === null) { out[k] = null; continue; }
    const c = clean(v);
    if (c !== undefined) out[k] = c;
  }
  return Object.keys(out).length ? out : undefined;
}

type AuditWriter = Pick<Prisma.TransactionClient, 'auditEvent'>;

@Injectable()
export class AuditService {
  private readonly logger = new Logger('Audit');

  constructor(private readonly prisma: PrismaService) {}

  /** Inside the caller's transaction (mutations). Throws if the insert fails. */
  async record(tx: AuditWriter, event: AuditEventInput): Promise<void> {
    await tx.auditEvent.create({ data: this.toRow(event) });
  }

  /** Outside any transaction (denials, authentication events). Never throws. */
  async recordOutsideTransaction(event: AuditEventInput): Promise<boolean> {
    try {
      await this.prisma.client.auditEvent.create({ data: this.toRow(event) });
      return true;
    } catch (err) {
      this.logger.error({ action: event.action, outcome: event.outcome, err: { name: (err as Error).name, code: (err as { code?: string }).code } }, 'audit write failed');
      return false;
    }
  }

  private toRow(event: AuditEventInput): Prisma.AuditEventCreateInput {
    if (DENIED_ONLY_ACTIONS.has(event.action) && event.outcome !== 'DENIED') throw new Error(`audit action ${event.action} is DENIED-only`);
    const ctx = RequestContext.current();
    const p = ctx?.principal;
    const actor: AuditActorInput = event.actor ?? (p ? { type: 'USER', userId: p.userId, subject: p.subject, username: p.username, sessionId: p.sessionId } : { type: 'ANONYMOUS' });
    return {
      actorType: actor.type,
      actorUserId: actor.type === 'SYSTEM' ? null : actor.userId ?? null,
      actorSubject: actor.subject?.slice(0, 255) ?? null,
      actorUsername: actor.username?.slice(0, 64) ?? null,
      sessionId: actor.sessionId?.slice(0, 255) ?? null,
      action: event.action,
      outcome: event.outcome,
      reasonCode: event.reasonCode ?? null,
      resourceType: event.resourceType ?? null,
      resourceId: event.resourceId ?? null,
      departmentId: event.departmentId ?? null,
      requestId: ctx?.requestId ?? null,
      ipAddress: ctx?.ip ?? null,
      userAgent: ctx?.userAgent ?? null,
      httpMethod: ctx?.method ?? null,
      route: ctx?.route?.slice(0, 255) ?? null,
      metadata: sanitizeMetadata(event.action, event.metadata),
    };
  }
}
