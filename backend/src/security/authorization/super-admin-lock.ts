// Last-Super-Admin protection (AUTHORIZATION_DESIGN §6.2 rule 4;
// PHASE_6_M0B_SCHEMA_DESIGN §9.4). THE ONLY definition of SUPER_ADMIN_LOCK_KEY;
// a test asserts no other source file defines or uses another key.
//
// Protocol: in a READ COMMITTED transaction (§9.5),
//   1. SELECT pg_advisory_xact_lock(SUPER_ADMIN_LOCK_KEY) as the FIRST statement;
//   2. then, in a new statement, count ACTIVE users holding an active SUPER_ADMIN grant.
// Every operation that can reduce the set of active SAs (revoke SA, deactivate a
// user who holds SA) or create the first one (bootstrap) uses this helper.
import type { Prisma } from 'abhilekh-database';

/** 'ABHILEKH' in ASCII, as a signed 64-bit integer. */
export const SUPER_ADMIN_LOCK_KEY = 0x4142_4849_4c45_4b48n;

type Tx = Pick<Prisma.TransactionClient, '$executeRaw' | '$queryRaw'>;

/** Step 1. Must be the first statement of the transaction. */
export async function takeSuperAdminLock(tx: Tx): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${SUPER_ADMIN_LOCK_KEY}::bigint)`;
}

/** Step 2: ACTIVE users with an active SUPER_ADMIN grant (PENDING SAs can't sign in and don't count). */
export async function countActiveSuperAdmins(tx: Tx): Promise<number> {
  const rows = await tx.$queryRaw<Array<{ n: number }>>`
    SELECT count(*)::int AS n FROM "user_role_assignments" a JOIN "users" u ON u."id" = a."user_id"
    WHERE a."role_code" = 'SUPER_ADMIN' AND a."role_scope" = 'PLATFORM' AND a."revoked_at" IS NULL AND u."status" = 'ACTIVE'`;
  return rows[0]?.n ?? 0;
}

/** True when the user is an ACTIVE user with an active SA grant (read under the lock). */
export async function isActiveSuperAdmin(tx: Tx, userId: string): Promise<boolean> {
  const rows = await tx.$queryRaw<Array<{ n: number }>>`
    SELECT count(*)::int AS n FROM "user_role_assignments" a JOIN "users" u ON u."id" = a."user_id"
    WHERE a."user_id" = ${userId}::uuid AND a."role_code" = 'SUPER_ADMIN' AND a."role_scope" = 'PLATFORM'
      AND a."revoked_at" IS NULL AND u."status" = 'ACTIVE'`;
  return (rows[0]?.n ?? 0) > 0;
}

/**
 * Under the lock: would removing `userId`'s Super Admin capability leave none?
 * Callers take the lock first, lock the target row, then call this.
 */
export async function wouldRemoveLastSuperAdmin(tx: Tx, userId: string): Promise<boolean> {
  if (!(await isActiveSuperAdmin(tx, userId))) return false;
  return (await countActiveSuperAdmins(tx)) <= 1;
}
