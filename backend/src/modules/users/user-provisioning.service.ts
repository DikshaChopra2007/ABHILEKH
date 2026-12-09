// User provisioning and lifecycle (Workflow A: AUTHORIZATION_DESIGN §3,
// BACKEND_DESIGN §9 "Provision user" / "Deactivate user"; AUTH-004, AUTH-007).
//
// Keycloak owns authentication; ABHILEKH owns the application account and its
// status. ABHILEKH never stores or sees a password (Q-16).
//
//   provision: TX1  insert users (PENDING_PROVISIONING) + audit user.provision stage=REQUESTED
//              IdP  create the Keycloak user, attribute abhilekh_user_id = users.id
//              TX2  set keycloak_subject, ACTIVE        + audit user.provision stage=COMPLETED
//   If the IdP call or TX2 fails, the user stays PENDING_PROVISIONING and
//   retry() finishes it: it first looks the Keycloak user up BY THAT
//   ATTRIBUTE (never by username or email), so a retry can never create a
//   duplicate or adopt someone else's Keycloak account.
//
//   deactivate: D-15 (Phase 6): one TX under the Super Admin lock ends every
//               membership, revokes every grant, ACTIVE → DEACTIVATED, ends sessions;
//               then Keycloak disable + logout of all sessions (3 attempts).
//   activate:   DEACTIVATED → ACTIVE; nothing is restored (D-15): the user returns
//               with no memberships and no roles.
//
// No network call runs inside a transaction. HTTP endpoints for these
// operations need the permission layer and arrive in Phase 6; until then the
// operator CLI (src/cli/users.ts) is the only caller, with actor SYSTEM.
import { Inject, Injectable, Logger } from '@nestjs/common';
import { Prisma, type User } from 'abhilekh-database';
import { ConflictError, DependencyUnavailableError, ForbiddenError, NotVisibleError, ValidationError, type FieldError } from '../../platform/common/errors/domain-error';
import { PrismaService } from '../../platform/database/prisma.service';
import { IDENTITY_PROVIDER, IdentityProviderError, type IdentityProviderPort } from '../../platform/identity-provider/identity-provider.port';
import { AuditService } from '../../security/audit/audit.service';
import { canProvision, type TargetSnapshot } from '../../security/authorization/admin-rules';
import type { Decision } from '../../security/authorization/decision';
import { refuse, requireAllowed, withDenialAudit, type DenialEvent } from '../../security/authorization/denial';
import { ROLES, type RoleCode } from '../../security/authorization/roles';
import type { AuthorizationSubject } from '../../security/authorization/subject';
import { loadTargetSnapshot } from '../../security/authorization/target-snapshot';
import { RequestContext } from '../../platform/common/context/request-context';
import { takeSuperAdminLock, wouldRemoveLastSuperAdmin } from '../../security/authorization/super-admin-lock';
import { endMembershipInTx } from '../departments/memberships.service';
import { historyActor, type OperationActor } from '../../security/auth/operation-actor';
import { sameId } from '../../platform/common/validation/uuid';

export interface ProvisionInput {
  username: string;
  email: string;
  fullName: string;
  designation?: string;
  serviceNumber?: string;
}

export type { OperationActor } from '../../security/auth/operation-actor';

/** Where a new user is placed (API_DESIGN §4 POST /users). Written by TX1 only (R-11a). */
export interface Placement {
  departmentId: string | null;
  roles: RoleCode[];
  /** The HTTP actor whose authority is checked inside TX1 (canProvision); absent for the CLI. */
  actor?: AuthorizationSubject;
}

/** A policy run on the locked target inside the transaction; a refusal is audited DENIED. */
export type TargetPolicy = (target: TargetSnapshot) => Decision;

export interface ProvisionResult {
  user: User;
  /** True when the Keycloak step did not complete; retry() finishes it. */
  pending: boolean;
  idpError?: string;
}

export interface DeactivationResult extends LifecycleResult {
  /** Memberships ended and grants revoked by D-15 (M0b §9.1). */
  membershipsEnded: number;
  rolesRevoked: number;
}

export interface LifecycleResult {
  user: User;
  /** True when Keycloak could not be updated; the database status is authoritative regardless. */
  idpSyncPending: boolean;
}

export const USERNAME_PATTERN = /^[a-z0-9][a-z0-9._-]{2,63}$/;
// Pragmatic address check (the DB stores lowercase; Keycloak validates again).
const EMAIL_PATTERN = /^[^\s@]{1,64}@[^\s@]+\.[^\s@]+$/;
/** Q-16 (open): the person sets their own password at first login. */
export const INITIAL_REQUIRED_ACTIONS = ['UPDATE_PASSWORD'];
const IDP_ATTEMPTS = 3;

/** Keycloak's default user profile requires first and last name; ABHILEKH keeps one full name. */
export function splitName(fullName: string): { firstName: string; lastName: string } {
  const parts = fullName.trim().split(/\s+/);
  if (parts.length === 1) return { firstName: parts[0], lastName: parts[0] };
  return { firstName: parts.slice(0, -1).join(' '), lastName: parts[parts.length - 1] };
}

@Injectable()
export class UserProvisioningService {
  private readonly logger = new Logger('Users');

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    @Inject(IDENTITY_PROVIDER) private readonly idp: IdentityProviderPort,
  ) {}

  /**
   * TX1 writes the PENDING user and, with a placement, its membership, grants and history
   * (M0b §8.3: MEMBERSHIP_CREATED and ROLE_GRANTED, cause PROVISIONING). TX1 is one of the
   * two narrow writers of memberships and grants for a PENDING user (R-11a); it never calls
   * canGrantRole / canAddExistingMember, whose PENDING refusal has no bypass.
   */
  async provision(input: ProvisionInput, by: OperationActor, placement?: Placement): Promise<ProvisionResult> {
    const data = this.validate(input);
    const createdById = by.type === 'USER' ? by.userId : null;
    const departmentId = placement?.departmentId ?? null;
    const roles = [...new Set(placement?.roles ?? [])];
    const denial = { action: 'user.provision' as const, actor: by, resourceType: 'USER', departmentId, metadata: { username: data.username, departmentId, roles } };

    let user: User;
    try {
      user = await withDenialAudit(this.audit, () => this.prisma.client.$transaction(async (tx) => {
        let deptActive = true;
        if (departmentId !== null) {
          const d = await tx.$queryRaw<Array<{ status: string }>>`SELECT status::text AS status FROM departments WHERE id = ${departmentId}::uuid FOR SHARE`;
          if (!d.length) refuse(new NotVisibleError('DEPARTMENT_NOT_FOUND'), denial);
          deptActive = d[0].status === 'ACTIVE';
        }
        if (placement?.actor) requireAllowed(canProvision(placement.actor, departmentId, roles, deptActive), denial);
        else if (departmentId !== null && !deptActive) refuse(new ConflictError('DEPARTMENT_INACTIVE', 'The department is inactive.'), denial);
        if (departmentId === null && roles.some((r) => ROLES[r] !== 'PLATFORM')) {
          throw new ValidationError([{ field: 'departmentId', code: 'REQUIRED', message: 'department roles need a department' }]);
        }

        const u = await tx.user.create({ data: { ...data, createdById } });
        const rid = RequestContext.current()?.requestId ?? null;
        const who = historyActor(by);
        let membershipId: string | null = null;
        if (departmentId !== null) {
          membershipId = (await tx.departmentMembership.create({ data: { userId: u.id, departmentId, addedById: createdById } })).id;
          await tx.departmentMembershipHistory.create({ data: { membershipId, eventType: 'MEMBERSHIP_CREATED', cause: 'PROVISIONING', ...who, requestId: rid } });
        }
        for (const role of roles) {
          const dept = ROLES[role] === 'PLATFORM' ? null : departmentId;
          const g = await tx.userRoleAssignment.create({ data: { userId: u.id, roleCode: role, roleScope: ROLES[role], departmentId: dept, grantedById: createdById } });
          if (dept !== null && membershipId) {
            await tx.departmentMembershipHistory.create({ data: { membershipId, eventType: 'ROLE_GRANTED', roleAssignmentId: g.id, roleCode: role, cause: 'PROVISIONING', ...who, requestId: rid } });
          }
        }
        await this.audit.record(tx, {
          action: 'user.provision', outcome: 'SUCCESS', actor: by, resourceType: 'USER', resourceId: u.id, departmentId,
          metadata: { stage: 'REQUESTED', username: u.username, departmentId, roles },
        });
        return u;
      }, { timeout: 10_000 }));
    } catch (err) {
      throw await this.uniqueConflict(err, data);
    }

    return this.complete(user, by, 'user.provision');
  }

  /**
   * One-time Super Admin bootstrap (D-7, D-7a/b/c; M0b §16), CLI only. Under the Super Admin
   * lock: refuses if any ACTIVE or PENDING Super Admin exists (audited DENIED
   * SUPER_ADMIN_EXISTS); creates a NEW platform-only PENDING user with a SUPER_ADMIN grant
   * (granted_by NULL); then the Keycloak saga. A Keycloak failure leaves the user PENDING and
   * `retry` finishes it; the grant is already in place, and is the second narrow PENDING writer.
   */
  async bootstrapSuperAdmin(input: ProvisionInput, by: OperationActor & { type: 'SYSTEM' }): Promise<ProvisionResult> {
    const data = this.validate(input);
    const denial = { action: 'system.bootstrap_super_admin' as const, actor: by, resourceType: 'USER', metadata: { username: data.username, stage: 'REQUESTED' } };
    let user: User;
    try {
      user = await withDenialAudit(this.audit, () => this.prisma.client.$transaction(async (tx) => {
        await takeSuperAdminLock(tx); // first statement (M0b §9.4)
        const existing = await tx.$queryRaw<Array<{ id: string; status: string }>>`
          SELECT u.id, u.status::text AS status FROM user_role_assignments a JOIN users u ON u.id = a.user_id
          WHERE a.role_code = 'SUPER_ADMIN' AND a.revoked_at IS NULL AND u.status IN ('ACTIVE', 'PENDING_PROVISIONING')
          ORDER BY u.status DESC LIMIT 1`;
        if (existing.length) {
          const pending = existing[0].status === 'PENDING_PROVISIONING';
          refuse(new ConflictError('SUPER_ADMIN_EXISTS', pending
            ? `A Super Admin is waiting for provisioning; finish it with: npm run users -- retry --user-id ${existing[0].id}`
            : 'A Super Admin already exists; the bootstrap runs only once.'), denial);
        }
        const u = await tx.user.create({ data: { ...data, createdById: null } });
        const g = await tx.userRoleAssignment.create({ data: { userId: u.id, roleCode: 'SUPER_ADMIN', roleScope: 'PLATFORM', departmentId: null, grantedById: null } });
        await this.audit.record(tx, { action: 'user.provision', outcome: 'SUCCESS', actor: by, resourceType: 'USER', resourceId: u.id, metadata: { stage: 'REQUESTED', username: u.username, roles: ['SUPER_ADMIN'] } });
        await this.audit.record(tx, { action: 'role.assign', outcome: 'SUCCESS', actor: by, resourceType: 'USER', resourceId: u.id, metadata: { role: 'SUPER_ADMIN', departmentId: null, assignmentId: g.id, rolesBefore: [], rolesAfter: ['SUPER_ADMIN'] } });
        await this.audit.record(tx, { action: 'system.bootstrap_super_admin', outcome: 'SUCCESS', actor: by, resourceType: 'USER', resourceId: u.id, metadata: { username: u.username, stage: 'REQUESTED' } });
        return u;
      }, { timeout: 10_000 }));
    } catch (err) {
      throw await this.uniqueConflict(err, data);
    }
    const r = await this.complete(user, by, 'user.provision');
    await this.audit.recordOutsideTransaction({
      action: 'system.bootstrap_super_admin', outcome: r.pending ? 'FAILURE' : 'SUCCESS', ...(r.pending ? { reasonCode: 'IDP_PROVISIONING_FAILED' } : {}),
      actor: by, resourceType: 'USER', resourceId: user.id, metadata: { username: user.username, stage: r.pending ? 'IDP' : 'COMPLETED', ...(r.idpError ? { idpError: r.idpError } : {}) },
    });
    return r;
  }

  /** Finishes a PENDING_PROVISIONING user: finds the Keycloak user by abhilekh_user_id, or creates it. */
  async retry(userId: string, by: OperationActor, policy?: TargetPolicy): Promise<ProvisionResult> {
    if (policy) await this.checkPolicy(userId, policy, { action: 'user.provision_retry', actor: by, resourceType: 'USER', resourceId: userId });
    const user = await this.prisma.client.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotVisibleError();
    if (user.status !== 'PENDING_PROVISIONING') throw new ConflictError('NOT_PENDING_PROVISIONING', 'This user is not waiting for provisioning.');
    return this.complete(user, by, 'user.provision_retry');
  }

  /** Runs `policy` on the target read under a row lock; a refusal is audited DENIED. */
  async checkPolicy(userId: string, policy: TargetPolicy, denial: DenialEvent): Promise<TargetSnapshot> {
    return withDenialAudit(this.audit, () => this.prisma.client.$transaction(async (tx) => {
      await this.lock(tx, userId);
      const t = await loadTargetSnapshot(tx, userId);
      requireAllowed(policy(t), denial);
      return t;
    }, { timeout: 5000 }));
  }

  /**
   * D-15 deactivation (AUTHORIZATION_DESIGN §3; M0b §9.1, §9.4). One READ COMMITTED transaction:
   *   1. Super Admin advisory lock (FIRST statement), 2. users row FOR UPDATE,
   *   3. last-SA check under the lock → 409 LAST_SUPER_ADMIN, audited DENIED,
   *   4. every ACTIVE membership ended (USER_DEACTIVATED, end_reason = reason) with its
   *      department roles revoked, 5. every remaining (platform) grant revoked,
   *   6. status DEACTIVATED, primary department cleared, sessions ended,
   *   7. history and audit rows. G-2 re-checks all of it at commit.
   * Then the Keycloak saga (disable + logout), outside the transaction.
   * Authorization (SA only, D-8; not oneself) is the caller's job; the CLI runs as SYSTEM.
   */
  async deactivate(userId: string, reason: string, by: OperationActor, policy?: TargetPolicy): Promise<DeactivationResult> {
    if (!policy) this.assertNotSelf(userId, by); // with a policy, rule 1 is part of it and audited
    const statusReason = this.reason(reason);
    const denial = { action: 'user.deactivate' as const, actor: by, resourceType: 'USER', resourceId: userId, metadata: { reason: statusReason } };
    const r = await withDenialAudit(this.audit, () => this.prisma.client.$transaction(async (tx) => {
      await takeSuperAdminLock(tx); // must be the first statement (M0b §9.4)
      const current = await this.lock(tx, userId);
      if (policy) requireAllowed(policy(await loadTargetSnapshot(tx, userId)), denial);
      // A state conflict is not an authorization refusal (AS §2.1): no audit row (decision 2026-12-07, final verification).
      if (current.status === 'DEACTIVATED') throw new ConflictError('ALREADY_DEACTIVATED', 'This user is already deactivated.');
      if (current.status !== 'ACTIVE') refuse(new ConflictError('NOT_ACTIVE', 'Only an active user can be deactivated.'), denial);
      if (await wouldRemoveLastSuperAdmin(tx, userId)) refuse(new ConflictError('LAST_SUPER_ADMIN', 'The last active Super Admin cannot be deactivated.'), denial);

      const actorRef = by.type === 'USER' ? { userId: by.userId } : null;
      const memberships = await tx.departmentMembership.findMany({ where: { userId, status: 'ACTIVE' }, select: { id: true, departmentId: true } });
      let rolesRevoked = 0;
      for (const m of memberships) {
        const e = await endMembershipInTx(tx, this.audit, { membershipId: m.id, userId, departmentId: m.departmentId, reason: statusReason, cause: 'USER_DEACTIVATED', by });
        rolesRevoked += e.rolesRevoked;
      }
      const platform = await tx.userRoleAssignment.findMany({ where: { userId, revokedAt: null }, select: { id: true, roleCode: true, departmentId: true } });
      for (const g of platform) {
        await tx.userRoleAssignment.update({ where: { id: g.id }, data: { revokedAt: new Date(), revokedById: actorRef?.userId ?? null, revokeReason: statusReason, revokeCause: 'USER_DEACTIVATED' } });
        await this.audit.record(tx, { action: 'role.revoke', outcome: 'SUCCESS', actor: by, resourceType: 'USER', resourceId: userId, departmentId: g.departmentId, metadata: { role: g.roleCode, departmentId: g.departmentId, assignmentId: g.id, reason: statusReason, cause: 'USER_DEACTIVATED' } });
        rolesRevoked += 1;
      }
      const u = await tx.user.update({
        where: { id: userId },
        data: { status: 'DEACTIVATED', statusReason, statusChangedAt: new Date(), statusChangedById: actorRef?.userId ?? null, primaryDepartmentId: null, rowVersion: { increment: 1 } },
      });
      const { count } = await tx.authSession.updateMany({ where: { userId, endedAt: null }, data: { endedAt: new Date(), endReason: 'USER_DEACTIVATED' } });
      await this.audit.record(tx, {
        action: 'user.deactivate', outcome: 'SUCCESS', actor: by, resourceType: 'USER', resourceId: userId,
        metadata: { reason: statusReason, sessionsEnded: count, membershipsEnded: memberships.length, rolesRevoked },
      });
      return { user: u, membershipsEnded: memberships.length, rolesRevoked };
    }, { timeout: 15_000 }));

    const idpSyncPending = !(await this.syncIdp(r.user, 'deactivate', by, async (sub) => {
      await this.idp.setEnabled(sub, false);
      await this.idp.logoutUser(sub);
    }));
    return { ...r, idpSyncPending };
  }

  /** D-8a: status only; nothing is restored (D-15). */
  async activate(userId: string, reason: string, by: OperationActor, policy?: TargetPolicy): Promise<LifecycleResult> {
    if (!policy) this.assertNotSelf(userId, by);
    const statusReason = this.reason(reason);
    const denial = { action: 'user.activate' as const, actor: by, resourceType: 'USER', resourceId: userId, metadata: { reason: statusReason } };
    const user = await withDenialAudit(this.audit, () => this.prisma.client.$transaction(async (tx) => {
      const current = await this.lock(tx, userId);
      if (policy) requireAllowed(policy(await loadTargetSnapshot(tx, userId)), denial);
      // A state conflict is not an authorization refusal (AS §2.1): no audit row (decision 2026-12-07, final verification).
      if (current.status === 'ACTIVE') throw new ConflictError('ALREADY_ACTIVE', 'This user is already active.');
      if (current.status !== 'DEACTIVATED') refuse(new ConflictError('NOT_DEACTIVATED', 'Only a deactivated user can be activated.'), denial);
      const u = await tx.user.update({
        where: { id: userId },
        data: { status: 'ACTIVE', statusReason, statusChangedAt: new Date(), statusChangedById: by.type === 'USER' ? by.userId : null, rowVersion: { increment: 1 } },
      });
      await this.audit.record(tx, { action: 'user.activate', outcome: 'SUCCESS', actor: by, resourceType: 'USER', resourceId: userId, metadata: { reason: statusReason } });
      return u;
    }, { timeout: 5000 }));

    const idpSyncPending = !(await this.syncIdp(user, 'activate', by, (sub) => this.idp.setEnabled(sub, true)));
    return { user, idpSyncPending };
  }

  // ── identity-provider operations on an existing account (Phase 6, API_DESIGN §4) ──

  /** Email change saga, after the database commit: push the new email (3 attempts). */
  async pushEmail(user: User, by: OperationActor): Promise<boolean> {
    return this.syncIdp(user, 'email', by, (sub) => this.idp.updateEmail(sub, user.email));
  }

  /**
   * Identity re-sync (BL-P5-01): re-applies the enabled state and email. Idempotent.
   * Audited user.idp_sync SUCCESS, or FAILURE with the provider's error code.
   */
  async resyncIdentity(user: User, by: OperationActor): Promise<{ synced: boolean; idpError?: string }> {
    if (!user.keycloakSubject) throw new ConflictError('NOT_ACTIVE', 'This user has no identity-provider account yet; use provisioning retry.');
    const enabled = user.status === 'ACTIVE';
    try {
      await this.idp.setEnabled(user.keycloakSubject, enabled);
      await this.idp.updateEmail(user.keycloakSubject, user.email);
      if (!enabled) await this.idp.logoutUser(user.keycloakSubject);
    } catch (err) {
      const idpError = err instanceof IdentityProviderError ? err.code : 'UNAVAILABLE';
      await this.audit.recordOutsideTransaction({ action: 'user.idp_sync', outcome: 'FAILURE', reasonCode: 'IDP_SYNC_FAILED', actor: by, resourceType: 'USER', resourceId: user.id, metadata: { enabled, idpError } });
      if (idpError === 'CONFLICT') throw new ConflictError('EMAIL_TAKEN', 'Another identity-provider account already has this email.');
      throw new DependencyUnavailableError('IDP_UNAVAILABLE', 'The identity provider could not be updated. Try again later.');
    }
    await this.audit.recordOutsideTransaction({ action: 'user.idp_sync', outcome: 'SUCCESS', actor: by, resourceType: 'USER', resourceId: user.id, metadata: { enabled, emailSynced: true } });
    return { synced: true };
  }

  /**
   * Credential reset (D-12, Q-16): Keycloak emails the person an UPDATE_PASSWORD link.
   * ABHILEKH never sets or sees a password. CONFIGURE_TOTP waits for SEC-MFA (D-9).
   * Keycloak 26.8.2 answers, verified on the test realm (final verification, 2026-12-07):
   *   500 "Failed to send execute actions email: …"  no mail server configured, or sending failed
   *                                                   → 503 CREDENTIAL_EMAIL_UNAVAILABLE (BL-P5-12)
   *   400 "User email missing" / "User is disabled"   the account cannot receive the email
   *                                                   → 409 CREDENTIAL_RESET_REJECTED (not an outage)
   *   other 5xx, network failure                      → 503 IDP_UNAVAILABLE
   * Every failure is audited FAILURE with the provider's error code.
   */
  async sendCredentialReset(user: User, by: OperationActor): Promise<void> {
    if (user.status !== 'ACTIVE' || !user.keycloakSubject) throw new ConflictError('USER_NOT_ACTIVE', 'Only an active, provisioned user can reset credentials.');
    const actions = ['UPDATE_PASSWORD'];
    try {
      await this.idp.sendRequiredActionsEmail(user.keycloakSubject, actions);
    } catch (err) {
      const idpError = err instanceof IdentityProviderError ? err.code : 'UNAVAILABLE';
      const reasonCode = idpError === 'EMAIL_UNAVAILABLE' ? 'CREDENTIAL_EMAIL_UNAVAILABLE' : idpError === 'REJECTED' ? 'CREDENTIAL_RESET_REJECTED' : 'IDP_UNAVAILABLE';
      await this.audit.recordOutsideTransaction({ action: 'user.credential_reset', outcome: 'FAILURE', reasonCode, actor: by, resourceType: 'USER', resourceId: user.id, metadata: { actions, idpError } });
      if (idpError === 'EMAIL_UNAVAILABLE') throw new DependencyUnavailableError('CREDENTIAL_EMAIL_UNAVAILABLE', 'The identity provider could not send the email (no mail server is configured, or sending failed).');
      if (idpError === 'REJECTED') throw new ConflictError('CREDENTIAL_RESET_REJECTED', 'The identity provider refused the request: the account has no email address or is disabled there. Run identity sync, then try again.');
      throw new DependencyUnavailableError('IDP_UNAVAILABLE', 'The identity provider is unavailable. Try again later.');
    }
    await this.audit.recordOutsideTransaction({ action: 'user.credential_reset', outcome: 'SUCCESS', actor: by, resourceType: 'USER', resourceId: user.id, metadata: { actions } });
  }

  // ── BL-P5-01: users whose Keycloak state may be out of step (Q-15 clarification, AS §2.6a) ──
  //
  // A user is out of sync when a `user.idp_sync_failed` row exists for them with no LATER
  // `user.idp_sync` SUCCESS (the identity re-sync, endpoint or CLI). Internal service query on
  // audit_events (abhilekh_app has SELECT); no route, no audit:read, no audit content returned:
  // only user ids. Ordered by the audit row id (monotonic). Index: (resource_type, resource_id, id).

  /** The subset of `userIds` that is out of sync. */
  async idpSyncPendingFor(userIds: readonly string[]): Promise<Set<string>> {
    if (!userIds.length) return new Set();
    const rows = await this.prisma.client.$queryRaw<Array<{ id: string }>>`
      SELECT DISTINCT f.resource_id AS id FROM audit_events f
      WHERE f.resource_type = 'USER' AND f.resource_id = ANY(${[...userIds]}::text[]) AND f.action = 'user.idp_sync_failed'
        AND NOT EXISTS (SELECT 1 FROM audit_events s WHERE s.resource_type = 'USER' AND s.resource_id = f.resource_id
                        AND s.action = 'user.idp_sync' AND s.outcome = 'SUCCESS' AND s.id > f.id)`;
    return new Set(rows.map((r) => r.id));
  }

  /** The user row (CLI sync-idp); 404 USER_NOT_FOUND when absent. */
  async findUser(userId: string): Promise<User> {
    const u = await this.prisma.client.user.findUnique({ where: { id: userId } });
    if (!u) throw new NotVisibleError('USER_NOT_FOUND');
    return u;
  }

  /** Every out-of-sync user (operator CLI `idp-out-of-sync` and `sync-idp --all`). */
  async listOutOfSync(): Promise<Array<{ id: string; username: string; status: string }>> {
    return this.prisma.client.$queryRaw<Array<{ id: string; username: string; status: string }>>`
      SELECT u.id, u.username, u.status::text AS status FROM users u
      WHERE EXISTS (SELECT 1 FROM audit_events f WHERE f.resource_type = 'USER' AND f.resource_id = u.id::text AND f.action = 'user.idp_sync_failed'
        AND NOT EXISTS (SELECT 1 FROM audit_events s WHERE s.resource_type = 'USER' AND s.resource_id = f.resource_id
                        AND s.action = 'user.idp_sync' AND s.outcome = 'SUCCESS' AND s.id > f.id))
      ORDER BY u.username`;
  }

  // ── internals ─────────────────────────────────────────────────────────────

  /** Keycloak step + TX2. Leaves the user PENDING_PROVISIONING (and audits why) if anything fails. */
  private async complete(user: User, by: OperationActor, action: 'user.provision' | 'user.provision_retry'): Promise<ProvisionResult> {
    let subject: string;
    let linkedExisting = false;
    try {
      const existing = await this.idp.findByAppUserId(user.id);
      if (existing) {
        // D-12b: link only when BOTH username and email match; otherwise stay PENDING and audit.
        const mismatch = [
          ...(existing.username !== user.username ? ['username'] : []),
          ...(existing.email?.toLowerCase() !== user.email.toLowerCase() ? ['email'] : []),
        ];
        if (mismatch.length) {
          this.logger.warn({ userId: user.id, mismatch }, 'provisioning: Keycloak account found by abhilekh_user_id does not match; not linked (D-12b)');
          await this.audit.recordOutsideTransaction({ action, outcome: 'FAILURE', reasonCode: 'IDP_IDENTITY_MISMATCH', actor: by, resourceType: 'USER', resourceId: user.id, metadata: { stage: 'IDP', mismatch } });
          return { user, pending: true, idpError: 'IDENTITY_MISMATCH' };
        }
        subject = existing.id;
        linkedExisting = true;
      } else {
        subject = await this.idp.createUser({
          username: user.username, email: user.email, ...splitName(user.fullName),
          appUserId: user.id, requiredActions: INITIAL_REQUIRED_ACTIONS,
        });
      }
    } catch (err) {
      const idpError = err instanceof IdentityProviderError ? err.code : 'UNAVAILABLE';
      this.logger.warn({ userId: user.id, idpError }, 'provisioning: identity-provider step failed; user stays PENDING_PROVISIONING');
      await this.audit.recordOutsideTransaction({ action, outcome: 'FAILURE', reasonCode: 'IDP_PROVISIONING_FAILED', actor: by, resourceType: 'USER', resourceId: user.id, metadata: { stage: 'IDP', idpError } });
      return { user, pending: true, idpError };
    }

    // TX2: only a still-pending row with no subject is completed (concurrent retries are harmless).
    try {
      const done = await this.prisma.client.$transaction(async (tx) => {
        const { count } = await tx.user.updateMany({
          where: { id: user.id, status: 'PENDING_PROVISIONING', keycloakSubject: null },
          data: { keycloakSubject: subject, status: 'ACTIVE', statusChangedAt: new Date(), statusChangedById: by.type === 'USER' ? by.userId : null, rowVersion: { increment: 1 } },
        });
        if (count !== 1) throw new ConflictError('NOT_PENDING_PROVISIONING', 'This user is not waiting for provisioning.');
        await this.audit.record(tx, { action, outcome: 'SUCCESS', actor: by, resourceType: 'USER', resourceId: user.id, metadata: { stage: 'COMPLETED', ...(action === 'user.provision_retry' ? { linkedExisting } : {}) } });
        return tx.user.findUniqueOrThrow({ where: { id: user.id } });
      }, { timeout: 5000 });
      return { user: done, pending: false };
    } catch (err) {
      if (err instanceof ConflictError) throw err;
      this.logger.error({ userId: user.id, err: { name: (err as Error).name, code: (err as { code?: string }).code } }, 'provisioning: completing the user failed; retry finishes it');
      return { user, pending: true, idpError: 'DATABASE' };
    }
  }

  /** Runs an identity-provider update with up to 3 attempts; audits user.idp_sync_failed if all fail. */
  private async syncIdp(user: User, operation: string, by: OperationActor, fn: (subject: string) => Promise<void>): Promise<boolean> {
    if (!user.keycloakSubject) return true;
    let last = 'UNAVAILABLE';
    for (let attempt = 1; attempt <= IDP_ATTEMPTS; attempt++) {
      try {
        await fn(user.keycloakSubject);
        return true;
      } catch (err) {
        last = err instanceof IdentityProviderError ? err.code : 'UNAVAILABLE';
        if (last === 'NOT_CONFIGURED' || last === 'NOT_FOUND') break;
        if (attempt < IDP_ATTEMPTS) await new Promise((r) => setTimeout(r, 300 * attempt));
      }
    }
    this.logger.error({ userId: user.id, operation, idpError: last }, 'identity-provider sync failed; the database status stays authoritative');
    await this.audit.recordOutsideTransaction({ action: 'user.idp_sync_failed', outcome: 'FAILURE', reasonCode: 'IDP_SYNC_FAILED', actor: by, resourceType: 'USER', resourceId: user.id, metadata: { operation, idpError: last } });
    return false;
  }

  async lock(tx: Prisma.TransactionClient, userId: string): Promise<{ status: string }> {
    const rows = await tx.$queryRaw<Array<{ status: string }>>`SELECT status::text AS status FROM users WHERE id = ${userId}::uuid FOR UPDATE`;
    if (!rows.length) throw new NotVisibleError();
    return rows[0];
  }

  private assertNotSelf(userId: string, by: OperationActor): void {
    // AUTHORIZATION_DESIGN §6.2 rule 1: nobody changes their own status, Super Admins included.
    if (by.type === 'USER' && sameId(by.userId, userId)) throw new ForbiddenError('SELF_MODIFICATION_FORBIDDEN', 'You cannot change your own account status.');
  }

  private reason(reason: string): string {
    const r = (reason ?? '').trim();
    if (r.length < 1 || r.length > 500) throw new ValidationError([{ field: 'reason', code: 'LENGTH', message: 'must be 1–500 characters' }]);
    return r;
  }

  private validate(input: ProvisionInput): Required<Pick<ProvisionInput, 'username' | 'email' | 'fullName'>> & { designation: string | null; serviceNumber: string | null } {
    const errors: FieldError[] = [];
    const username = (input.username ?? '').trim();
    const email = (input.email ?? '').trim().toLowerCase();
    const fullName = (input.fullName ?? '').trim();
    const designation = input.designation?.trim() || null;
    const serviceNumber = input.serviceNumber?.trim() || null;
    if (!USERNAME_PATTERN.test(username)) errors.push({ field: 'username', code: 'PATTERN', message: 'must match ^[a-z0-9][a-z0-9._-]{2,63}$' });
    if (email.length > 320 || !EMAIL_PATTERN.test(email)) errors.push({ field: 'email', code: 'IS_EMAIL', message: 'must be a valid email address' });
    if (fullName.length < 1 || fullName.length > 200) errors.push({ field: 'fullName', code: 'LENGTH', message: 'must be 1–200 characters' });
    if (designation && designation.length > 120) errors.push({ field: 'designation', code: 'MAX_LENGTH', message: 'must be at most 120 characters' });
    if (serviceNumber && serviceNumber.length > 64) errors.push({ field: 'serviceNumber', code: 'MAX_LENGTH', message: 'must be at most 64 characters' });
    if (errors.length) throw new ValidationError(errors);
    return { username, email, fullName, designation, serviceNumber };
  }

  /** Maps a unique violation (P2002) to the API's specific conflict code. */
  private async uniqueConflict(err: unknown, data: { username: string; email: string; serviceNumber: string | null }): Promise<Error> {
    if (!(err instanceof Prisma.PrismaClientKnownRequestError) || err.code !== 'P2002') return err as Error;
    const taken = await this.prisma.client.user.findFirst({
      where: { OR: [{ username: data.username }, { email: data.email }, ...(data.serviceNumber ? [{ serviceNumber: data.serviceNumber }] : [])] },
      select: { username: true, email: true },
    });
    if (taken?.username === data.username) return new ConflictError('USERNAME_TAKEN', 'This username is already in use.');
    if (taken?.email === data.email) return new ConflictError('EMAIL_TAKEN', 'This email address is already in use.');
    return new ConflictError('SERVICE_NUMBER_TAKEN', 'This service number is already in use.');
  }
}
