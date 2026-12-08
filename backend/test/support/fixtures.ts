// TEST-ONLY data builders for Phase 6+ e2e tests, on the ISOLATED test database
// through the application's own Prisma client (abhilekh_app: no delete rights,
// so fixtures are created with unique synthetic names and left in place).
// Rows are written directly, without history or audit rows: fixtures set up
// state, the code under test is what writes history.
//
// BL-P5-14: every test file calls cleanupSyntheticUsers() in its `after` hook. It
// deactivates the synthetic users (t-p6*, t-auth-*) created during this file's run,
// so ACTIVE synthetic users (Super Admins included) no longer accumulate.
import { randomBytes, randomUUID } from 'node:crypto';
import type { PrismaService } from '../../src/platform/database/prisma.service';
import { ROLES, type RoleCode } from '../../src/security/authorization/roles';

type Db = PrismaService['client'];

/** Users created before this file started are left alone (a margin covers host/DB clock skew). */
const FILE_STARTED = new Date(Date.now() - 60_000);
const CLEANUP_REASON = 'synthetic test clean-up (BL-P5-14)';

/**
 * BL-P5-14: deactivates every ACTIVE or PENDING synthetic user whose username starts with one of
 * `prefixes` and that was created during this test file's run. One transaction per user, written
 * the way D-15 leaves an account (G-2 checks it at commit): grants revoked and memberships ended
 * with cause USER_DEACTIVATED, sessions ended, status DEACTIVATED, primary department cleared.
 * Direct writes (no audit rows): this is test hygiene, not an operation under test; it never
 * calls Keycloak. Returns the number of users deactivated.
 */
export async function cleanupSyntheticUsers(db: Db, prefixes: readonly string[] = ['t-p6', 't-auth-']): Promise<number> {
  const users = await db.user.findMany({
    where: { status: { not: 'DEACTIVATED' }, createdAt: { gte: FILE_STARTED }, OR: prefixes.map((p) => ({ username: { startsWith: p } })) },
    select: { id: true },
  });
  await deactivateDirectly(db, users.map((u) => u.id), CLEANUP_REASON);
  return users.length;
}

/**
 * TEST-ONLY: leaves each user as D-15 would (G-2 holds at commit), one transaction per user:
 * grants revoked and memberships ended (cause USER_DEACTIVATED), sessions ended, DEACTIVATED.
 * Writes no audit or history rows and never calls Keycloak.
 */
export async function deactivateDirectly(db: Db, userIds: readonly string[], reason: string): Promise<void> {
  for (const id of userIds) {
    await db.$transaction(async (tx) => {
      const now = new Date();
      await tx.userRoleAssignment.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: now, revokeReason: reason, revokeCause: 'USER_DEACTIVATED' } });
      await tx.departmentMembership.updateMany({ where: { userId: id, status: 'ACTIVE' }, data: { status: 'ENDED', endedAt: now, endReason: reason, endCause: 'USER_DEACTIVATED' } });
      await tx.authSession.updateMany({ where: { userId: id, endedAt: null }, data: { endedAt: now, endReason: 'USER_DEACTIVATED' } });
      await tx.user.update({ where: { id }, data: { status: 'DEACTIVATED', statusReason: reason, statusChangedAt: now, primaryDepartmentId: null, rowVersion: { increment: 1 } } });
    });
  }
}

const hex = (n: number) => randomBytes(n).toString('hex');

export interface FxUser { id: string; sub: string; username: string; email: string }

export function fixtures(db: Db) {
  return {
    /** ACTIVE department. G-3 refuses memberships in an INACTIVE one: add members first, then setDepartmentStatus. */
    async department(): Promise<{ id: string; code: string; name: string }> {
      const code = `T${hex(5).toUpperCase()}`;
      const d = await db.department.create({ data: { code, name: `Synthetic department ${code}` } });
      return { id: d.id, code: d.code, name: d.name };
    },

    async setDepartmentStatus(id: string, status: 'ACTIVE' | 'INACTIVE'): Promise<void> {
      await db.department.update({ where: { id }, data: { status, statusReason: 'synthetic test', statusChangedAt: new Date(), rowVersion: { increment: 1 } } });
    },

    async user(status: 'ACTIVE' | 'PENDING_PROVISIONING' | 'DEACTIVATED' = 'ACTIVE', prefix = 't-p6'): Promise<FxUser> {
      const t = hex(5);
      const sub = randomUUID();
      const u = await db.user.create({
        data: {
          username: `${prefix}-${t}`, email: `${prefix}-${t}@example.test`, fullName: `Synthetic ${t}`,
          keycloakSubject: status === 'PENDING_PROVISIONING' ? null : sub, status,
        },
      });
      return { id: u.id, sub, username: u.username, email: u.email };
    },

    async member(userId: string, departmentId: string): Promise<string> {
      return (await db.departmentMembership.create({ data: { userId, departmentId } })).id;
    },

    async grant(userId: string, role: RoleCode, departmentId: string | null = null): Promise<string> {
      return (await db.userRoleAssignment.create({ data: { userId, roleCode: role, roleScope: ROLES[role], departmentId } })).id;
    },

    /** A user with the given roles: platform roles platform-wide, department roles in `departmentId` (membership created). */
    async persona(roles: RoleCode[], departmentIds: string[] = []): Promise<FxUser> {
      const u = await this.user();
      for (const d of departmentIds) await this.member(u.id, d);
      for (const r of roles) {
        if (ROLES[r] === 'PLATFORM') await this.grant(u.id, r, null);
        else for (const d of departmentIds) await this.grant(u.id, r, d);
      }
      return u;
    },
  };
}
