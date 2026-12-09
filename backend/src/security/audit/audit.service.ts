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
import { codePointLength } from '../../platform/common/validation/max-code-points';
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
  'department.update': ['fields', 'nameBefore', 'nameAfter', 'descriptionBefore', 'descriptionAfter', 'permission'],
  'department.deactivate': ['reason', 'permission'],
  'department.reactivate': ['reason', 'permission'],
  'department.membership_add': ['membershipId', 'departmentId', 'userId', 'reinstated', 'permission'],
  'department.membership_end': ['membershipId', 'departmentId', 'userId', 'reason', 'cause', 'rolesRevoked', 'primaryCleared', 'permission'],
  'system.bootstrap_super_admin': ['username', 'stage', 'idpError'],
  // Phase 7 (M1 design §7.1, approved 2026-12-08). Flat keys with a `fields` list (Δ4).
  // No LONG_STRING_LIMITS entry: descriptions and reasons are cut at 500 in the audit copy
  // only; cases and case_events keep the complete text.
  'case.create': ['referenceNumber', 'categoryCode', 'priority', 'permission'],
  'case.read': ['permission'],
  'case.update': ['fields', 'titleBefore', 'titleAfter', 'descriptionBefore', 'descriptionAfter', 'categoryBefore', 'categoryAfter', 'priorityBefore', 'priorityAfter', 'permission'],
  'case.status_change': ['statusBefore', 'statusAfter', 'reason', 'permission'],
  'case.archive': ['reason', 'permission'],
  'case.reopen': ['reason', 'wasArchived', 'permission'],
  'case.member_add': ['memberId', 'userId', 'caseRole', 'viaDepartmentId', 'crossDepartment', 'permission'],
  'case.member_role_change': ['memberIdBefore', 'memberIdAfter', 'userId', 'caseRoleBefore', 'caseRoleAfter', 'responsibilityChanged', 'permission'],
  'case.member_remove': ['memberId', 'userId', 'caseRole', 'reason', 'permission'],
  'case.lead_assign': ['previousLeadUserId', 'newLeadUserId', 'previousLeadOutcome', 'viaDepartmentId', 'reason', 'permission'],
  'category.create': ['code', 'name', 'permission'],
  'category.update': ['fields', 'nameBefore', 'nameAfter', 'descriptionBefore', 'descriptionAfter', 'isActiveBefore', 'isActiveAfter', 'sortOrderBefore', 'sortOrderAfter', 'permission'],
} as const satisfies Record<string, readonly string[]>;

export type AuditAction = keyof typeof METADATA_ALLOW_LIST;

/**
 * Actions recorded only as refusals (AUDIT_AND_SECURITY_DESIGN §2.2): successful reads of
 * metadata are not audited by design. A SUCCESS or FAILURE row for one is a coding error.
 * user.read and department.read approved 2026-12-07 (M1–M4 audit); case.read approved with the
 * Phase 7 M1 design (2026-12-08): every refused read of a case, its members or its history.
 */
export const DENIED_ONLY_ACTIONS: ReadonlySet<AuditAction> = new Set<AuditAction>(['user.read', 'department.read', 'case.read']);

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
  /** Context column: the case the action concerns (Phase 7). No foreign key, so a refused id can be recorded. */
  caseId?: string | null;
  metadata?: Record<string, unknown>;
}

const MAX_STRING = 500;

/**
 * Narrow, action-specific exceptions to MAX_STRING (approved 2026-12-08). A key listed here
 * may hold a string up to its own limit, but only for that action, and only as a top-level
 * value (array elements keep MAX_STRING). The type ties every key to the action's
 * allow-list, so an exception can never name a key the action is not allowed to record.
 *
 * department.update descriptionBefore / descriptionAfter: the full description (the API
 * accepts at most 2000 characters, UpdateDepartmentDto) so a change is audited without loss.
 * A longer value is refused, never cut: recording part of it would silently lose evidence.
 */
type LongStringLimits = { readonly [A in AuditAction]?: Readonly<Partial<Record<(typeof METADATA_ALLOW_LIST)[A][number], number>>> };
export const LONG_STRING_LIMITS: LongStringLimits = {
  'department.update': { descriptionBefore: 2000, descriptionAfter: 2000 },
};

/** A value above its action-specific limit (LONG_STRING_LIMITS). A coding error: the API limits prevent it. */
export class AuditMetadataTooLongError extends Error {
  constructor(readonly action: AuditAction, readonly key: string, readonly limit: number) {
    super(`audit metadata ${action}.${key} exceeds ${limit} characters`);
    this.name = 'AuditMetadataTooLongError';
  }
}

/**
 * Keeps allow-listed keys only; strings truncated to MAX_STRING, except the action-specific
 * keys in LONG_STRING_LIMITS, which are kept whole up to their limit and refused above it
 * (AuditMetadataTooLongError); only primitives, null and arrays of primitives. null is kept
 * at the top level so before/after states such as "no primary department" are recorded
 * (rule 5), not silently dropped.
 */
export function sanitizeMetadata(action: AuditAction, metadata: Record<string, unknown> | undefined): Prisma.InputJsonObject | undefined {
  if (!metadata) return undefined;
  const allowed = new Set<string>(METADATA_ALLOW_LIST[action]);
  const long = (LONG_STRING_LIMITS[action] ?? {}) as Readonly<Record<string, number | undefined>>;
  const clean = (v: unknown): Prisma.InputJsonValue | undefined => {
    // Cut at code points, never inside a surrogate pair (a lone surrogate is invalid in jsonb).
    if (typeof v === 'string') return codePointLength(v) <= MAX_STRING ? v : Array.from(v).slice(0, MAX_STRING).join('');
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    if (typeof v === 'boolean') return v;
    if (Array.isArray(v)) return v.slice(0, 50).map(clean).filter((x): x is Prisma.InputJsonValue => x !== undefined);
    return undefined;
  };
  const out: Record<string, Prisma.InputJsonValue | null> = {};
  for (const [k, v] of Object.entries(metadata)) {
    if (!allowed.has(k)) continue;
    if (v === null) { out[k] = null; continue; }
    const limit = long[k];
    if (limit !== undefined && typeof v === 'string') {
      // Code points, as the API validator and VARCHAR(2000) count them (not UTF-16 units: an emoji is 2).
      if (codePointLength(v) > limit) throw new AuditMetadataTooLongError(action, k, limit);
      out[k] = v;
      continue;
    }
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
      caseId: event.caseId ?? null,
      requestId: ctx?.requestId ?? null,
      ipAddress: ctx?.ip ?? null,
      userAgent: ctx?.userAgent ?? null,
      httpMethod: ctx?.method ?? null,
      route: ctx?.route?.slice(0, 255) ?? null,
      metadata: sanitizeMetadata(event.action, event.metadata),
    };
  }
}
