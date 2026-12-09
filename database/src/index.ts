// Public API of the database package, consumed by the backend (compiled to
// dist/ by `npm run build`). Migrations and schema stay in this package.
export { createPrismaClient, createAppPrismaClient } from './db.ts';
export { databaseUrl } from './urls.ts';
export type { DbRole } from './urls.ts';
export { PrismaClient, Prisma, UserStatus, ActorType, AuditOutcome, DepartmentStatus, MembershipStatus, RoleScope, MembershipEventType, CaseStatus, CasePriority, CaseRole } from './generated/prisma/client.ts';
export type { User, AuthSession, AuditEvent, Department, DepartmentMembership, Role, UserRoleAssignment, DepartmentMembershipHistory, CaseCategory, Case, CaseMember, CaseEvent } from './generated/prisma/client.ts';
