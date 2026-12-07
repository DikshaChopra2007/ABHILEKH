# ABHILEKH V1 — Phase 6 M0b: Final Schema and Migration Design (for review)

**Status: APPROVED by the product owner on 2026-12-07 (revision 2). Nothing here is implemented.**

The approval covers everything listed in §14 items 1–8:
- the Prisma models and FKs;
- constraints and indexes;
- guards **G-1, G-2 and G-3** in their rev. 2 form;
- the history table;
- the Super Admin locking protocol and the isolation requirement;
- the migration shape and procedure;
- refinements R-1…R-9;
- the test list.

It does **not** authorize implementation or running any migration (C13-12). Implementation follows the implementation plan (C13-12, P§12), **approved on 2026-12-07 with boundaries (P§0e)**: one milestone at a time, migrations only on the isolated test server, the development database only with separate approval. **D-7 (§16) with D-7a, D-7b, D-7c, D-12 and P-14 were approved on 2026-12-07** (P§0c). The remaining design rules were approved on 2026-12-07 (P§0d; their review labels R-1…R-13 are distinct from this document's refinements R-1…R-9); none changes this schema.

- `database/prisma/schema.prisma` is **not** changed.
- No migration file exists, and no migration has been run against any database.
- No Keycloak, Docker or data change is made.

This is the review gate required by **D-13 condition C13-11**. Approving it didn't authorize implementation or running migrations (C13-12): that came with the separate approval of the implementation plan on 2026-12-07 (P§0e).

**Parent document:** [PHASE_6_FINAL_DESIGN_PROPOSAL.md](PHASE_6_FINAL_DESIGN_PROPOSAL.md), referred to as "the proposal" (§ numbers prefixed **P§**).

**How the draft was checked** (2026-12-06, offline, outside the repository):
- The Prisma schema in §3 was written into a scratch copy of `schema.prisma` outside the repository. **`prisma validate` (Prisma 7.10.1) reports it valid.** This includes the composite relations that mix a required and an optional field (C-1 in §15).
- **§10.2 Part 1 is the real output of `prisma migrate diff --from-schema <current> --to-schema <draft> --script`.** That schema-to-schema diff connects to no database.
- Nothing else was run. The hand-written SQL in §10.3 has **not** been executed and is a design draft. It is verified only when M1 runs the tests in §12.

**Revision 2 (2026-12-07), after the product owner's review.** No approved decision changes.
- **Guards G-1, G-2, G-3 corrected:**
  - user id chosen with `IF/ELSE` instead of a `CASE` expression, which would have failed on `users`;
  - the rows they read are locked `FOR SHARE`, so they hold when transactions run concurrently;
  - G-3 checks `TG_OP` before reading `OLD`.
- **§7:** the guards are now **recommended for adoption, all three**, matching the product owner's recommendation; each still needs explicit approval.
- **New:** §9.4 Super Admin locking protocol; §9.5 transaction isolation requirement; §16 Super Admin bootstrap (D-7; approved 2026-12-07).
- **Extended:** §12 tests (concurrency, restricted role), §15 M1 gates and a plan change.

---

## 1. Decisions this design implements

| Decision | Status | Where it lands in the schema |
|---|---|---|
| D-4 multiple memberships | APPROVED | UQ `(user_id, department_id)`, not UQ `(user_id)` (§5.2) |
| D-13 conceptual model, conditions C13-1…C13-12 | APPROVED WITH CONDITIONS | Whole document. Condition-by-condition table in §13 |
| D-14 primary department | APPROVED | `users.primary_department_id` + composite FK (§4); optional guard G-1 (§7) |
| D-6 membership history | APPROVED | `department_membership_history` (§8) |
| D-15 deactivation cascade | APPROVED | `end_cause` / `revoke_cause` `USER_DEACTIVATED`; revoke-once trigger; optional guard G-2 (§7); reactivation restores nothing (§9.3) |
| D-5, D-5a add / reinstate SA-only | APPROVED | No schema effect beyond reinstatement reusing the row and writing `MEMBERSHIP_REINSTATED` |
| D-8 SA-only deactivation; mandatory end reason | APPROVED | CHECK: an ENDED membership always has `end_reason` |
| D-17 `DEPARTMENT_INACTIVE` 409 | APPROVED | Application. Optional guard G-3 backs it up (§7) |
| D-20 primary department changes | APPROVED | Application authorization only; no schema effect |
| D-21 PENDING deactivation | DEFERRED | No schema effect; Phase 5 behaviour unchanged. Widened 2026-12-07 (proposal §0d.2, R-13): ending memberships and revoking roles of a PENDING user are deferred with it and refused in the application with 409 `NOT_ACTIVE`; no schema effect |
| R-11a no administrative additions for PENDING users | APPROVED (P§0d.3) | No schema effect. Enforced in the application: G-2 and G-3 deliberately allow writes for a PENDING user, which provisioning TX1 and bootstrap need |
| Q-15 / D-2b audit reading | APPROVED | `AUDITOR` seeded with scope PLATFORM; no audit-related table change |
| D-16 categories | APPROVED (deferred) | No category table |

---

## 2. Overview

Five new tables, four new enums, one new column on `users`. All Phase 5 objects are unchanged.

```mermaid
erDiagram
    users ||--o{ department_memberships : "user_id"
    departments ||--o{ department_memberships : "department_id"
    department_memberships ||--o{ user_role_assignments : "(user_id, department_id) composite FK, department roles only"
    departments ||--o{ user_role_assignments : "department_id"
    roles ||--o{ user_role_assignments : "(role_code, role_scope) composite FK"
    users ||--o{ user_role_assignments : "user_id"
    department_memberships |o--o{ users : "(id, primary_department_id) composite FK, optional"
    department_memberships ||--o{ department_membership_history : "membership_id"
    user_role_assignments |o--o{ department_membership_history : "role_assignment_id, role events"
    users |o--o{ department_membership_history : "actor_user_id"
    users ||--o{ auth_sessions : "Phase 5, unchanged"
    users ||..o{ audit_events : "by value, no FK (unchanged)"
```

The audit columns `created_by`, `status_changed_by`, `added_by`, `ended_by`, `granted_by` and `revoked_by` → `users` are left out of the diagram. All of them are `ON DELETE RESTRICT ON UPDATE RESTRICT`.

---

## 3. Proposed Prisma schema

### 3.1 Change to the existing `User` model

Only additions; no existing field, attribute or relation changes.

```prisma
model User {
  // ... every Phase 5 field unchanged ...

  /// Phase 6 (D-14): optional display default only; never used for
  /// authorization. Composite FK (id, primary_department_id) ->
  /// department_memberships(user_id, department_id): it can only name one of
  /// this user's own memberships. Hand-written guard G-1 (approved): the
  /// membership must be ACTIVE at commit.
  primaryDepartmentId String? @map("primary_department_id") @db.Uuid

  // ... Phase 5 relations unchanged ...

  primaryMembership DepartmentMembership? @relation("UserPrimaryMembership", fields: [id, primaryDepartmentId], references: [userId, departmentId], onDelete: Restrict, onUpdate: Restrict)

  // Phase 6 back-relations (no columns).
  memberships            DepartmentMembership[]        @relation("MembershipUser")
  membershipsAdded       DepartmentMembership[]        @relation("MembershipAddedBy")
  membershipsEnded       DepartmentMembership[]        @relation("MembershipEndedBy")
  roleAssignments        UserRoleAssignment[]          @relation("AssignmentUser")
  roleAssignmentsGranted UserRoleAssignment[]          @relation("AssignmentGrantedBy")
  roleAssignmentsRevoked UserRoleAssignment[]          @relation("AssignmentRevokedBy")
  departmentsCreated     Department[]                  @relation("DepartmentCreatedBy")
  departmentsChanged     Department[]                  @relation("DepartmentStatusChangedBy")
  membershipHistoryActs  DepartmentMembershipHistory[] @relation("HistoryActor")

  @@index([status])               // Phase 5, unchanged
  @@index([primaryDepartmentId])  // new
  @@map("users")
}
```

### 3.2 New enums and models

```prisma
enum DepartmentStatus {
  ACTIVE
  INACTIVE

  @@map("department_status")
}

enum MembershipStatus {
  ACTIVE
  ENDED

  @@map("membership_status")
}

enum RoleScope {
  PLATFORM
  DEPARTMENT

  @@map("role_scope")
}

enum MembershipEventType {
  MEMBERSHIP_CREATED
  MEMBERSHIP_REINSTATED
  MEMBERSHIP_ENDED
  ROLE_GRANTED
  ROLE_REVOKED

  @@map("membership_event_type")
}

/// Organisational unit (DATABASE_DESIGN §4.4). Never deleted; deactivated.
/// Hand-written: code pattern CHECK, name-not-blank CHECK, unique lower(name),
/// row_version CHECK, trigger departments_code_immutable, column-level UPDATE.
model Department {
  id                String           @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  code              String           @unique @db.VarChar(16)
  name              String           @db.VarChar(200)
  description       String?          @db.VarChar(2000)
  status            DepartmentStatus @default(ACTIVE)
  statusReason      String?          @map("status_reason") @db.VarChar(500)
  statusChangedAt   DateTime?        @map("status_changed_at") @db.Timestamptz(3)
  statusChangedById String?          @map("status_changed_by") @db.Uuid
  createdById       String?          @map("created_by") @db.Uuid
  createdAt         DateTime         @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt         DateTime         @default(now()) @updatedAt @map("updated_at") @db.Timestamptz(3)
  rowVersion        Int              @default(1) @map("row_version")

  statusChangedBy User? @relation("DepartmentStatusChangedBy", fields: [statusChangedById], references: [id], onDelete: Restrict, onUpdate: Restrict)
  createdBy       User? @relation("DepartmentCreatedBy", fields: [createdById], references: [id], onDelete: Restrict, onUpdate: Restrict)

  memberships     DepartmentMembership[]
  roleAssignments UserRoleAssignment[]

  @@index([status])
  @@map("departments")
}

/// Current state of one user's membership of one department (D-4, D-13).
/// One row per (user, department), ever; reinstatement reuses the row (SA only,
/// D-5a). History lives in department_membership_history (D-6).
/// Hand-written: ended/reason/cause CHECKs, column-level UPDATE grant.
model DepartmentMembership {
  id           String           @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  userId       String           @map("user_id") @db.Uuid
  departmentId String           @map("department_id") @db.Uuid
  status       MembershipStatus @default(ACTIVE)
  startedAt    DateTime         @default(now()) @map("started_at") @db.Timestamptz(3)
  addedById    String?          @map("added_by") @db.Uuid
  endedAt      DateTime?        @map("ended_at") @db.Timestamptz(3)
  endedById    String?          @map("ended_by") @db.Uuid
  endReason    String?          @map("end_reason") @db.VarChar(500)
  endCause     String?          @map("end_cause") @db.VarChar(32)
  createdAt    DateTime         @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt    DateTime         @default(now()) @updatedAt @map("updated_at") @db.Timestamptz(3)

  user       User       @relation("MembershipUser", fields: [userId], references: [id], onDelete: Restrict, onUpdate: Restrict)
  department Department @relation(fields: [departmentId], references: [id], onDelete: Restrict, onUpdate: Restrict)
  addedBy    User?      @relation("MembershipAddedBy", fields: [addedById], references: [id], onDelete: Restrict, onUpdate: Restrict)
  endedBy    User?      @relation("MembershipEndedBy", fields: [endedById], references: [id], onDelete: Restrict, onUpdate: Restrict)

  roleAssignments UserRoleAssignment[]          @relation("AssignmentMembership")
  primaryOf       User[]                        @relation("UserPrimaryMembership")
  history         DepartmentMembershipHistory[]

  @@unique([userId, departmentId])
  @@index([departmentId, status])
  @@map("department_memberships")
}

/// Reference data, seeded by the migration (8 roles). Read-only to the app.
model Role {
  code        String    @id @db.VarChar(40)
  name        String    @db.VarChar(100)
  description String?   @db.VarChar(500)
  scope       RoleScope
  isSystem    Boolean   @default(true) @map("is_system")
  createdAt   DateTime  @default(now()) @map("created_at") @db.Timestamptz(3)

  assignments UserRoleAssignment[]

  @@unique([code, scope])
  @@map("roles")
}

/// Role grants. Revoked rows are kept forever and can't be revived (trigger
/// user_role_assignments_revoke_once). Hand-written: scope/department CHECK,
/// revoke CHECKs, partial unique index for active grants (NULLS NOT
/// DISTINCT), partial lookup indexes, trigger, column-level UPDATE grant.
model UserRoleAssignment {
  id           String    @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  userId       String    @map("user_id") @db.Uuid
  roleCode     String    @map("role_code") @db.VarChar(40)
  roleScope    RoleScope @map("role_scope")
  departmentId String?   @map("department_id") @db.Uuid
  grantedById  String?   @map("granted_by") @db.Uuid
  grantedAt    DateTime  @default(now()) @map("granted_at") @db.Timestamptz(3)
  revokedAt    DateTime? @map("revoked_at") @db.Timestamptz(3)
  revokedById  String?   @map("revoked_by") @db.Uuid
  revokeReason String?   @map("revoke_reason") @db.VarChar(500)
  revokeCause  String?   @map("revoke_cause") @db.VarChar(32)

  user       User                  @relation("AssignmentUser", fields: [userId], references: [id], onDelete: Restrict, onUpdate: Restrict)
  role       Role                  @relation(fields: [roleCode, roleScope], references: [code, scope], onDelete: Restrict, onUpdate: Restrict)
  department Department?           @relation(fields: [departmentId], references: [id], onDelete: Restrict, onUpdate: Restrict)
  membership DepartmentMembership? @relation("AssignmentMembership", fields: [userId, departmentId], references: [userId, departmentId], onDelete: Restrict, onUpdate: Restrict)
  grantedBy  User?                 @relation("AssignmentGrantedBy", fields: [grantedById], references: [id], onDelete: Restrict, onUpdate: Restrict)
  revokedBy  User?                 @relation("AssignmentRevokedBy", fields: [revokedById], references: [id], onDelete: Restrict, onUpdate: Restrict)

  history DepartmentMembershipHistory[]

  // Lookup indexes are partial (WHERE revoked_at IS NULL) and therefore
  // hand-written; Prisma ignores partial indexes (T-DB-12a).
  @@map("user_role_assignments")
}

/// Append-only membership history (D-6). abhilekh_app: SELECT plus
/// column-level INSERT; triggers reject UPDATE, DELETE and TRUNCATE for every
/// role and set occurred_at. Not cryptographically immutable (AD-09).
model DepartmentMembershipHistory {
  id               BigInt              @id @default(autoincrement())
  membershipId     String              @map("membership_id") @db.Uuid
  eventType        MembershipEventType @map("event_type")
  roleAssignmentId String?             @map("role_assignment_id") @db.Uuid
  roleCode         String?             @map("role_code") @db.VarChar(40)
  cause            String              @db.VarChar(32)
  reason           String?             @db.VarChar(500)
  actorType        ActorType           @map("actor_type")
  actorUserId      String?             @map("actor_user_id") @db.Uuid
  requestId        String?             @map("request_id") @db.VarChar(64)
  /// Set by the database only (trigger), like audit_events.occurred_at.
  occurredAt       DateTime            @default(now()) @map("occurred_at") @db.Timestamptz(3)

  membership     DepartmentMembership @relation(fields: [membershipId], references: [id], onDelete: Restrict, onUpdate: Restrict)
  roleAssignment UserRoleAssignment?  @relation(fields: [roleAssignmentId], references: [id], onDelete: Restrict, onUpdate: Restrict)
  actorUser      User?                @relation("HistoryActor", fields: [actorUserId], references: [id], onDelete: Restrict, onUpdate: Restrict)

  @@index([membershipId, id])
  @@index([roleAssignmentId])
  @@map("department_membership_history")
}
```

**Why `cause`, `end_cause` and `revoke_cause` are `varchar` with a CHECK, not enums:** they follow the Phase 5 precedent `auth_sessions.end_reason` (varchar + `IN (…)` CHECK). Adding a value later is a CHECK change, not an `ALTER TYPE`. If you prefer enums, the change is mechanical.

**`ActorType` is reused** from `audit_events` (`USER`, `SYSTEM`, `ANONYMOUS`); a CHECK excludes `ANONYMOUS` in the history table.

---

## 4. Relationships and foreign keys

Every FK is `ON DELETE RESTRICT ON UPDATE RESTRICT` and `MATCH SIMPLE` (PostgreSQL's default: if any FK column is NULL, the FK isn't checked). That is exactly what the nullable composite FKs need.

| # | FK (constraint name as generated) | Columns → target | Purpose |
|---|---|---|---|
| F-1 | `department_memberships_user_id_fkey` | `user_id` → `users(id)` | Membership belongs to a real user |
| F-2 | `department_memberships_department_id_fkey` | `department_id` → `departments(id)` | …in a real department |
| F-3 | `department_memberships_added_by_fkey`, `_ended_by_fkey` | → `users(id)` | Actor columns; NULL for SYSTEM |
| F-4 | `departments_created_by_fkey`, `_status_changed_by_fkey` | → `users(id)` | Actor columns |
| F-5 | `user_role_assignments_user_id_fkey` | `user_id` → `users(id)` | |
| F-6 | `user_role_assignments_role_code_role_scope_fkey` | `(role_code, role_scope)` → `roles(code, scope)` | **I-4:** a grant's scope must equal the role's scope, so a platform role can't be stored as a department role or the reverse |
| F-7 | `user_role_assignments_department_id_fkey` | `department_id` → `departments(id)` | Plain FK (lets the department be found even through MATCH SIMPLE) |
| F-8 | `user_role_assignments_user_id_department_id_fkey` | `(user_id, department_id)` → `department_memberships(user_id, department_id)` | **I-3 / C13-3:** a department role can exist only where **that** user has a membership row in **that** department. Platform rows (NULL department) are skipped by MATCH SIMPLE |
| F-9 | `user_role_assignments_granted_by_fkey`, `_revoked_by_fkey` | → `users(id)` | Actor columns |
| F-10 | `users_id_primary_department_id_fkey` | `(id, primary_department_id)` → `department_memberships(user_id, department_id)` | **D-14:** the primary department is one of the user's **own** memberships. NULL skips it |
| F-11 | `department_membership_history_membership_id_fkey` | `membership_id` → `department_memberships(id)` | History row belongs to a membership |
| F-12 | `department_membership_history_role_assignment_id_fkey` | `role_assignment_id` → `user_role_assignments(id)` | Role events point at the exact grant row |
| F-13 | `department_membership_history_actor_user_id_fkey` | `actor_user_id` → `users(id)` | |

**Circular reference** `users` ⇄ `department_memberships` (F-1 and F-10): the user row is inserted with a NULL primary department, then the membership, then the user row is updated, all in one transaction. No deferred FK is needed. Prisma emits all FKs after all tables, so the migration has no ordering problem.

**FK-side indexes:** PostgreSQL doesn't index referencing columns automatically. The referencing columns that are ever looked up are indexed (§6). The actor columns (`created_by`, `ended_by`, …) aren't: they are only checked on deleting a user, which never happens (no DELETE grant). This is the Phase 5 precedent.

---

## 5. Constraints

### 5.1 `departments`

| Constraint | Definition | Purpose |
|---|---|---|
| PK, UQ `departments_code_key` | Prisma | |
| `departments_code_ck` | `code ~ '^[A-Z][A-Z0-9]{1,15}$'` | DB §4.4 |
| `departments_name_ck` | `length(btrim(name)) > 0` | Not blank |
| UQ index `departments_name_lower_uq` | `(lower(name))` | Case-insensitive unique name (functional; hand-written, ignored by Prisma) |
| `departments_inactive_reason_ck` **[new]** | `status = 'ACTIVE' OR status_reason IS NOT NULL` | An inactive department always records why |
| `departments_row_version_ck` | `row_version >= 1` | Optimistic locking (`If-Match`) |
| Trigger `departments_code_immutable` | BEFORE UPDATE OF `code` | Code never changes, for the owner too (column grants already stop the app) |

### 5.2 `department_memberships`

| Constraint | Definition | Purpose |
|---|---|---|
| UQ `department_memberships_user_id_department_id_key` | `(user_id, department_id)` | **C13-1, C13-2, D-4:** many departments per user, never two rows for the same pair. Target of F-8 and F-10 |
| `department_memberships_ended_ck` | `(status = 'ENDED') = (ended_at IS NOT NULL)` | DB §4.5 |
| `department_memberships_end_reason_ck` | `(ended_at IS NULL) = (end_reason IS NULL)` and `end_reason` not blank | **D-8:** mandatory reason |
| `department_memberships_end_cause_ck` **[new]** | `(ended_at IS NULL) = (end_cause IS NULL)`, `end_cause IN ('MANUAL', 'USER_DEACTIVATED')` | **D-15:** distinguishes an administrator's end from the deactivation cascade |
| `department_memberships_ended_by_ck` | `ended_at IS NOT NULL OR ended_by IS NULL` | No stray actor on an active row |
| Trigger `department_memberships_identity_immutable` **[new]** | BEFORE UPDATE: rejects changes to `user_id`, `department_id`, `created_at` | A membership can never be re-pointed, for the owner too |

On **reinstatement** (D-5a) the same row goes back to ACTIVE: `ended_at`, `ended_by`, `end_reason`, `end_cause` → NULL; `started_at` → now; `added_by` → the SA. The previous period survives in the history table (§8), not in the row. That is the D-6 split between current state and history.

### 5.3 `roles`

| Constraint | Definition |
|---|---|
| PK `code`; UQ `roles_code_scope_key` `(code, scope)` | UQ is the target of F-6 |
| `roles_code_ck` | `code ~ '^[A-Z][A-Z_]+$'` |

### 5.4 `user_role_assignments`

| Constraint | Definition | Purpose |
|---|---|---|
| `user_role_assignments_scope_ck` | `(role_scope = 'PLATFORM' AND department_id IS NULL) OR (role_scope = 'DEPARTMENT' AND department_id IS NOT NULL)` | **I-4** |
| `user_role_assignments_revoked_ck` **[changed]** | `(revoked_at IS NULL) = (revoke_cause IS NULL)` | Every revocation has a cause. Replaces DB §4.7's `(revoked_at IS NULL) = (revoked_by IS NULL)`, which made SYSTEM revocations impossible |
| `user_role_assignments_revoke_cause_ck` **[new]** | `revoke_cause IN ('MANUAL', 'MEMBERSHIP_ENDED', 'USER_DEACTIVATED')` | D-15 and P§3.3 cascades |
| `user_role_assignments_revoke_reason_ck` **[new]** | `revoke_cause IS DISTINCT FROM 'MANUAL' OR length(btrim(revoke_reason)) > 0` | A manual revocation always has a reason |
| `user_role_assignments_revoked_by_ck` | `revoked_at IS NOT NULL OR revoked_by IS NULL` | |
| `user_role_assignments_revoked_after_ck` | `revoked_at IS NULL OR revoked_at >= granted_at` | |
| Partial UQ index `user_role_assignments_active_uq` | `(user_id, role_code, department_id) NULLS NOT DISTINCT WHERE revoked_at IS NULL` | **I-5, C13-4, C13-5:** at most one active grant of a role per user per department, or per platform (NULLS NOT DISTINCT makes NULL departments collide). The same role in two departments is allowed |
| Trigger `user_role_assignments_revoke_once` | BEFORE UPDATE | **C13-6:** the only permitted change is the revocation of an active grant. A revoked row can't be changed or revived; grant identity columns can't change. Applies to the owner too |

**C13-5 and "per membership":** there is exactly one membership row per (user, department), and F-8 ties every department grant to it. So "one active grant per role per (user, department)" is the same as "per membership". Platform grants have no membership and use the same key with a NULL department.

### 5.5 `department_membership_history`

See §8.

---

## 6. Indexes

| Index | Columns | Declared in | Serves |
|---|---|---|---|
| `departments_code_key` (UQ) | `code` | Prisma | Lookup by code |
| `departments_name_lower_uq` (UQ) | `lower(name)` | Hand-written | Uniqueness, name search |
| `departments_status_idx` | `status` | Prisma | Listing by status |
| `department_memberships_user_id_department_id_key` (UQ) | `user_id, department_id` | Prisma | FK target; **actor resolution** (leading `user_id`) |
| `department_memberships_department_id_status_idx` | `department_id, status` | Prisma | Department member lists |
| `roles_code_scope_key` (UQ) | `code, scope` | Prisma | FK target |
| `user_role_assignments_active_uq` (partial UQ) | `user_id, role_code, department_id` WHERE active | Hand-written | I-5 |
| `user_role_assignments_user_active_idx` (partial) | `user_id` WHERE active | Hand-written | **Actor resolution** (every request) |
| `user_role_assignments_department_active_idx` (partial) | `department_id, role_code` WHERE active | Hand-written | DA lists, "who holds DA here" |
| `user_role_assignments_platform_active_idx` (partial) | `role_code` WHERE active AND `role_scope = 'PLATFORM'` | Hand-written | **Last-SA count** under the advisory lock |
| `department_membership_history_membership_id_id_idx` | `membership_id, id` | Prisma | A membership's history in order |
| `department_membership_history_role_assignment_id_idx` | `role_assignment_id` | Prisma | A grant's history |
| `users_primary_department_id_idx` | `primary_department_id` | Prisma | F-10 checks, "users whose primary is D" |

**Removed from P§5.3:** the separate `(user_id, status)` membership index. The unique index already leads with `user_id`, and a user has a handful of memberships.

**Drift safety (verified by the Phase 4 spike T-DB-12):** Prisma ignores functional and partial unique indexes, partial plain indexes, CHECKs, triggers and deferrable constraints, so the next generated migration won't drop them. The only known hazard is a **non-partial** NULLS NOT DISTINCT unique index, which must be declared with `@@unique(map:)`. This design has none: the only NULLS NOT DISTINCT index is partial.

---

## 7. Optional database guards (product-owner choice, each separately)

The rules below are enforced by the application in any case (P§5.8). The guards add a **database backstop** for approved rules, at the cost of extra triggers and tests. G-1 and G-2 are constraint triggers **deferred to commit**, so the application may perform the steps of a transaction in any order. G-3 is a plain BEFORE trigger. All three re-read the current rows rather than trusting the queued row image, and **lock what they read `FOR SHARE`**. A concurrent transaction that changes those rows therefore waits, and the later one re-reads the committed result. If two transactions lock in opposite orders, PostgreSQL aborts one (40P01): the check fails safe. This needs READ COMMITTED isolation (§9.5).

`FOR SHARE` requires UPDATE privilege on at least one column of the table. `abhilekh_app` has it on `users`, `departments`, `department_memberships` and `user_role_assignments`; §12 tests this as the app role.

If a guard fires, the application has a bug: the transaction rolls back (including its audit row) and the request fails with 500, logged. The service records such a failure with `recordOutsideTransaction`. Guards are not a substitute for the application's 403/409/422 answers.

**Effect on milestone order (plan change, not schema):** with G-2 in place, the Phase 5 `deactivate`, which doesn't yet end memberships or revoke roles, would fail at commit for any user holding one. The D-15 change to `deactivate` must therefore ship **no later than the first code path that creates memberships** (M5), not in M7 as P§12 currently says.

**Interaction with approved decisions (checked):**
- **D-4:** none.
- **D-13:** supports C13-3 and C13-9.
- **D-14:** G-1 enforces "references an actual membership" and requires it to be ACTIVE. It rejects a transaction that leaves it pointing at an ended membership; clearing it stays the application's job, as D-14 requires.
- **D-15:** G-2 is the D-15 rule; reactivation passes.
- **D-3 and P§3.6:** G-3 never fires on ending or revoking, so department deactivation and read-only access are unaffected.
- **D-21:** PENDING users are untouched.

| Guard | Rule backed up | Trigger(s) | Recommendation |
|---|---|---|---|
| **G-1** | **D-14:** the primary department must be an **ACTIVE** membership of the user. The composite FK F-10 alone accepts an ENDED one (conflict C-14 in the proposal) | `users` AFTER INSERT OR UPDATE OF `primary_department_id`; `department_memberships` AFTER UPDATE OF `status` | **Adopt.** It is the only database-level way to make "cleared when the membership ends" hold |
| **G-2** | **D-15:** a DEACTIVATED user has no ACTIVE membership, no active grant and a NULL primary department | `users` AFTER UPDATE OF `status`; `department_memberships` AFTER INSERT OR UPDATE OF `status`; `user_role_assignments` AFTER INSERT OR UPDATE OF `revoked_at` | **Adopt.** It makes the deactivation cascade all-or-nothing at the database, and stops any grant or reinstatement for a deactivated user (rule 8). It doesn't touch PENDING users (D-21) |
| **G-3** | Rule 8 and **D-17:** a department grant needs an ACTIVE membership in an ACTIVE department; a membership can be created or reinstated only in an ACTIVE department | `user_role_assignments` BEFORE INSERT (DEPARTMENT scope); `department_memberships` BEFORE INSERT OR UPDATE OF `status` (to ACTIVE) | **Adopt.** The application already locks and checks these rows (P§5.9); the guard adds one or two indexed lookups per write |

None of the guards can tell an "automatic" restoration from an explicit SA action. D-15's "reactivation restores nothing" is guaranteed by the reactivation transaction writing only `users.status` (§9.3) and by the revoke-once trigger.

---

## 8. History table: `department_membership_history` (D-6)

### 8.1 Structure

| Column | Type | Null | Notes |
|---|---|---|---|
| id | bigint | NN | `GENERATED ALWAYS AS IDENTITY` (the app can't choose or skip ids), PK |
| membership_id | uuid | NN | F-11 |
| event_type | membership_event_type | NN | `MEMBERSHIP_CREATED`, `MEMBERSHIP_REINSTATED`, `MEMBERSHIP_ENDED`, `ROLE_GRANTED`, `ROLE_REVOKED` |
| role_assignment_id | uuid | NULL | F-12. Required for `ROLE_*`, NULL otherwise (CHECK) |
| role_code | varchar(40) | NULL | Copy for readability; present exactly when `role_assignment_id` is (CHECK); must equal the grant's role (trigger) |
| cause | varchar(32) | NN | `PROVISIONING`, `MANUAL`, `MEMBERSHIP_ENDED`, `USER_DEACTIVATED` (CHECK) |
| reason | varchar(500) | NULL | Required, not blank, for a `MANUAL` `MEMBERSHIP_ENDED` or `ROLE_REVOKED` (CHECK; D-8) |
| actor_type | actor_type | NN | `USER` or `SYSTEM` only (CHECK) |
| actor_user_id | uuid | NULL | F-13. NULL exactly when SYSTEM (CHECK) |
| request_id | varchar(64) | NULL | Same length as `audit_events.request_id`; correlates with the audit row |
| occurred_at | timestamptz(3) | NN | Overwritten with the transaction time by a BEFORE INSERT trigger (the `audit_events` technique) |

**User and department are not copied into the row.** They are reached through `membership_id`, whose (user, department) pair can never change (§5.2 trigger). Copying them would need either an extra unique key to keep the copy consistent or a risk of mismatch. Queries by user or department join `department_memberships` on its indexes.

**Consistency trigger** (BEFORE INSERT): for a role event, the grant must be a **department** grant of the **same user and department** as the membership, with the same `role_code`. Otherwise the insert is rejected.

**Platform roles** (SA, AUD) have no membership, so their history is the `user_role_assignments` rows themselves plus `audit_events`. Primary-department changes are a user preference, recorded in `audit_events` only (`user.update`).

### 8.2 Write restrictions

| Who | SELECT | INSERT | UPDATE | DELETE | TRUNCATE |
|---|---|---|---|---|---|
| `abhilekh_app` | yes | **column-level**, every column except `id` | **no grant** | **no grant** | **no grant** |
| any role, owner included | — | — | **trigger rejects** | **trigger rejects** | **trigger rejects** |

The identity sequence is revoked from `abhilekh_app`. Like `audit_events`, the table is **append-only by grants and triggers, not cryptographically immutable** (AD-09): the owner could disable the triggers.

### 8.3 What writes which rows (always in the same transaction as the change and its audit row)

| Operation | History rows |
|---|---|
| Provisioning with a department (TX1) | `MEMBERSHIP_CREATED` (`PROVISIONING`) + one `ROLE_GRANTED` (`PROVISIONING`) per department role |
| SA adds an existing user (D-5) | `MEMBERSHIP_CREATED` (`MANUAL`) |
| SA reinstates an ENDED membership (D-5a) | `MEMBERSHIP_REINSTATED` (`MANUAL`). **No role is restored** |
| Grant a department role | `ROLE_GRANTED` (`MANUAL`) |
| Revoke a department role | `ROLE_REVOKED` (`MANUAL`, reason required) |
| End a membership (SA or DA, D-8) | `MEMBERSHIP_ENDED` (`MANUAL`, reason required) + one `ROLE_REVOKED` (`MEMBERSHIP_ENDED`) per active department role there |
| Deactivate an account (SA, D-15) | Per ACTIVE membership: `MEMBERSHIP_ENDED` (`USER_DEACTIVATED`); per active department role: `ROLE_REVOKED` (`USER_DEACTIVATED`). Platform role revocations: no history row (audit only) |
| Reactivate an account (SA, D-8a) | **None** (nothing about memberships changes) |
| Department deactivated / reactivated | None (memberships are unchanged, P§3.6) |
| Grant or revoke a platform role; change primary department | None (audit only) |

---

## 9. D-15 and related flows at row level

### 9.1 Deactivation (SA only; ACTIVE users only, D-21 deferred)

One transaction:
1. advisory lock if the target holds active SA, last-SA count;
2. `users` row `FOR UPDATE`;
3. `users.status = DEACTIVATED`, `status_reason`, `status_changed_*`, `primary_department_id = NULL`;
4. `auth_sessions` ended (`USER_DEACTIVATED`);
5. every ACTIVE `department_memberships` row → ENDED (`end_cause = USER_DEACTIVATED`, `end_reason` = the deactivation reason);
6. every active `user_role_assignments` row → revoked (`revoke_cause = USER_DEACTIVATED`), platform roles included;
7. history rows (§8.3);
8. audit rows.

If G-2 is adopted, the commit fails unless 3, 5 and 6 are all complete. Then the Phase 5 Keycloak saga runs.

### 9.2 Reinstatement (SA only, D-5a)

`department_memberships` row `FOR UPDATE` → ENDED → ACTIVE (§5.2), history `MEMBERSHIP_REINSTATED`, audit. G-2 (if adopted) rejects it for a DEACTIVATED user; G-3 rejects it in an INACTIVE department.

### 9.3 Reactivation (SA only, D-8a): verification that nothing is restored

The transaction writes **only** `users.status`, `status_reason`, `status_changed_at`, `status_changed_by`, `updated_at`, `row_version`, plus one audit row.

| Item | After reactivation | Database-level reason it can't come back by itself |
|---|---|---|
| Memberships | Still ENDED | Only an UPDATE of the membership row can reactivate it. That is a separate SA action (D-5a) and writes a `MEMBERSHIP_REINSTATED` history row |
| Role assignments | Still revoked | **Revoke-once trigger:** no UPDATE of a revoked row succeeds, for any role. A new grant is a new row |
| Primary department | Still NULL | It was cleared in 9.1; the previous value exists only in audit; G-1 (if adopted) prevents pointing it at an ENDED membership |

### 9.4 Last-Super-Admin protection under concurrent transactions (new in rev. 2)

The rule (AZ §6.2 rule 4): the last ACTIVE Super Admin can't lose the role or be deactivated. It is enforced by the application, serialized by one PostgreSQL transaction-level advisory lock. **It is not a database rule**; none of G-1…G-3 covers it.

**Protocol (every step is required):**
1. **One constant lock key**, `SUPER_ADMIN_LOCK_KEY`, a fixed `bigint` defined once in `security/authorization`. No other advisory lock uses it.
2. **Every operation that can reduce the number of usable SAs, or create the first one, takes the lock:**
   - revoking a `SUPER_ADMIN` grant;
   - deactivating a user who holds an active `SUPER_ADMIN` grant;
   - bootstrap (§16).

   Deactivation decides whether the target holds SA **after** taking the lock and locking the user row, never before.
3. **The lock is the first statement of the transaction:** `SELECT pg_advisory_xact_lock($SUPER_ADMIN_LOCK_KEY)`. It is released automatically at commit or rollback, so a crash can't leave it held.
4. **Count under the lock, in a new statement:**

   ```sql
   SELECT count(*) FROM "user_role_assignments" a JOIN "users" u ON u."id" = a."user_id"
   WHERE a."role_code" = 'SUPER_ADMIN' AND a."role_scope" = 'PLATFORM' AND a."revoked_at" IS NULL
     AND u."status" = 'ACTIVE';
   ```

   It is served by `user_role_assignments_platform_active_idx`. PENDING Super Admins aren't counted: they can't sign in. If the count is 1 and the operation would remove that one → 409 `LAST_SUPER_ADMIN`, nothing changed, audited DENIED.
5. **Isolation READ COMMITTED** (§9.5). Each statement then sees everything committed before it started. A transaction that waited for the lock counts after the previous holder committed.

**Why this works:** two SAs revoking or deactivating each other at the same moment queue on the same lock. The second one counts after the first has committed, sees one SA left, and is refused. The BE §9 approach, which locked only the target's row, fails here: each transaction locks a different row and both count two.

**Granting SA** doesn't need the lock (it can't reduce the count), but it locks the target user row `FOR UPDATE`. A grant racing with a deactivation of the same user is therefore serialized, and G-2 backs it up.

### 9.5 Transaction isolation requirement (new in rev. 2)

All Phase 6 write transactions run at **READ COMMITTED**, PostgreSQL's and Prisma's default. The implementation must not raise the isolation level for them.

- **The deferred guards (G-1, G-2)** run at commit and must see rows committed by other transactions in the meantime. Under REPEATABLE READ or SERIALIZABLE they would read the transaction's starting snapshot. They would also hit serialization errors on the `FOR SHARE` re-reads.
- **The last-SA count (§9.4)** must see the previous lock holder's committed change.
- A test asserts the level, `current_setting('transaction_isolation') = 'read committed'`, inside a Prisma interactive transaction.

---

## 10. Migration strategy

### 10.1 Shape

- **One migration**, `<timestamp>_departments_and_roles`. The timestamp is chosen at M1, later than `20261205000000`.
- **Part 1:** generated by `prisma migrate diff --from-migrations prisma/migrations --to-schema prisma/schema.prisma --script`. It is kept as generated except **one documented edit:** `department_membership_history.id` `BIGSERIAL` → `BIGINT GENERATED ALWAYS AS IDENTITY`, as already done for `audit_events` in the baseline migration.
- **Part 2:** the hand-written block below the existing marker, in this order: CHECKs → functional and partial indexes → functions and triggers → guards G-1…G-3 (approved) → grants → role seed → `REVOKE … ON FUNCTION … FROM PUBLIC`.
- **Purely additive.** No existing column, constraint, index, trigger or grant is altered or dropped. `users` gains one nullable column, its index and its FK. The Phase 5 `users`/`auth_sessions` grants (table-level SELECT, INSERT, UPDATE) already cover the new column.
- **Existing data:** existing `users` rows get `primary_department_id = NULL`. No backfill is needed: there are no memberships or grants yet, and therefore no history.
- **Consequence to note:** after the migration, no user holds any role. The administration routes are unusable until the first Super Admin is created by the bootstrap CLI (D-7, approved 2026-12-07; built in M6). Phase 5 behaviour is unchanged.

### 10.2 Part 1: generated SQL (actual `prisma migrate diff` output, schema-to-schema)

The `CREATE TYPE` and `CREATE TABLE` statements match the models in §3 column for column. The indexes and foreign keys are:

```sql
-- AlterTable
ALTER TABLE "users" ADD COLUMN     "primary_department_id" UUID;

-- (CREATE TYPE ×4 and CREATE TABLE ×5 omitted here; identical to §3)

CREATE UNIQUE INDEX "departments_code_key" ON "departments"("code");
CREATE INDEX "departments_status_idx" ON "departments"("status");
CREATE INDEX "department_memberships_department_id_status_idx" ON "department_memberships"("department_id", "status");
CREATE UNIQUE INDEX "department_memberships_user_id_department_id_key" ON "department_memberships"("user_id", "department_id");
CREATE UNIQUE INDEX "roles_code_scope_key" ON "roles"("code", "scope");
CREATE INDEX "department_membership_history_membership_id_id_idx" ON "department_membership_history"("membership_id", "id");
CREATE INDEX "department_membership_history_role_assignment_id_idx" ON "department_membership_history"("role_assignment_id");
CREATE INDEX "users_primary_department_id_idx" ON "users"("primary_department_id");

ALTER TABLE "users" ADD CONSTRAINT "users_id_primary_department_id_fkey" FOREIGN KEY ("id", "primary_department_id") REFERENCES "department_memberships"("user_id", "department_id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "departments" ADD CONSTRAINT "departments_status_changed_by_fkey" FOREIGN KEY ("status_changed_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "departments" ADD CONSTRAINT "departments_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "department_memberships" ADD CONSTRAINT "department_memberships_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "department_memberships" ADD CONSTRAINT "department_memberships_department_id_fkey" FOREIGN KEY ("department_id") REFERENCES "departments"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "department_memberships" ADD CONSTRAINT "department_memberships_added_by_fkey" FOREIGN KEY ("added_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "department_memberships" ADD CONSTRAINT "department_memberships_ended_by_fkey" FOREIGN KEY ("ended_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "user_role_assignments" ADD CONSTRAINT "user_role_assignments_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "user_role_assignments" ADD CONSTRAINT "user_role_assignments_role_code_role_scope_fkey" FOREIGN KEY ("role_code", "role_scope") REFERENCES "roles"("code", "scope") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "user_role_assignments" ADD CONSTRAINT "user_role_assignments_department_id_fkey" FOREIGN KEY ("department_id") REFERENCES "departments"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "user_role_assignments" ADD CONSTRAINT "user_role_assignments_user_id_department_id_fkey" FOREIGN KEY ("user_id", "department_id") REFERENCES "department_memberships"("user_id", "department_id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "user_role_assignments" ADD CONSTRAINT "user_role_assignments_granted_by_fkey" FOREIGN KEY ("granted_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "user_role_assignments" ADD CONSTRAINT "user_role_assignments_revoked_by_fkey" FOREIGN KEY ("revoked_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "department_membership_history" ADD CONSTRAINT "department_membership_history_membership_id_fkey" FOREIGN KEY ("membership_id") REFERENCES "department_memberships"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "department_membership_history" ADD CONSTRAINT "department_membership_history_role_assignment_id_fkey" FOREIGN KEY ("role_assignment_id") REFERENCES "user_role_assignments"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "department_membership_history" ADD CONSTRAINT "department_membership_history_actor_user_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
```

In M1 the same output is produced with `--from-migrations` (that variant needs a shadow database, which Prisma wipes; in M1 it is **`abhilekh_phase6_migration_shadow` on the isolated test server**, never the existing `abhilekh_shadow` (P§12.1, Option B); it isn't run in M0b).

### 10.3 Part 2: hand-written SQL (draft, not executed)

```sql
-- ===================== HAND-WRITTEN (not expressible in Prisma) =====================
-- Part 1 edit (documented): department_membership_history."id" is
--   BIGINT NOT NULL GENERATED ALWAYS AS IDENTITY   (instead of BIGSERIAL; as audit_events)

-- ---------- departments (DB §4.4) ----------
ALTER TABLE "departments"
  ADD CONSTRAINT "departments_code_ck" CHECK ("code" ~ '^[A-Z][A-Z0-9]{1,15}$'),
  ADD CONSTRAINT "departments_name_ck" CHECK (length(btrim("name")) > 0),
  ADD CONSTRAINT "departments_inactive_reason_ck" CHECK ("status" = 'ACTIVE' OR "status_reason" IS NOT NULL),
  ADD CONSTRAINT "departments_row_version_ck" CHECK ("row_version" >= 1);

CREATE UNIQUE INDEX "departments_name_lower_uq" ON "departments" (lower("name"));

CREATE FUNCTION "departments_code_immutable"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."code" IS DISTINCT FROM OLD."code" THEN
    RAISE EXCEPTION 'departments.code is immutable' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "departments_code_immutable"
  BEFORE UPDATE OF "code" ON "departments"
  FOR EACH ROW EXECUTE FUNCTION "departments_code_immutable"();

-- ---------- department_memberships (DB §4.5, D-4, D-8, D-15) ----------
ALTER TABLE "department_memberships"
  ADD CONSTRAINT "department_memberships_ended_ck" CHECK (("status" = 'ENDED') = ("ended_at" IS NOT NULL)),
  ADD CONSTRAINT "department_memberships_end_reason_ck"
    CHECK ((("ended_at" IS NULL) = ("end_reason" IS NULL)) AND ("end_reason" IS NULL OR length(btrim("end_reason")) > 0)),
  ADD CONSTRAINT "department_memberships_end_cause_ck"
    CHECK ((("ended_at" IS NULL) = ("end_cause" IS NULL)) AND ("end_cause" IS NULL OR "end_cause" IN ('MANUAL', 'USER_DEACTIVATED'))),
  ADD CONSTRAINT "department_memberships_ended_by_ck" CHECK ("ended_at" IS NOT NULL OR "ended_by" IS NULL);

CREATE FUNCTION "department_memberships_identity_immutable"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW."user_id", NEW."department_id", NEW."created_at") IS DISTINCT FROM (OLD."user_id", OLD."department_id", OLD."created_at") THEN
    RAISE EXCEPTION 'department_memberships: user, department and created_at are immutable' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "department_memberships_identity_immutable"
  BEFORE UPDATE ON "department_memberships"
  FOR EACH ROW EXECUTE FUNCTION "department_memberships_identity_immutable"();

-- ---------- roles (DB §4.6) ----------
ALTER TABLE "roles" ADD CONSTRAINT "roles_code_ck" CHECK ("code" ~ '^[A-Z][A-Z_]+$');

-- ---------- user_role_assignments (DB §4.7, I-3..I-5, D-15) ----------
ALTER TABLE "user_role_assignments"
  ADD CONSTRAINT "user_role_assignments_scope_ck"
    CHECK (("role_scope" = 'PLATFORM' AND "department_id" IS NULL) OR ("role_scope" = 'DEPARTMENT' AND "department_id" IS NOT NULL)),
  ADD CONSTRAINT "user_role_assignments_revoked_ck" CHECK (("revoked_at" IS NULL) = ("revoke_cause" IS NULL)),
  ADD CONSTRAINT "user_role_assignments_revoke_cause_ck"
    CHECK ("revoke_cause" IS NULL OR "revoke_cause" IN ('MANUAL', 'MEMBERSHIP_ENDED', 'USER_DEACTIVATED')),
  ADD CONSTRAINT "user_role_assignments_revoke_reason_ck"
    CHECK ("revoke_cause" IS DISTINCT FROM 'MANUAL' OR length(btrim(coalesce("revoke_reason", ''))) > 0),
  ADD CONSTRAINT "user_role_assignments_revoked_by_ck" CHECK ("revoked_at" IS NOT NULL OR "revoked_by" IS NULL),
  ADD CONSTRAINT "user_role_assignments_revoked_after_ck" CHECK ("revoked_at" IS NULL OR "revoked_at" >= "granted_at");

CREATE UNIQUE INDEX "user_role_assignments_active_uq"
  ON "user_role_assignments" ("user_id", "role_code", "department_id") NULLS NOT DISTINCT
  WHERE "revoked_at" IS NULL;
CREATE INDEX "user_role_assignments_user_active_idx"
  ON "user_role_assignments" ("user_id") WHERE "revoked_at" IS NULL;
CREATE INDEX "user_role_assignments_department_active_idx"
  ON "user_role_assignments" ("department_id", "role_code") WHERE "revoked_at" IS NULL;
CREATE INDEX "user_role_assignments_platform_active_idx"
  ON "user_role_assignments" ("role_code") WHERE "revoked_at" IS NULL AND "role_scope" = 'PLATFORM';

CREATE FUNCTION "user_role_assignments_revoke_once"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."revoked_at" IS NOT NULL THEN
    RAISE EXCEPTION 'user_role_assignments: a revoked grant can never be changed' USING ERRCODE = 'P0001';
  END IF;
  IF (NEW."id", NEW."user_id", NEW."role_code", NEW."role_scope", NEW."department_id", NEW."granted_by", NEW."granted_at")
     IS DISTINCT FROM
     (OLD."id", OLD."user_id", OLD."role_code", OLD."role_scope", OLD."department_id", OLD."granted_by", OLD."granted_at") THEN
    RAISE EXCEPTION 'user_role_assignments: grant identity is immutable' USING ERRCODE = 'P0001';
  END IF;
  IF NEW."revoked_at" IS NULL THEN
    RAISE EXCEPTION 'user_role_assignments: the only permitted change is revocation' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "user_role_assignments_revoke_once"
  BEFORE UPDATE ON "user_role_assignments"
  FOR EACH ROW EXECUTE FUNCTION "user_role_assignments_revoke_once"();

-- ---------- department_membership_history (D-6) ----------
ALTER TABLE "department_membership_history"
  ADD CONSTRAINT "department_membership_history_role_event_ck"
    CHECK (("event_type" IN ('ROLE_GRANTED', 'ROLE_REVOKED')) = ("role_assignment_id" IS NOT NULL)),
  ADD CONSTRAINT "department_membership_history_role_code_ck"
    CHECK (("role_assignment_id" IS NULL) = ("role_code" IS NULL)),
  ADD CONSTRAINT "department_membership_history_cause_ck"
    CHECK ("cause" IN ('PROVISIONING', 'MANUAL', 'MEMBERSHIP_ENDED', 'USER_DEACTIVATED')),
  ADD CONSTRAINT "department_membership_history_reason_ck"
    CHECK (NOT ("event_type" IN ('MEMBERSHIP_ENDED', 'ROLE_REVOKED') AND "cause" = 'MANUAL')
           OR length(btrim(coalesce("reason", ''))) > 0),
  ADD CONSTRAINT "department_membership_history_actor_ck"
    CHECK ("actor_type" IN ('USER', 'SYSTEM') AND (("actor_type" = 'SYSTEM') = ("actor_user_id" IS NULL)));

CREATE FUNCTION "department_membership_history_before_insert"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  m_user uuid; m_dept uuid; a_user uuid; a_dept uuid; a_role varchar;
BEGIN
  NEW."occurred_at" := now();   -- database time only (as audit_events)
  IF NEW."role_assignment_id" IS NOT NULL THEN
    SELECT "user_id", "department_id" INTO m_user, m_dept FROM "department_memberships" WHERE "id" = NEW."membership_id";
    SELECT "user_id", "department_id", "role_code" INTO a_user, a_dept, a_role FROM "user_role_assignments" WHERE "id" = NEW."role_assignment_id";
    IF a_dept IS NULL OR a_user IS DISTINCT FROM m_user OR a_dept IS DISTINCT FROM m_dept OR a_role IS DISTINCT FROM NEW."role_code" THEN
      RAISE EXCEPTION 'department_membership_history: role assignment does not belong to this membership' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "department_membership_history_before_insert"
  BEFORE INSERT ON "department_membership_history"
  FOR EACH ROW EXECUTE FUNCTION "department_membership_history_before_insert"();

CREATE FUNCTION "department_membership_history_reject_change"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'department_membership_history is append-only: % rejected', TG_OP
    USING ERRCODE = 'P0001', HINT = 'D-6: membership history is never modified or removed';
END;
$$;
CREATE TRIGGER "department_membership_history_append_only"
  BEFORE UPDATE OR DELETE ON "department_membership_history"
  FOR EACH ROW EXECUTE FUNCTION "department_membership_history_reject_change"();
CREATE TRIGGER "department_membership_history_no_truncate"
  BEFORE TRUNCATE ON "department_membership_history"
  FOR EACH STATEMENT EXECUTE FUNCTION "department_membership_history_reject_change"();

-- ---------- Guard G-1 (approved with M0b): primary department is an ACTIVE membership (D-14) ----------
-- Rev. 2: the user id is chosen with IF/ELSE, not a CASE expression (PL/pgSQL
-- resolves every NEW field in an expression when preparing it, so NEW."user_id"
-- would fail on "users"); rows read are locked FOR SHARE so that two concurrent
-- transactions can't both pass (§9.5).
CREATE FUNCTION "guard_primary_department_active"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE uid uuid; pid uuid; mstatus "membership_status";
BEGIN
  IF TG_TABLE_NAME = 'users' THEN uid := NEW."id"; ELSE uid := NEW."user_id"; END IF;
  SELECT u."primary_department_id" INTO pid FROM "users" u WHERE u."id" = uid FOR SHARE;
  IF pid IS NULL THEN RETURN NULL; END IF;
  SELECT m."status" INTO mstatus FROM "department_memberships" m
   WHERE m."user_id" = uid AND m."department_id" = pid FOR SHARE;
  IF mstatus IS DISTINCT FROM 'ACTIVE' THEN
    RAISE EXCEPTION 'users.primary_department_id must reference an ACTIVE membership (D-14)' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER "users_primary_department_active"
  AFTER INSERT OR UPDATE OF "primary_department_id" ON "users"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "guard_primary_department_active"();
CREATE CONSTRAINT TRIGGER "department_memberships_primary_active"
  AFTER UPDATE OF "status" ON "department_memberships"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "guard_primary_department_active"();

-- ---------- Guard G-2 (approved with M0b): a DEACTIVATED user holds nothing (D-15) ----------
-- Rev. 2: IF/ELSE instead of CASE (as G-1); the user row is locked FOR SHARE,
-- which serializes this check against any concurrent change to that user (§9.5).
CREATE FUNCTION "guard_deactivated_user_holds_nothing"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE uid uuid; ustatus "user_status"; pid uuid;
BEGIN
  IF TG_TABLE_NAME = 'users' THEN uid := NEW."id"; ELSE uid := NEW."user_id"; END IF;
  SELECT u."status", u."primary_department_id" INTO ustatus, pid FROM "users" u WHERE u."id" = uid FOR SHARE;
  IF ustatus IS DISTINCT FROM 'DEACTIVATED' THEN RETURN NULL; END IF;
  IF pid IS NOT NULL
     OR EXISTS (SELECT 1 FROM "department_memberships" m WHERE m."user_id" = uid AND m."status" = 'ACTIVE')
     OR EXISTS (SELECT 1 FROM "user_role_assignments" a WHERE a."user_id" = uid AND a."revoked_at" IS NULL) THEN
    RAISE EXCEPTION 'a DEACTIVATED user may hold no active membership, role or primary department (D-15)' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER "users_deactivated_holds_nothing"
  AFTER UPDATE OF "status" ON "users"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "guard_deactivated_user_holds_nothing"();
CREATE CONSTRAINT TRIGGER "department_memberships_deactivated_user"
  AFTER INSERT OR UPDATE OF "status" ON "department_memberships"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "guard_deactivated_user_holds_nothing"();
CREATE CONSTRAINT TRIGGER "user_role_assignments_deactivated_user"
  AFTER INSERT OR UPDATE OF "revoked_at" ON "user_role_assignments"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "guard_deactivated_user_holds_nothing"();

-- ---------- Guard G-3 (approved with M0b): grants and memberships only where ACTIVE (rule 8, D-17) ----------
-- Rev. 2: branches on TG_OP before reading OLD; the department and membership
-- rows are locked FOR SHARE, so a concurrent department deactivation or
-- membership end waits for this transaction (or this one sees its result).
CREATE FUNCTION "guard_active_department_membership"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'user_role_assignments' THEN
    IF NEW."role_scope" <> 'DEPARTMENT' THEN RETURN NEW; END IF;
    PERFORM 1 FROM "departments" d WHERE d."id" = NEW."department_id" AND d."status" = 'ACTIVE' FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'department role requires an ACTIVE department (D-17)' USING ERRCODE = '23514';
    END IF;
    PERFORM 1 FROM "department_memberships" m
     WHERE m."user_id" = NEW."user_id" AND m."department_id" = NEW."department_id" AND m."status" = 'ACTIVE' FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'department role requires an ACTIVE membership' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  -- department_memberships: only a row becoming ACTIVE (insert or reinstatement) is checked.
  IF NEW."status" <> 'ACTIVE' THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' THEN
    IF OLD."status" = 'ACTIVE' THEN RETURN NEW; END IF;
  END IF;
  PERFORM 1 FROM "departments" d WHERE d."id" = NEW."department_id" AND d."status" = 'ACTIVE' FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'membership requires an ACTIVE department (D-17)' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "user_role_assignments_active_department"
  BEFORE INSERT ON "user_role_assignments"
  FOR EACH ROW EXECUTE FUNCTION "guard_active_department_membership"();
CREATE TRIGGER "department_memberships_active_department"
  BEFORE INSERT OR UPDATE OF "status" ON "department_memberships"
  FOR EACH ROW EXECUTE FUNCTION "guard_active_department_membership"();

-- ---------- Grants (AD-10, I-12): never DELETE or TRUNCATE ----------
REVOKE ALL ON "departments", "department_memberships", "roles", "user_role_assignments", "department_membership_history" FROM "abhilekh_app";

GRANT SELECT, INSERT ON "departments" TO "abhilekh_app";
GRANT UPDATE ("name", "description", "status", "status_reason", "status_changed_at", "status_changed_by", "updated_at", "row_version")
  ON "departments" TO "abhilekh_app";

GRANT SELECT, INSERT ON "department_memberships" TO "abhilekh_app";
GRANT UPDATE ("status", "started_at", "added_by", "ended_at", "ended_by", "end_reason", "end_cause", "updated_at")
  ON "department_memberships" TO "abhilekh_app";

GRANT SELECT ON "roles" TO "abhilekh_app";

GRANT SELECT, INSERT ON "user_role_assignments" TO "abhilekh_app";
GRANT UPDATE ("revoked_at", "revoked_by", "revoke_reason", "revoke_cause") ON "user_role_assignments" TO "abhilekh_app";

GRANT SELECT ON "department_membership_history" TO "abhilekh_app";
GRANT INSERT ("membership_id", "event_type", "role_assignment_id", "role_code", "cause", "reason",
              "actor_type", "actor_user_id", "request_id", "occurred_at")
  ON "department_membership_history" TO "abhilekh_app";
REVOKE ALL ON SEQUENCE "department_membership_history_id_seq" FROM "abhilekh_app";

-- ---------- Role seed (8 roles; Q-01, Q-15, D-1) ----------
INSERT INTO "roles" ("code", "name", "description", "scope") VALUES
  ('SUPER_ADMIN',           'Super Admin',           'Platform administration. No case, document or audit-reading access.', 'PLATFORM'),
  ('AUDITOR',               'Auditor',               'Reads audit records only (Q-15, D-2b).',                              'PLATFORM'),
  ('DEPARTMENT_ADMIN',      'Department Admin',      'Administers users, memberships and operational roles where held.',    'DEPARTMENT'),
  ('INVESTIGATING_OFFICER', 'Investigating Officer', 'Creates cases in authorized departments (Phase 7).',                  'DEPARTMENT'),
  ('POLICE_OFFICER',        'Police Officer',        'Operational work through case membership (Phase 7).',                 'DEPARTMENT'),
  ('FORENSIC_EXPERT',       'Forensic Expert',       'Forensic contribution through case membership (Phases 7-8).',         'DEPARTMENT'),
  ('PROSECUTOR',            'Prosecutor',            'Review through case membership (Phases 7-8).',                        'DEPARTMENT'),
  ('COURT_AUTHORITY',       'Court Authority',       'Time-limited document access grants (Phase 8).',                      'DEPARTMENT');

-- ---------- Function hygiene ----------
REVOKE ALL ON FUNCTION "departments_code_immutable"(), "department_memberships_identity_immutable"(),
  "user_role_assignments_revoke_once"(), "department_membership_history_before_insert"(),
  "department_membership_history_reject_change"(), "guard_primary_department_active"(),
  "guard_deactivated_user_holds_nothing"(), "guard_active_department_membership"() FROM PUBLIC;
```

Guard blocks not approved are left out of the migration and out of the final REVOKE list.

**Notes on the draft:**
- Trigger functions run with the invoker's rights. The guards and the history trigger only read tables `abhilekh_app` can SELECT, so no `SECURITY DEFINER` is needed.
- G-1 and G-2 re-read the current rows at commit instead of trusting `NEW`, because a deferred trigger queued early in a transaction would otherwise see a stale value.
- The seed is in the migration, so dev, test and production get identical rows and no `system.seed_reference_data` audit row is written (P§5.4 trade-off).
- The column-level UPDATE grants work with Prisma because Prisma's `update` writes only the fields given, plus `@updatedAt` columns (included in each grant). This is the pattern already proven by `audit_events`' column-level INSERT.

### 10.4 Applying it (only after the implementation plan is approved; boundary in P§12.1)

1. **M1, test database only:** write the migration (Part 1 generated, Part 2 from §10.3 as approved). Run the T-DB suite (§12) against **`abhilekh_phase6_migration_test` on the isolated test server** (P§12.1, [PHASE_6_TEST_ISOLATION_DESIGN.md](PHASE_6_TEST_ISOLATION_DESIGN.md)), after the Phase 5 baseline is established there. The existing `abhilekh_test` and `abhilekh_shadow` are not used or reset. Run the drift check against the test shadow database.
2. **Development database:** `prisma migrate deploy` as `abhilekh_owner`, only after explicit approval. Never `migrate dev` or `migrate reset` against development data; no `docker compose down -v`. The migration is additive, so existing development rows are untouched.
3. **Backup before step 2:** optional `pg_dump` of the development database; your call.
4. **Forward-only.** If something must be undone, it is undone by a new migration, never by editing or deleting an applied one.
5. Regenerate the Prisma client. Export the new enums and types from `database/src/index.ts`. Update the T-INT-11 table list and T-DB-02 object lists.
6. Production: Phase 10 (deployment), not Phase 6.

---

## 11. Refinements to the proposal's §5 introduced here (each needs approval with M0b)

| # | Refinement | Reason |
|---|---|---|
| R-1 | `department_memberships.end_cause` (`MANUAL` / `USER_DEACTIVATED`) | D-15: tell an administrator's end from the cascade without parsing free text |
| R-2 | `user_role_assignments.revoke_cause`; the revoke CHECK keys on the cause; reason mandatory for `MANUAL` | Replaces P§5.5's "free text **or** system code in `revoke_reason`", which mixes two kinds of value in one column |
| R-3 | History table **without** `user_id`/`department_id` copies; consistency trigger instead; indexes `(membership_id, id)` and `(role_assignment_id)` | No way for the copy to disagree with the membership (P§5.5a outline had the copies) |
| R-4 | Event `MEMBERSHIP_REINSTATED` (was `MEMBERSHIP_REACTIVATED`); no `PRIMARY_*` events; no `BOOTSTRAP` cause | Wording of D-5a; the primary department is a preference (audit only); bootstrap grants a platform role, which has no membership |
| R-5 | Drop the `(user_id, status)` membership index; active-grant lookup indexes partial and hand-written; new `platform_active` index for the last-SA count | Fewer, sharper indexes |
| R-6 | `departments_inactive_reason_ck` | An INACTIVE department always records why |
| R-7 | `department_memberships_identity_immutable` trigger | Same protection for the owner as `users_subject_immutable` gives `keycloak_subject` |
| R-8 | History `id` as `GENERATED ALWAYS` identity; `request_id` varchar(64) | Same as `audit_events` |
| R-9 | Guards G-1, G-2, G-3 | §7, product-owner choice each |

---

## 12. Tests (database layer, M1)

Run as `abhilekh_app` unless marked **(owner)**. Numbering continues the existing T-DB series; final numbers are set in M1.

| Area | Test |
|---|---|
| Migration | T-DB-01 deploy from empty, then no-op; T-DB-03 no drift (migrations = schema, database = migrations); **T-DB-04 extended:** the next generated migration drops or alters none of the Phase 6 hand-written objects; T-DB-02 extended: every CHECK, index, trigger, constraint trigger (if adopted), grant and the seed exist as listed in §10.3 |
| Grants | Exact table and column privileges per table (§10.3); no DELETE/TRUNCATE anywhere; `roles` SELECT only; history: SELECT + column INSERT only, sequence not usable; UPDATE of `departments.code`, `department_memberships.user_id/department_id`, `user_role_assignments.role_code/department_id` → 42501 |
| Departments | Code pattern; code immutable (app 42501, **owner** P0001); `lower(name)` duplicate → 23505; blank name → 23514; INACTIVE without reason → 23514 |
| Memberships | Two departments for one user → ok; same pair twice → 23505; ENDED without `ended_at`/reason/cause → 23514; bad `end_cause` → 23514; re-point user or department **(owner)** → P0001; reinstatement clears end columns → ok |
| Role assignments | Department role without membership → 23503 (F-8); platform role with department → 23514; role stored with the wrong scope → 23503 (F-6); same role in two departments → ok; duplicate active grant (department) → 23505; **duplicate active platform grant → 23505 (NULLS NOT DISTINCT)**; re-grant after revoke → ok; revoked row changed **(app and owner)** → P0001; un-revoke → P0001; change of `role_code` on an active row **(owner)** → P0001; revoke with cause `MANUAL` and no reason → 23514; revoke with cause `USER_DEACTIVATED` and no reason and NULL `revoked_by` → ok (SYSTEM) |
| Primary department | Pointing at another user's membership → 23503 (F-10); at own ACTIVE membership → ok; **G-1:** at own ENDED membership → 23514 at commit; ending the primary membership without clearing it → 23514 at commit; clearing and ending in either order in one transaction → ok |
| History | Insert as app → ok and `occurred_at` overridden; UPDATE, DELETE, TRUNCATE **(app and owner)** → rejected; role event without `role_assignment_id` → 23514; role event whose grant belongs to another user/department or is a platform grant → P0001; `MANUAL` end without reason → 23514; SYSTEM actor with a user id → 23514; `ANONYMOUS` → 23514 |
| D-15 (G-2) | Full deactivation cascade in one transaction → commits; deactivation leaving one ACTIVE membership, one active grant or a primary department → 23514 at commit; grant to or reinstatement of a DEACTIVATED user → 23514; PENDING users unaffected |
| D-15 reactivation | After deactivate + reactivate: zero ACTIVE memberships, zero active grants, NULL primary; every ended and revoked row byte-for-byte unchanged; count of history rows unchanged by reactivation |
| G-3 | Grant in an INACTIVE department or on an ENDED membership → 23514; membership insert or reinstatement in an INACTIVE department → 23514; **ending a membership and revoking a role in an INACTIVE department → ok**; platform grant → unaffected |
| Guards as the app role (rev. 2) | Each guard fires correctly when the transaction runs as `abhilekh_app` (proves the `FOR SHARE` privilege is sufficient); provisioning-style insert of a user with NULL primary → ok; reinstatement → passes G-1 |
| Concurrency (rev. 2; two app-role sessions, coordinated with a test advisory lock or explicit waits) | **G-1:** session A sets the primary department to D1 while session B ends the D1 membership → never both commit. **G-2:** A deactivates U while B grants U a role → never both commit; the survivor's state satisfies D-15. **G-3:** A grants a role in D while B deactivates D → either the grant commits first and D deactivates afterwards (grant kept, P§3.6), or the grant fails; never a grant created after D's deactivation committed. A 40P01 deadlock abort counts as a pass (fails safe) |
| Last SA (rev. 2, §9.4) | SA1 and SA2 the only ACTIVE SAs: concurrent "SA1 revokes SA2" and "SA2 revokes SA1" → exactly one succeeds, the other 409; same for mutual deactivation; with a PENDING SA present the count ignores it; revocation of the last SA → 409 with nothing changed |
| Isolation (rev. 2, §9.5) | Inside a Prisma interactive transaction, `current_setting('transaction_isolation')` = `read committed` |
| Owner-only protections | As the app role: `ALTER TABLE … DISABLE TRIGGER` on any Phase 6 table → 42501; `DROP`/`TRUNCATE` → 42501 |
| Migration atomicity (M1 gate) | On `abhilekh_phase6_migration_test` (isolated test server) only: apply a copy of the migration with a deliberate error in its last statement → nothing from it exists afterwards, and Prisma reports it as failed; then mark it rolled back (no reset) |
| Seed | Exactly 8 roles with the scopes in §10.3; `AUDITOR` is PLATFORM |
| Phase 5 regression | Every existing T-DB test (`users`, `auth_sessions`, `audit_events`) unchanged and green |

Service-level and API tests (D-5, D-5a, D-8, D-8a, D-15, D-20, D-21) stay in the proposal's §13.

---

## 13. D-13 conditions: how this schema meets each

| # | Condition | Met by |
|---|---|---|
| C13-1 | Multiple simultaneous memberships | UQ on the pair (§5.2) |
| C13-2 | Unique `user_id` + `department_id` | `department_memberships_user_id_department_id_key` |
| C13-3 | Department role scoped to its membership | F-8 composite FK (+ G-3 for ACTIVE) |
| C13-4 | Same role in different departments | `department_id` in the active-grant key |
| C13-5 | No duplicate active grant within a membership | `user_role_assignments_active_uq` (§5.4 note) |
| C13-6 | Preserve membership and role history | History table (§8), revoke-once trigger, no DELETE |
| C13-7 | FKs and restrictive deletion | All FKs RESTRICT/RESTRICT (§4); no DELETE/TRUNCATE grants; history rejects delete for the owner too |
| C13-8 | Audit all administrative changes | Unchanged `audit_events`, written in the same transaction (application) |
| C13-9 | Transactions for membership and role changes | Application (P§5.9); G-1/G-2 deferred to commit assume it |
| C13-10 | Existing Phase 5 protections preserved | No Phase 5 object altered (§10.1) |
| C13-11 | Final schema for review before implementation | This document |
| C13-12 | No migration without implementation approval | §10.4 |

---

## 14. What was approved (product owner, 2026-12-07)

1. The Prisma models in §3 and the FKs in §4.
2. The constraints and indexes in §5–§6.
3. Each guard, **G-1**, **G-2** and **G-3** (all recommended), in the corrected rev. 2 form.
4. The history table design in §8.
5. The Super Admin locking protocol (§9.4) and the isolation requirement (§9.5).
6. The migration shape and application procedure in §10.
7. Refinements R-1…R-9 (§11).
8. The test list in §12.

Approving M0b did **not** by itself authorize implementation or running any migration (C13-12). The implementation plan was approved on 2026-12-07 (P§0e), with migrations limited to the isolated test server.

**Separate from the schema approval** (no schema effect, but needed before the migration is approved):
- **D-7** and its sub-decisions (§16): **APPROVED 2026-12-07**;
- the milestone change in §7 (the D-15 `deactivate` change moves to M5): **written into the corrected implementation plan (P§12), approved on 2026-12-07 (C13-12, P§0e).**

D-12 and P-14 were approved on 2026-12-07 (P§0c); they don't affect this schema.

## 15. Open points and risks

| # | Point | Effect |
|---|---|---|
| C-1 | Composite relations mixing a required and an optional field (F-8, F-10): **`prisma validate` accepts them as optional relations** (checked 2026-12-06). Runtime behaviour of the generated client on these relations (e.g. `include: { membership: true }` on a platform grant) is untested | M1: one client test per relation; the services don't depend on these relation fields anyway |
| C-2 | Constraint triggers (G-1, G-2) are new to this codebase. The Phase 4 spike covered plain triggers and a deferrable FK, not constraint triggers | T-DB-04 extended to prove the next generated migration leaves them alone |
| C-3 | After deployment nobody holds SA until the bootstrap CLI exists (D-7, §16) | **Resolved as a decision:** D-7 approved 2026-12-07. The CLI is built in M6; until then the administration routes are unusable, as recorded in §10.1 |
| C-4 | Prisma 8 is available (the CLI showed an update notice). The project pins 7.10.1; no upgrade is proposed | None |
| C-5 (rev. 2) | **M1 gate:** `User.primaryMembership` includes `id` among its relation fields. `prisma validate` accepts it, but the generated client's create and update input types haven't been checked against the Phase 5 code | Before writing the migration: generate the client from the draft schema in a scratch copy and typecheck the backend. If Phase 5 code fails to compile, the fix is in the code (unchecked inputs), not the schema; report before changing Phase 5 |
| C-6 (rev. 2) | **M1 gate:** whether `prisma migrate deploy` applies this migration atomically is unverified | Migration-atomicity test in §12, on `abhilekh_phase6_migration_test` on the isolated test server only (P§12.1), before any development-database apply |
| C-7 (rev. 2) | **Plan change:** G-2 requires the D-15 `deactivate` change no later than M5 (§7) | **Written into P§12 (2026-12-07):** the change is now in M5. The corrected plan was approved on 2026-12-07 (C13-12, P§0e) |
| C-8 (rev. 2) | Guard failures roll back their own audit row | The service records unexpected commit failures with `recordOutsideTransaction` |

---

## 16. Super Admin bootstrap (D-7, APPROVED 2026-12-07; no schema effect)

**Status: APPROVED by the product owner on 2026-12-07**, with D-7a, D-7b and D-7c (P§0c.1). The CLI-only mechanism is approved; **no public HTTP endpoint is permitted.** Not implemented: it is built in M6 under the implementation plan (C13-12, approved 2026-12-07).

Recorded here because the migration leaves nobody able to administer the platform until this exists (C-3). It uses only objects already in this design: `granted_by` NULL, the `system.bootstrap_super_admin` audit action (already allow-listed in `audit.service.ts` with metadata `username`), and the §9.4 lock.

**Execution mechanism.** A new command on the existing users CLI (`backend/src/cli/users.ts`):

```text
npm run users -- bootstrap-super-admin --username <u> --email <e> --full-name "<n>" [--designation "<d>"] [--service-number <s>]
```

- **No HTTP route.** It isn't registered with any controller, and the route-coverage test (T-AUTHZ-20) fails the build if an undeclared route appears.
- Running it needs shell access to the host and the git-ignored `.env` secrets (the `abhilekh_app` connection and the Keycloak admin client). It connects as `abhilekh_app`, like every Phase 5 CLI command, never as the owner.
- It never asks for, prints or stores a password (the Phase 5 CLI rule).

**Authorization.** Whoever can run commands on the server with its secrets is trusted. The actor is `SYSTEM`; `granted_by` is NULL.

**One-time protection (TX1):**
1. `pg_advisory_xact_lock(SUPER_ADMIN_LOCK_KEY)` (§9.4).
2. Refuse if any user with status `ACTIVE` or `PENDING_PROVISIONING` holds an active `SUPER_ADMIN` grant. The refusal is audited `system.bootstrap_super_admin` DENIED, `SUPER_ADMIN_EXISTS`, with exit code 2.
3. **New user only:** refuse if the username or email already exists. **D-7a (APPROVED)**; it prevents promoting an existing, possibly compromised account.
4. Insert the PENDING user with **no department** (platform-only, D-10), insert the `SUPER_ADMIN` grant (`granted_by` NULL), and write the audit rows: the Phase 5 provisioning rows, `role.assign` SUCCESS, and `system.bootstrap_super_admin` SUCCESS.

**Establishing the first Super Admin:**
- After TX1, the Phase 5 saga creates the Keycloak account (three attempts), then TX2 links the subject and sets the user ACTIVE.
- Credentials follow **Q-16:** in development an administrator sets a temporary password in Keycloak, which must be changed at first sign-in (`UPDATE_PASSWORD`). In production, a password-setup email once SMTP exists (Phase 10).

**Failure handling and retry:**
- **Keycloak failure:** the user stays PENDING with the grant; the existing `user.provision` FAILURE (`IDP_PROVISIONING_FAILED`) is recorded; exit code 1.
- **Re-running bootstrap is refused** while that PENDING SA exists, and the message names the fix: `npm run users -- retry --user-id <id>`. The existing Phase 5 retry finishes the job; D-12b's stricter account matching applies (approved 2026-12-07).
- **Two operators at once:** the advisory lock serializes them, and the second is refused.
- **Database failure in TX1:** nothing is written; exit code 1.

**Sub-decisions (all APPROVED by the product owner, 2026-12-07):**
- **D-7a:** bootstrap may create only a new user; it must refuse an existing username or email.
- **D-7b:** bootstrap must be refused if an ACTIVE or PENDING_PROVISIONING Super Admin already exists.
- **D-7c:** bootstrap may be used for break-glass recovery if no Super Admin exists (normally unreachable because of §9.4), subject to the documented administrative controls, the advisory lock and audit logging.

**Recorded limitation (accepted with D-7):** MFA is deferred under D-9, so the initial Super Admin uses password-only authentication until the separate MFA milestone (SEC-MFA) is implemented.

**Tests (with the M6 role-assignment work):**
- No HTTP route exists.
- Bootstrap on an empty system creates the SA.
- Refused when an ACTIVE or PENDING SA exists.
- Refused for an existing username or email.
- Two concurrent runs → exactly one succeeds.
- Keycloak failure leaves PENDING, and `retry` completes it.
- Audit rows and outcomes as listed above.
- No secret appears in output or logs.
