// Reads the target user of an administrative action inside the caller's
// transaction, after `lockUser` (users row FOR UPDATE), so the snapshot the
// policy decides on cannot change before commit (§6.2, P-14).
import type { Prisma } from 'abhilekh-database';
import { NotVisibleError } from '../../platform/common/errors/domain-error';
import { canonicalUuid } from '../../platform/common/validation/uuid';
import type { TargetSnapshot, UserStatusValue } from './admin-rules';
import { isRoleCode } from './roles';

type Tx = Pick<Prisma.TransactionClient, '$queryRaw' | 'userRoleAssignment' | 'departmentMembership'>;

/** Locks the users row (FOR UPDATE). 404 USER_NOT_FOUND if it doesn't exist. */
export async function lockUser(tx: Pick<Prisma.TransactionClient, '$queryRaw'>, userId: string): Promise<UserStatusValue> {
  const rows = await tx.$queryRaw<Array<{ status: UserStatusValue }>>`SELECT status::text AS status FROM users WHERE id = ${userId}::uuid FOR UPDATE`;
  if (!rows.length) throw new NotVisibleError('USER_NOT_FOUND');
  return rows[0].status;
}

/**
 * The snapshot's userId is the id as the DATABASE returns it (canonical lowercase), never the
 * caller's spelling of it: policies compare it with the actor's id (rule 1, remediation F-2).
 */
export async function loadTargetSnapshot(tx: Tx, requestedUserId: string): Promise<TargetSnapshot> {
  const [status] = await tx.$queryRaw<Array<{ id: string; status: UserStatusValue }>>`SELECT id::text AS id, status::text AS status FROM users WHERE id = ${canonicalUuid(requestedUserId)}::uuid`;
  if (!status) throw new NotVisibleError('USER_NOT_FOUND');
  const userId = status.id;
  // Sequential: one transaction is one connection; concurrent queries on it are not allowed.
  const grants = await tx.userRoleAssignment.findMany({ where: { userId, revokedAt: null }, select: { roleCode: true, departmentId: true } });
  const memberships = await tx.departmentMembership.findMany({ where: { userId, status: 'ACTIVE' }, select: { departmentId: true } });
  return {
    userId,
    status: status.status,
    // An unknown role code must not be dropped silently: treat it as SUPER_ADMIN, so no
    // Department Admin can act on such a user (fail closed).
    activeGrants: grants.map((g) => ({ roleCode: isRoleCode(g.roleCode) ? g.roleCode : 'SUPER_ADMIN', departmentId: g.departmentId })),
    activeMembershipDepartmentIds: memberships.map((m) => m.departmentId),
  };
}
