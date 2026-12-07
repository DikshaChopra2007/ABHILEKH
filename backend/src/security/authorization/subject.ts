// The authorization view of an actor (AUTHORIZATION_DESIGN §2.4). The request
// Actor (security/auth/actor.ts) extends this from Phase 6 (M3). Built from
// the database on every request; never from token claims.
import type { RoleCode } from './roles';

export interface AuthorizationSubject {
  readonly userId: string;
  /** SUPER_ADMIN, AUDITOR: active PLATFORM grants. */
  readonly platformRoles: ReadonlySet<RoleCode>;
  /** Active grants on ACTIVE memberships of ACTIVE departments only. */
  readonly departmentRoles: ReadonlyMap<string, ReadonlySet<RoleCode>>;
  /** D-3: active grants on ACTIVE memberships of INACTIVE departments. Never used for administration. */
  readonly readOnlyDepartmentRoles: ReadonlyMap<string, ReadonlySet<RoleCode>>;
}
