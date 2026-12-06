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
//   deactivate: TX  ACTIVE → DEACTIVATED, end every observed session, audit.
//               The database status alone blocks access on the next request;
//               then Keycloak disable + logout of all sessions (3 attempts).
//   activate:   the reverse; roles are not restored (Phase 6).
//
// No network call runs inside a transaction. HTTP endpoints for these
// operations need the permission layer and arrive in Phase 6; until then the
// operator CLI (src/cli/users.ts) is the only caller, with actor SYSTEM.
import { Inject, Injectable, Logger } from '@nestjs/common';
import { Prisma, type User } from 'abhilekh-database';
import { ConflictError, ForbiddenError, NotVisibleError, ValidationError, type FieldError } from '../../platform/common/errors/domain-error';
import { PrismaService } from '../../platform/database/prisma.service';
import { IDENTITY_PROVIDER, IdentityProviderError, type IdentityProviderPort } from '../../platform/identity-provider/identity-provider.port';
import { AuditService, type AuditActorInput } from '../../security/audit/audit.service';

export interface ProvisionInput {
  username: string;
  email: string;
  fullName: string;
  designation?: string;
  serviceNumber?: string;
}

/** Who performs the operation: a user (Phase 6 HTTP API) or SYSTEM (operator CLI). */
export type OperationActor = AuditActorInput & ({ type: 'USER'; userId: string } | { type: 'SYSTEM' });

export interface ProvisionResult {
  user: User;
  /** True when the Keycloak step did not complete; retry() finishes it. */
  pending: boolean;
  idpError?: string;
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

  async provision(input: ProvisionInput, by: OperationActor): Promise<ProvisionResult> {
    const data = this.validate(input);
    const createdById = by.type === 'USER' ? by.userId : null;

    // TX1
    let user: User;
    try {
      user = await this.prisma.client.$transaction(async (tx) => {
        const u = await tx.user.create({ data: { ...data, createdById } });
        await this.audit.record(tx, { action: 'user.provision', outcome: 'SUCCESS', actor: by, resourceType: 'USER', resourceId: u.id, metadata: { stage: 'REQUESTED', username: u.username } });
        return u;
      }, { timeout: 5000 });
    } catch (err) {
      throw await this.uniqueConflict(err, data);
    }

    return this.complete(user, by, 'user.provision');
  }

  /** Finishes a PENDING_PROVISIONING user: finds the Keycloak user by abhilekh_user_id, or creates it. */
  async retry(userId: string, by: OperationActor): Promise<ProvisionResult> {
    const user = await this.prisma.client.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotVisibleError();
    if (user.status !== 'PENDING_PROVISIONING') throw new ConflictError('NOT_PENDING_PROVISIONING', 'This user is not waiting for provisioning.');
    return this.complete(user, by, 'user.provision_retry');
  }

  async deactivate(userId: string, reason: string, by: OperationActor): Promise<LifecycleResult> {
    this.assertNotSelf(userId, by);
    const statusReason = this.reason(reason);
    const user = await this.prisma.client.$transaction(async (tx) => {
      const current = await this.lock(tx, userId);
      if (current.status === 'DEACTIVATED') throw new ConflictError('ALREADY_DEACTIVATED', 'This user is already deactivated.');
      if (current.status !== 'ACTIVE') throw new ConflictError('NOT_ACTIVE', 'Only an active user can be deactivated.');
      const u = await tx.user.update({
        where: { id: userId },
        data: { status: 'DEACTIVATED', statusReason, statusChangedAt: new Date(), statusChangedById: by.type === 'USER' ? by.userId : null, rowVersion: { increment: 1 } },
      });
      const { count } = await tx.authSession.updateMany({ where: { userId, endedAt: null }, data: { endedAt: new Date(), endReason: 'USER_DEACTIVATED' } });
      await this.audit.record(tx, { action: 'user.deactivate', outcome: 'SUCCESS', actor: by, resourceType: 'USER', resourceId: userId, metadata: { reason: statusReason, sessionsEnded: count } });
      return u;
    }, { timeout: 5000 });

    const idpSyncPending = !(await this.syncIdp(user, 'deactivate', by, async (sub) => {
      await this.idp.setEnabled(sub, false);
      await this.idp.logoutUser(sub);
    }));
    return { user, idpSyncPending };
  }

  async activate(userId: string, reason: string, by: OperationActor): Promise<LifecycleResult> {
    this.assertNotSelf(userId, by);
    const statusReason = this.reason(reason);
    const user = await this.prisma.client.$transaction(async (tx) => {
      const current = await this.lock(tx, userId);
      if (current.status === 'ACTIVE') throw new ConflictError('ALREADY_ACTIVE', 'This user is already active.');
      if (current.status !== 'DEACTIVATED') throw new ConflictError('NOT_DEACTIVATED', 'Only a deactivated user can be activated.');
      const u = await tx.user.update({
        where: { id: userId },
        data: { status: 'ACTIVE', statusReason, statusChangedAt: new Date(), statusChangedById: by.type === 'USER' ? by.userId : null, rowVersion: { increment: 1 } },
      });
      await this.audit.record(tx, { action: 'user.activate', outcome: 'SUCCESS', actor: by, resourceType: 'USER', resourceId: userId, metadata: { reason: statusReason } });
      return u;
    }, { timeout: 5000 });

    const idpSyncPending = !(await this.syncIdp(user, 'activate', by, (sub) => this.idp.setEnabled(sub, true)));
    return { user, idpSyncPending };
  }

  // ── internals ─────────────────────────────────────────────────────────────

  /** Keycloak step + TX2. Leaves the user PENDING_PROVISIONING (and audits why) if anything fails. */
  private async complete(user: User, by: OperationActor, action: 'user.provision' | 'user.provision_retry'): Promise<ProvisionResult> {
    let subject: string;
    let linkedExisting = false;
    try {
      const existing = await this.idp.findByAppUserId(user.id);
      if (existing) {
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

  private async lock(tx: Prisma.TransactionClient, userId: string): Promise<{ status: string }> {
    const rows = await tx.$queryRaw<Array<{ status: string }>>`SELECT status::text AS status FROM users WHERE id = ${userId}::uuid FOR UPDATE`;
    if (!rows.length) throw new NotVisibleError();
    return rows[0];
  }

  private assertNotSelf(userId: string, by: OperationActor): void {
    // AUTHORIZATION_DESIGN §6.2 rule 1: nobody changes their own status, Super Admins included.
    if (by.type === 'USER' && by.userId === userId) throw new ForbiddenError('SELF_MODIFICATION_FORBIDDEN', 'You cannot change your own account status.');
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
