// TEST-ONLY data builders for Phase 6+ e2e tests, on the ISOLATED test database
// through the application's own Prisma client (abhilekh_app: no delete rights,
// so fixtures are created with unique synthetic names and left in place; every
// user created here is deactivated at the end of its test file where the test
// allows it, BL-P5-14). Rows are written directly, without history or audit
// rows: fixtures set up state, the code under test is what writes history.
import { randomBytes, randomUUID } from 'node:crypto';
import type { PrismaService } from '../../src/platform/database/prisma.service';
import { ROLES, type RoleCode } from '../../src/security/authorization/roles';

type Db = PrismaService['client'];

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
