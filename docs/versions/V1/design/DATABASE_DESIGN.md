# ABHILEKH V1 — Database Design

**Status:** PROPOSED (revised 2026-12-03 after the Q-01…Q-06 decisions) — awaiting approval of the revision, **except §4.2 `users` and §4.3 `auth_sessions`, which are APPROVED** (see below). This document is the design. The Prisma schema and migrations are written only after approval (IMPLEMENTATION_PLAN Phase 2 gate).
**Approved sections:**
- **§4.2 `users` and §4.3 `auth_sessions`: APPROVED by the product owner on 2026-12-05** (Phase 5 review), as implemented by migration `20261205000000_users_and_sessions`. The approval covers:
  - the columns, types and nullability;
  - the CHECK constraints, unique indexes and RESTRICT foreign keys;
  - the `users_subject_immutable` trigger;
  - the SELECT/INSERT/UPDATE-only grants to `abhilekh_app`.
- `users.primary_department_id` and its index are not part of this approval. They arrive with `departments` in Phase 6.
- **§4.4–§4.7, the new §4.5a `department_membership_history` and `users.primary_department_id` (Phase 6): conceptual model APPROVED WITH CONDITIONS on 2026-12-06 (D-13 conditions C13-1…C13-12, D-14), and final column-level design APPROVED on 2026-12-07 as [PHASE_6_M0B_SCHEMA_DESIGN.md](PHASE_6_M0B_SCHEMA_DESIGN.md) revision 2 (M0b), including guards G-1, G-2 and G-3.** Where this document and M0b differ in column detail, **M0b governs**. Recorded here in milestone M0 (2026-12-07). Not yet written to `schema.prisma`; the migration is built in milestone M1 and tested only on the isolated Phase 6 test server; the development database is migrated only with the product owner's separate approval.
- Every other section stays PROPOSED until it is approved.
**Implementation status (2026-12-04, Q-28):**
- Prisma 7.10.1 is configured in `database/`.
- Only the infrastructure baseline migration exists: `audit_events` (§4.17) with its triggers and grants. It is verified by the T-DB suite.
- **Phase 5 (2026-12-05):** migration `20261205000000_users_and_sessions` adds `users` (§4.2, without `primary_department_id`, which needs `departments`) and `auth_sessions` (§4.3), with the CHECKs, the trigger `users_subject_immutable` (I-2) and SELECT/INSERT/UPDATE-only grants. Verified by T-DB-13…17. Applied on the product owner's instruction to start Phase 5. The schema was approved in the Phase 5 review (2026-12-05).
- **Phase 6 (approved, not yet implemented):** migration `…_departments_and_roles` (M0b §10): 4 enums, `departments`, `department_memberships`, `roles` (seeded), `user_role_assignments`, `department_membership_history`, `users.primary_department_id`.
- All other tables wait for their phases.
**DBMS:** PostgreSQL 17 (exact patch pinned in INFRASTRUCTURE_DESIGN §2). Version 15 or later is required for `UNIQUE NULLS NOT DISTINCT`.
**Toolkit:** Prisma ORM and Prisma Migrate (see §6 for what Prisma cannot express).

---

## 1. Conventions

| Topic | Convention | Reason |
|---|---|---|
| Naming | `snake_case` plural table names; Prisma models in PascalCase mapped with `@@map`/`@map` | SQL readability; idiomatic TypeScript |
| Primary keys | `uuid`, default `gen_random_uuid()` (UUID v4). The application pre-generates IDs for `documents` and `document_versions` because they appear in storage keys before insert | Not guessable. Avoids leaking row counts. Safe to expose in URLs |
| Append-only logs | `bigint GENERATED ALWAYS AS IDENTITY` PK (`case_events`, `audit_events`), plus `event_id uuid` for external reference on audit | Strict insertion order for keyset pagination; compact indexes |
| Reference data | `roles` uses a natural key (`code`). Categories use a UUID PK plus a unique `code` | Role codes appear in code and in the permission matrix; categories are configurable |
| Timestamps | `timestamptz(3)`, stored as UTC, serialized as ISO-8601 with `Z`. `created_at`/`updated_at` on mutable tables. `updated_at` is set by Prisma `@updatedAt`; raw SQL updates must set it explicitly | No timezone ambiguity |
| Business timezone | [ASSUMPTION] `Asia/Kolkata`. Used **only** to work out the year in case references (Q-12) | — |
| Optimistic locking | `row_version integer NOT NULL DEFAULT 1` on mutable aggregates (`users`, `departments`, `cases`, `documents`). Every update runs `WHERE id = $1 AND row_version = $2` and increments it | AD-14 |
| Text | `varchar(n)` with explicit limits for bounded fields; `text` only for long descriptions with a `CHECK (char_length(...) <= n)` | Bounded storage and validation in two places |
| Case-insensitive uniqueness | Store normalized lowercase (username, email) with `CHECK (x = lower(x))`, or a functional unique index on `lower(name)` | Avoids the `citext` extension |
| Enums | PostgreSQL enums for small, stable state sets (status, priority, scope). `varchar` codes for open-ended sets (`case_events.event_type`, `audit_events.action`) | Adding an enum value needs a migration, which is acceptable for lifecycle states. Open-ended sets grow often |
| Foreign keys | Always `ON DELETE RESTRICT ON UPDATE RESTRICT` | No cascading deletes of evidence or history (AD-13) |
| Deletes | **The application role has no DELETE privilege on any table** (AD-10) | Everything ends through state changes |
| Extensions | `pgcrypto` is not needed (`gen_random_uuid()` is core since PG13). `pg_trgm` for title search | — |

## 2. Entity overview

| # | Table | Domain | V1 status |
|---|---|---|---|
| 1 | `users` | Identity | Mandatory |
| 2 | `auth_sessions` | Identity / audit | Mandatory if Q-11 accepted |
| 3 | `departments` | Organization | Mandatory |
| 4 | `department_memberships` | Organization | Mandatory |
| 5 | `roles` | Authorization | Mandatory (seeded reference data) |
| 6 | `user_role_assignments` | Authorization | Mandatory |
| 6a | `department_membership_history` | Organization (append-only history) | Mandatory (D-6, approved 2026-12-06; §4.5a) |
| 7 | `case_categories` | Reference data | Mandatory (seed values: Q-13) |
| 8 | `cases` | Case management | Mandatory |
| 9 | `case_reference_sequences` | Case management | Mandatory |
| 10 | `case_members` | Case management (assignments) | Mandatory |
| 11 | `case_events` | Case activity history | Mandatory |
| 12 | `document_categories` | Reference data | Mandatory (seeded) |
| 13 | `documents` | Document vault | Mandatory |
| 14 | `document_versions` | Document vault, storage references, hashes | Mandatory |
| 15 | `document_access_grants` | Document-level court sharing | Mandatory (Q-03 approved) |
| 16 | `audit_events` | Audit | Mandatory |

**How this maps to IMPLEMENTATION_PLAN Phase 2 entity list:**

| Plan entity | Design |
|---|---|
| Users, Departments, Roles | Tables 1, 3, 5 |
| User roles | `user_role_assignments` (scoped to platform or department) |
| Department memberships | `department_memberships` |
| Cases, Case members | `cases`, `case_members` |
| Case assignments | **Merged into `case_members`.** An assignment is a membership row with a `case_role`. Assignment history is kept because rows are closed (`removed_at`), never updated in place or deleted |
| Case events | `case_events` |
| Document categories, Documents, Document versions | Tables 12–14 |
| Document access logs | **Merged into `audit_events`** (actions `document.preview`/`document.download`, with an indexed `document_id`). One source of truth instead of two logs that can disagree. Trade-off: one high-volume table (§7) |
| Audit logs | `audit_events` |
| Permissions | **Not a table in V1.** Permissions live in code (AD-04, AUTHORIZATION_DESIGN §4). [FUTURE V2] `permissions` and `role_permissions` |

## 3. ER diagram

```mermaid
erDiagram
    DEPARTMENTS ||--o{ DEPARTMENT_MEMBERSHIPS : "has members"
    USERS ||--o{ DEPARTMENT_MEMBERSHIPS : "belongs to"
    DEPARTMENTS |o--o{ USERS : "primary department of"
    ROLES ||--o{ USER_ROLE_ASSIGNMENTS : "granted as"
    USERS ||--o{ USER_ROLE_ASSIGNMENTS : holds
    DEPARTMENT_MEMBERSHIPS |o--o{ USER_ROLE_ASSIGNMENTS : "scopes (dept roles)"
    USERS ||--o{ AUTH_SESSIONS : "observed sessions"
    DEPARTMENTS ||--o{ CASES : owns
    CASE_CATEGORIES ||--o{ CASES : classifies
    USERS ||--o{ CASES : "created by"
    DEPARTMENTS ||--o{ CASE_REFERENCE_SEQUENCES : "numbers cases"
    CASES ||--o{ CASE_MEMBERS : "has assignments"
    USERS ||--o{ CASE_MEMBERS : "assigned as"
    DEPARTMENTS ||--o{ CASE_MEMBERS : "eligible via"
    CASES ||--o{ CASE_EVENTS : "activity history"
    CASES ||--o{ DOCUMENTS : contains
    DOCUMENT_CATEGORIES ||--o{ DOCUMENTS : classifies
    DOCUMENTS ||--|{ DOCUMENT_VERSIONS : "version history"
    DOCUMENTS ||--|| DOCUMENT_VERSIONS : "current version"
    USERS ||--o{ DOCUMENT_VERSIONS : uploads
    DOCUMENTS ||--o{ DOCUMENT_ACCESS_GRANTS : "explicitly shared, expiring"
    USERS ||--o{ DOCUMENT_ACCESS_GRANTS : grantee

    USERS {
        uuid id PK
        varchar keycloak_subject UK "nullable until provisioned"
        varchar username UK
        varchar email UK
        varchar full_name
        uuid primary_department_id FK
        user_status status
        int row_version
    }
    DEPARTMENTS {
        uuid id PK
        varchar code UK
        varchar name "unique lower(name)"
        department_status status
    }
    ROLES {
        varchar code PK
        role_scope scope
    }
    USER_ROLE_ASSIGNMENTS {
        uuid id PK
        uuid user_id FK
        varchar role_code FK
        role_scope role_scope FK
        uuid department_id FK "NULL for platform roles"
        timestamptz revoked_at
    }
    DEPARTMENT_MEMBERSHIPS {
        uuid id PK
        uuid user_id FK
        uuid department_id FK
        membership_status status
    }
    CASES {
        uuid id PK
        varchar reference_number UK
        uuid owning_department_id FK
        uuid category_id FK
        case_status status
        case_priority priority
        bool is_archived
        int document_counter
        int row_version
    }
    CASE_MEMBERS {
        uuid id PK
        uuid case_id FK
        uuid user_id FK
        case_role case_role
        uuid via_department_id FK
        timestamptz removed_at
    }
    CASE_EVENTS {
        bigint id PK
        uuid case_id FK
        varchar event_type
        uuid actor_user_id FK
    }
    DOCUMENTS {
        uuid id PK
        uuid case_id FK
        int document_number "unique per case"
        uuid category_id FK
        uuid current_version_id FK "deferred FK"
        document_status status
    }
    DOCUMENT_VERSIONS {
        uuid id PK
        uuid document_id FK
        int version_number "unique per document"
        varchar storage_bucket
        varchar storage_key UK
        char sha256
        bigint size_bytes
    }
    AUDIT_EVENTS {
        bigint id PK
        uuid event_id UK
        timestamptz occurred_at
        varchar action
        audit_outcome outcome
        uuid actor_user_id "no FK"
        uuid case_id "no FK"
        uuid document_id "no FK"
    }
```

`AUDIT_EVENTS` deliberately has **no foreign keys** (§4.17).

**Phase 6 additions not drawn above (M0b §2):** `DEPARTMENT_MEMBERSHIP_HISTORY` (§4.5a) references `DEPARTMENT_MEMBERSHIPS` (`membership_id`), `USER_ROLE_ASSIGNMENTS` (`role_assignment_id`, role events) and `USERS` (`actor_user_id`). `USERS.primary_department_id` references the user's **own** membership through the composite FK `(id, primary_department_id)` → `department_memberships(user_id, department_id)` (D-14), not `departments` directly.

## 4. Entity specifications

Notation: **PK** primary key, **FK** foreign key (always `ON DELETE RESTRICT`), **UQ** unique, **NN** NOT NULL, **CK** check constraint, **IX** index. A partial index is written `WHERE ...`.

### 4.1 Enumerated types

| Type | Values |
|---|---|
| `user_status` | `PENDING_PROVISIONING`, `ACTIVE`, `DEACTIVATED` |
| `department_status` | `ACTIVE`, `INACTIVE` |
| `membership_status` | `ACTIVE`, `ENDED` |
| `role_scope` | `PLATFORM`, `DEPARTMENT` |
| `membership_event_type` | `MEMBERSHIP_CREATED`, `MEMBERSHIP_REINSTATED`, `MEMBERSHIP_ENDED`, `ROLE_GRANTED`, `ROLE_REVOKED` (Phase 6, D-6; M0b) |
| `case_status` | `NEW`, `UNDER_INVESTIGATION`, `UNDER_REVIEW`, `PENDING`, `CLOSED` (PRD Module 1) |
| `case_priority` | `LOW`, `MEDIUM`, `HIGH`, `CRITICAL` — **[ASSUMPTION] Q-13**. Declaration order is the sort order |
| `case_role` | `LEAD_INVESTIGATOR`, `INVESTIGATOR`, `CONTRIBUTOR`, `REVIEWER`, `RESTRICTED_VIEWER` (court users; Q-03 approved) |
| `document_status` | `ACTIVE`, `ARCHIVED` |
| `scan_status` | `NOT_SCANNED`, `CLEAN` (synchronous scanning: infected files are never stored. [FUTURE] `PENDING` and `INFECTED` for asynchronous scanning) |
| `actor_type` | `USER`, `SYSTEM`, `ANONYMOUS` |
| `audit_outcome` | `SUCCESS`, `FAILURE`, `DENIED` |

### 4.2 `users` — APPROVED 2026-12-05; `primary_department_id` APPROVED 2026-12-06/07 (D-14, M0b)

**Purpose:** the application profile of a person, linked one-to-one to a Keycloak identity. It is authoritative for application status, which AUTH-007 depends on.

| Column | Type | Null | Default | Constraints / notes |
|---|---|---|---|---|
| id | uuid | NN | gen_random_uuid() | PK |
| keycloak_subject | varchar(255) | NULL | — | UQ. The Keycloak `sub`. NULL only while `PENDING_PROVISIONING`. **Immutable once set** (trigger `users_subject_immutable`) |
| username | varchar(64) | NN | — | UQ. CK `username ~ '^[a-z0-9][a-z0-9._-]{2,63}$'`. Mirrors the Keycloak username, which cannot be edited (INFRASTRUCTURE_DESIGN §4) |
| email | varchar(320) | NN | — | UQ. CK `email = lower(email)` |
| full_name | varchar(200) | NN | — | CK `length(btrim(full_name)) > 0` |
| designation | varchar(120) | NULL | — | Rank or post (AUTH-008) |
| service_number | varchar(64) | NULL | — | UQ. Employee or badge number [ASSUMPTION, optional] |
| primary_department_id | uuid | NULL | — | **Optional default or display preference only (D-14). Never used for authorization and never restricts memberships.** Composite FK `(id, primary_department_id)` → `department_memberships(user_id, department_id)`, so it can only name one of the user's **own** memberships; guard **G-1** (deferred constraint trigger) requires that membership to be **ACTIVE** at commit. Cleared when that membership ends and on account deactivation (D-15). Changeable to another ACTIVE membership after validation: by the user through `PATCH /me`, by a Super Admin through `PATCH /users/{id}`; never by a Department Admin for another user (D-20) |
| status | user_status | NN | 'PENDING_PROVISIONING' | CK `status <> 'ACTIVE' OR keycloak_subject IS NOT NULL` |
| status_reason | varchar(500) | NULL | — | Required by the API for deactivation |
| status_changed_at | timestamptz(3) | NULL | — | |
| status_changed_by | uuid | NULL | — | FK → users |
| last_seen_at | timestamptz(3) | NULL | — | Updated at most every 5 minutes per user |
| created_by | uuid | NULL | — | FK → users. NULL only for the bootstrap Super Admin |
| created_at / updated_at | timestamptz(3) | NN | now() | |
| row_version | integer | NN | 1 | |

IX: `(primary_department_id)`, `(status)`.
**Deletion:** never deleted. Deactivation sets status. History, authorship and audit references stay valid.

### 4.3 `auth_sessions` (Q-11) — APPROVED 2026-12-05

**Purpose:** records Keycloak sessions the backend has observed, so login (first sight of a session) and logout can be audited without parsing Keycloak's internal events. See AUDIT_AND_SECURITY_DESIGN §2.3.

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| session_id | varchar(255) | NN | — | PK. The token's `sid` claim |
| user_id | uuid | NN | — | FK → users |
| first_seen_at | timestamptz(3) | NN | now() | |
| last_seen_at | timestamptz(3) | NN | now() | Throttled updates |
| first_ip | inet | NULL | — | |
| first_user_agent | varchar(512) | NULL | — | |
| ended_at | timestamptz(3) | NULL | — | |
| end_reason | varchar(32) | NULL | — | CK in (`LOGOUT`, `USER_DEACTIVATED`, `ADMIN_TERMINATED`). CK `(ended_at IS NULL) = (end_reason IS NULL)` |

IX: `(user_id, first_seen_at DESC)`.
**Deletion:** none by the application. [FUTURE] retention purge by an operator job.

### 4.4 `departments`

**Purpose:** organizational units (police station, forensic lab, prosecution office and so on). They are the boundary for administration, case ownership and the numbering of case references.

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| id | uuid | NN | gen_random_uuid() | PK |
| code | varchar(16) | NN | — | UQ. CK `code ~ '^[A-Z][A-Z0-9]{1,15}$'`. **Immutable** (trigger), because it is embedded in case references |
| name | varchar(200) | NN | — | UQ index on `lower(name)` |
| description | varchar(2000) | NULL | — | |
| status | department_status | NN | 'ACTIVE' | |
| status_reason | varchar(500) | NULL | — | The deactivate and reactivate APIs take a reason (Phase 6, M0b). CK `status = 'ACTIVE' OR status_reason IS NOT NULL` |
| status_changed_at | timestamptz(3) | NULL | — | |
| status_changed_by | uuid | NULL | — | FK → users |
| created_by | uuid | NULL | — | FK → users |
| created_at / updated_at | timestamptz(3) | NN | now() | |
| row_version | integer | NN | 1 | CK `row_version >= 1` |

Also (M0b §5.1, §6): CK `name` not blank; UQ index on `lower(name)`; IX `(status)`; trigger `departments_code_immutable`; column-level UPDATE grant to `abhilekh_app` (not `code`, `id`, `created_*`).

**Deletion / DEPT-006:** never deleted. Rules when `INACTIVE` (D-17, D-3, approved; R-5, approved 2026-12-07):

- No new cases can be created in it (Phase 7).
- No new memberships or role assignments can be added to it: **409 `DEPARTMENT_INACTIVE`** (D-17), backed by guard **G-3**.
- Existing memberships and role-assignment rows are kept unchanged (not ended, not revoked), so reactivation restores the department as it was.
- Its department-scoped roles stop granting **administrative** capabilities immediately, and grant no Phase 6 permission.
- Existing individually authorized case members keep **read-only** access to their existing cases; nothing new happens through the inactive department; no department-wide case access (D-3, from Phase 7).

Organizational hierarchy (`parent_id`) is **not** in V1 ([FUTURE V2 ABAC]). It can be added later as a nullable column.

### 4.5 `department_memberships`

**Purpose:** which users belong to which departments (DEPT-003). Department-scoped role assignments depend on membership.

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| id | uuid | NN | gen_random_uuid() | PK |
| user_id | uuid | NN | — | FK → users |
| department_id | uuid | NN | — | FK → departments |
| status | membership_status | NN | 'ACTIVE' | |
| started_at | timestamptz(3) | NN | now() | Reset when reinstated (D-5a) |
| added_by | uuid | NULL | — | FK → users |
| ended_at | timestamptz(3) | NULL | — | CK `(status = 'ENDED') = (ended_at IS NOT NULL)` |
| ended_by | uuid | NULL | — | FK → users |
| end_reason | varchar(500) | NULL | — | **Mandatory** when ended (D-8): CK `(ended_at IS NULL) = (end_reason IS NULL)`, not blank |
| end_cause | varchar(32) | NULL | — | `MANUAL` or `USER_DEACTIVATED` (D-15); present exactly when ended (CK) |
| created_at | timestamptz(3) | NN | now() | The first-ever join, which `started_at` loses on reinstatement |
| updated_at | timestamptz(3) | NN | now() | |

UQ `(user_id, department_id)`. This is also the target of the composite FKs from `user_role_assignments` and `users`. IX `(department_id, status)` (the unique index already leads with `user_id`, M0b §6). Trigger `department_memberships_identity_immutable`: `user_id`, `department_id` and `created_at` never change. Column-level UPDATE grant only on the status and end columns. No DELETE grant.
**Decision:** one row per user–department pair (current state only). Reinstating an ENDED membership reuses the row (Super Admin only, D-5a). **History is kept in the separate append-only table `department_membership_history` (§4.5a; D-6, approved 2026-12-06)**, plus `audit_events`. **A user may hold several ACTIVE memberships at once (Q-17 / D-4, approved 2026-12-06).**
**Who creates memberships (D-5, D-5a, R-11a):** provisioning TX1 (a Super Admin, or a Department Admin provisioning a new user into their own department); a Super Admin adding an existing user or reinstating. **No administrative addition for a `PENDING_PROVISIONING` user** (409 `NOT_ACTIVE`, R-11a; application rule); none for a DEACTIVATED user (409 `USER_NOT_ACTIVE`, backed by guard G-2) or in an INACTIVE department (409 `DEPARTMENT_INACTIVE`, backed by G-3).
**Integrity rule (application, same transaction):** ending a membership (Super Admin or a Department Admin of that department, mandatory reason) revokes every active department-scoped role assignment of that user in that department (cause `MEMBERSHIP_ENDED`), clears `users.primary_department_id` if it pointed there, and writes history and audit rows. It never changes the account status or other memberships (D-8). Account deactivation ends **all** ACTIVE memberships (cause `USER_DEACTIVATED`, D-15). Active `case_members` rows are **not** removed automatically. Instead, the user loses case access at evaluation time (AUTHORIZATION_DESIGN §6.3), and Department Admins get a list of affected cases.

### 4.5a `department_membership_history` (D-6, APPROVED; final design M0b §8)

**Purpose:** the append-only history of every membership lifecycle event and every department-role grant and revocation, written in the same transaction as the change and its audit row. It complements `audit_events`; it doesn't replace it.

| Column | Type | Null | Notes |
|---|---|---|---|
| id | bigint | NN | `GENERATED ALWAYS AS IDENTITY`, PK |
| membership_id | uuid | NN | FK → `department_memberships(id)` |
| event_type | membership_event_type | NN | `MEMBERSHIP_CREATED`, `MEMBERSHIP_REINSTATED`, `MEMBERSHIP_ENDED`, `ROLE_GRANTED`, `ROLE_REVOKED` |
| role_assignment_id | uuid | NULL | FK → `user_role_assignments(id)`; required for role events, NULL otherwise (CK) |
| role_code | varchar(40) | NULL | Copy for readability; must equal the grant's role (trigger) |
| cause | varchar(32) | NN | `PROVISIONING`, `MANUAL`, `MEMBERSHIP_ENDED`, `USER_DEACTIVATED` (CK) |
| reason | varchar(500) | NULL | Required for a manual end or revoke (CK) |
| actor_type | actor_type | NN | `USER` or `SYSTEM` only (CK) |
| actor_user_id | uuid | NULL | FK → users; NULL exactly when SYSTEM (CK) |
| request_id | varchar(64) | NULL | Correlates with the audit row |
| occurred_at | timestamptz(3) | NN | Set by a BEFORE INSERT trigger (database time) |

IX `(membership_id, id)`, `(role_assignment_id)`. A consistency trigger requires a role event's grant to be a department grant of the same user and department as the membership. **Protection:** `abhilekh_app` has SELECT and column-level INSERT only; triggers reject UPDATE, DELETE and TRUNCATE for every role, owner included. **Append-only by grants and triggers, not cryptographically immutable** (AD-09). Platform-role grants and primary-department changes have no history row (audit only). Which operation writes which rows: M0b §8.3.

### 4.6 `roles`

**Purpose:** the eight initial application roles (RBAC-001). Seeded, not editable through the API in V1.

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| code | varchar(40) | NN | — | PK. CK `code ~ '^[A-Z][A-Z_]+$'` |
| name | varchar(100) | NN | — | |
| description | varchar(500) | NULL | — | |
| scope | role_scope | NN | — | |
| is_system | boolean | NN | true | |
| created_at | timestamptz(3) | NN | now() | |

UQ `(code, scope)`, the target of the composite FK.
Seed values: `SUPER_ADMIN` (PLATFORM), `AUDITOR` (PLATFORM; **Q-15, approved 2026-12-06:** the only role that reads audit records, through `audit:read`; the audit API is Phase 9), `DEPARTMENT_ADMIN`, `INVESTIGATING_OFFICER`, `POLICE_OFFICER`, `FORENSIC_EXPERT`, `PROSECUTOR`, `COURT_AUTHORITY` (all DEPARTMENT).
**The 8 rows are seeded by the Phase 6 migration itself** (M0b), and `abhilekh_app` has **SELECT only** on `roles`.
At startup the backend checks that the DB role set equals the code's `Role` enum, and refuses to start if they differ.

### 4.7 `user_role_assignments`

**Purpose:** grants an application role to a user, either platform-wide or within one department (RBAC-002). Rows are closed on revocation, never deleted, so the grant history is preserved (RBAC-008).

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| id | uuid | NN | gen_random_uuid() | PK |
| user_id | uuid | NN | — | FK → users |
| role_code | varchar(40) | NN | — | Part of the composite FK |
| role_scope | role_scope | NN | — | Composite FK `(role_code, role_scope)` → `roles(code, scope)`. Guarantees the stored scope matches the role |
| department_id | uuid | NULL | — | FK → departments |
| granted_by | uuid | NULL | — | FK → users (NULL only for bootstrap) |
| granted_at | timestamptz(3) | NN | now() | |
| revoked_at | timestamptz(3) | NULL | — | |
| revoked_by | uuid | NULL | — | FK → users |
| revoke_reason | varchar(500) | NULL | — | Required, not blank, for a `MANUAL` revocation (CK) |
| revoke_cause | varchar(32) | NULL | — | `MANUAL`, `MEMBERSHIP_ENDED` or `USER_DEACTIVATED` (CK; D-15) |

Constraints (final form: M0b §5.4):

- CK `(role_scope = 'PLATFORM' AND department_id IS NULL) OR (role_scope = 'DEPARTMENT' AND department_id IS NOT NULL)`
- CK `(revoked_at IS NULL) = (revoke_cause IS NULL)`. **This replaces the earlier `(revoked_at IS NULL) = (revoked_by IS NULL)`**, which made SYSTEM revocations (the D-15 and membership-end cascades) impossible. `revoked_by` may be NULL for a SYSTEM revocation and must be NULL on an active row; `revoked_at >= granted_at`.
- Composite FK `(user_id, department_id)` → `department_memberships(user_id, department_id)` (MATCH SIMPLE, so platform rows with NULL department are not checked). A department role cannot exist without a membership row. Guard **G-3** additionally requires that membership to be ACTIVE and its department ACTIVE at grant time; guard **G-2** rejects any active grant for a DEACTIVATED user.
- Partial UQ `(user_id, role_code, department_id) NULLS NOT DISTINCT WHERE revoked_at IS NULL`: one active grant of a given role per scope. The same role in two departments is allowed (C13-4).
- Trigger `user_role_assignments_revoke_once`: the only permitted change is revoking an active grant. A revoked row can't be changed or revived, for any role; a new grant is always a new row (C13-6, D-15).
- Column-level UPDATE grant only on `revoked_at`, `revoked_by`, `revoke_reason`, `revoke_cause`. No DELETE grant.

IX `(user_id) WHERE revoked_at IS NULL` (actor resolution on every request), `(department_id, role_code) WHERE revoked_at IS NULL`, `(role_code) WHERE revoked_at IS NULL AND role_scope = 'PLATFORM'` (last-Super-Admin count).

**Application rules (approved 2026-12-07):** no administrative grant to a `PENDING_PROVISIONING` user (409 `NOT_ACTIVE`, R-11a); only provisioning TX1 and Super Admin bootstrap write grants for a PENDING user. Every operation that can reduce the number of active Super Admins (revoking `SUPER_ADMIN`, deactivating a Super Admin) and bootstrap take one transaction-level advisory lock and count active Super Admins under it (409 `LAST_SUPER_ADMIN`; M0b §9.4). Phase 6 write transactions run at READ COMMITTED (M0b §9.5).

### 4.8 `case_categories` and 4.13 `document_categories`

**Purpose:** configurable classification lists. Adding a category needs no schema change (SCOPE Module 5).

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| id | uuid | NN | gen_random_uuid() | PK |
| code | varchar(40) | NN | — | UQ. CK `code ~ '^[A-Z][A-Z0-9_]*$'`. Immutable |
| name | varchar(100) | NN | — | UQ index on `lower(name)` |
| description | varchar(500) | NULL | — | |
| is_active | boolean | NN | true | Inactive categories cannot be newly assigned but stay valid on existing rows |
| sort_order | integer | NN | 0 | |
| is_system | boolean | NN | false | Seeded categories. Cannot be deactivated if `code = 'OTHER'` |
| created_at / updated_at | timestamptz(3) | NN | now() | |

Document category seed (SCOPE Module 5): `FIR`, `INVESTIGATION_REPORT`, `WITNESS_STATEMENT`, `FORENSIC_REPORT`, `CHARGE_SHEET`, `COURT_ORDER`, `LEGAL_NOTICE`, `EVIDENCE_RECORD`, `OTHER`.
Case category seed: **not defined by the source documents (Q-13).** Only `OTHER` is seeded until approved values exist. The development seed uses clearly synthetic values.
**Deletion:** none. Deactivate instead.

### 4.9 `cases`

**Purpose:** an investigation case (CASE-001…CASE-017).

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| id | uuid | NN | gen_random_uuid() | PK. Used in URLs |
| reference_number | varchar(40) | NN | — | UQ. Human-readable, e.g. `CYB-2026-000042` (Q-12). Immutable |
| title | varchar(300) | NN | — | CK non-blank |
| description | text | NULL | — | CK `char_length(description) <= 10000` |
| category_id | uuid | NN | — | FK → case_categories |
| owning_department_id | uuid | NN | — | FK → departments. **Immutable in V1** (transferring ownership is not in scope) |
| priority | case_priority | NN | 'MEDIUM' | |
| status | case_status | NN | 'NEW' | Transitions: AUTHORIZATION_DESIGN §8 (Q-04) |
| status_changed_at | timestamptz(3) | NN | now() | |
| closed_at | timestamptz(3) | NULL | — | CK `(status = 'CLOSED') = (closed_at IS NOT NULL)` |
| is_archived | boolean | NN | false | CK `is_archived = (archived_at IS NOT NULL)`; CK `NOT is_archived OR status = 'CLOSED'` |
| archived_at | timestamptz(3) | NULL | — | |
| archived_by | uuid | NULL | — | FK → users |
| archive_reason | varchar(1000) | NULL | — | |
| document_counter | integer | NN | 0 | CK `>= 0`. Source of `documents.document_number` |
| created_by | uuid | NN | — | FK → users (CASE-005) |
| created_at / updated_at | timestamptz(3) | NN | now() | |
| row_version | integer | NN | 1 | |

IX:
- `(owning_department_id, is_archived, status)`
- `(status, priority)`
- `(created_at DESC)`, `(updated_at DESC)`
- `(category_id)`, `(created_by)`
- `(reference_number varchar_pattern_ops)` for prefix search
- GIN `(title gin_trgm_ops)` for substring search (CASE-013)

**Lead investigator** is **not** a column here. It is the single active `LEAD_INVESTIGATOR` row in `case_members` (§4.11). This avoids two sources of truth.
**Deletion:** never. Archiving only hides the case from default lists and makes it read-only (CASE-016: documents untouched).

### 4.10 `case_reference_sequences`

**Purpose:** gap-free reference numbering, one counter per department per year.

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| department_id | uuid | NN | — | PK part. FK → departments |
| year | smallint | NN | — | PK part. CK `year BETWEEN 2000 AND 2999` |
| last_value | integer | NN | 0 | CK `last_value >= 0` |

Generation, inside the case-creation transaction:
`INSERT ... VALUES ($dept, $year, 1) ON CONFLICT (department_id, year) DO UPDATE SET last_value = case_reference_sequences.last_value + 1 RETURNING last_value`.
The row lock serializes concurrent creations in the same department and year. A rollback undoes the increment, so no gaps appear.
**Trade-off vs. a PostgreSQL SEQUENCE:** sequences are not transactional (rollbacks leave gaps) and are not per-department. Lock contention is negligible at V1 volumes.

### 4.11 `case_members`

**Purpose:** case assignments and membership (CASE-009, CASE-010, CASE-011). This is the basis of case-level authorization.

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| id | uuid | NN | gen_random_uuid() | PK |
| case_id | uuid | NN | — | FK → cases |
| user_id | uuid | NN | — | FK → users |
| case_role | case_role | NN | — | |
| via_department_id | uuid | NN | — | FK → departments. The department whose role assignment made the user eligible (AUTHORIZATION_DESIGN §6.2). Re-checked on every request |
| responsibility | varchar(500) | NULL | — | Free-text responsibility note (Workflow C step 3) |
| assigned_by | uuid | NN | — | FK → users |
| assigned_at | timestamptz(3) | NN | now() | |
| removed_at | timestamptz(3) | NULL | — | |
| removed_by | uuid | NULL | — | FK → users. CK `(removed_at IS NULL) = (removed_by IS NULL)` |
| removal_reason | varchar(500) | NULL | — | |

Constraints and indexes:

- Partial UQ `(case_id, user_id) WHERE removed_at IS NULL`: one active assignment per user per case.
- Partial UQ `(case_id) WHERE case_role = 'LEAD_INVESTIGATOR' AND removed_at IS NULL`: at most one lead.
- IX `(user_id, case_id) WHERE removed_at IS NULL`: "my cases" queries and authorization lookups.
- IX `(case_id, assigned_at)`.

**Rows are immutable apart from closing them.** A role change closes the old row and inserts a new one in the same transaction, so the full history is preserved.
"Exactly one active lead per non-archived case" is enforced by the application: the lead cannot be removed except through `POST /cases/{id}/lead`, which swaps leads atomically. The database guarantees "at most one".

### 4.12 `case_events`

**Purpose:** the user-visible case activity history (CASE-014). It is separate from `audit_events` because the audiences differ: case members see `case_events`; only auditors see `audit_events`, which also contains denials, IP addresses and the like (AUD-008).

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| id | bigint identity | NN | — | PK |
| case_id | uuid | NN | — | FK → cases |
| event_type | varchar(64) | NN | — | e.g. `CASE_CREATED`, `CASE_UPDATED`, `STATUS_CHANGED`, `MEMBER_ADDED`, `MEMBER_REMOVED`, `MEMBER_ROLE_CHANGED`, `LEAD_CHANGED`, `CASE_ARCHIVED`, `CASE_REOPENED`, `DOCUMENT_ADDED`, `DOCUMENT_VERSION_ADDED`, `DOCUMENT_UPDATED`, `DOCUMENT_ARCHIVED`, `DOCUMENT_RESTORED` |
| actor_user_id | uuid | NULL | — | FK → users. NULL for SYSTEM |
| occurred_at | timestamptz(3) | NN | now() | |
| summary | varchar(500) | NN | — | Human-readable, generated by the server |
| details | jsonb | NULL | — | Field-level before/after values for metadata changes. **Never document contents.** CK `pg_column_size(details) <= 16384` |
| related_document_id | uuid | NULL | — | FK → documents |
| related_user_id | uuid | NULL | — | FK → users |
| request_id | varchar(64) | NULL | — | Correlates with audit |

IX `(case_id, id DESC)`.
**Append-only:** the app role has INSERT and SELECT only, and a trigger rejects UPDATE and DELETE.

> **Phase 8 M1 (implemented 2026-12-10, migration `20261210000000_documents`):** §4.12–§4.16 are implemented as designed, with the approved changes in [PHASE_8_M1_SCHEMA_DESIGN.md](PHASE_8_M1_SCHEMA_DESIGN.md) rev. 2 and its §12: `document_versions.macro_present` (M1-D1); `storage_object_version_id` NOT NULL (M1-D2); the format allow-list CHECK on extension and detected MIME (M1-D4, metadata only); `case_events.related_document_id` with a composite FK to `documents (id, case_id)`; the database-assigned gap-free `document_number`; guards GD-1…GD-9 and the column grants. Where this section and that design differ, that design is the implemented one.

### 4.13 `document_categories`

See §4.8.

### 4.14 `documents`

**Purpose:** a logical document within a case. Its bytes live in its versions (DOC-002, DOC-003, DOC-009).

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| id | uuid | NN | — (app-generated) | PK. The Document ID (DOC-002) |
| case_id | uuid | NN | — | FK → cases. **Immutable** (moving a document between cases is not in V1 scope) |
| document_number | integer | NN | — | UQ `(case_id, document_number)`. CK `>= 1`. Human-friendly per-case number (Q-19) |
| title | varchar(300) | NN | — | Defaults to the original filename without its extension |
| description | varchar(4000) | NULL | — | |
| category_id | uuid | NN | — | FK → document_categories |
| status | document_status | NN | 'ACTIVE' | CK `(status = 'ARCHIVED') = (archived_at IS NOT NULL)` |
| current_version_id | uuid | NN | — | UQ. **Deferred** composite FK `(current_version_id, id)` → `document_versions(id, document_id)` `DEFERRABLE INITIALLY DEFERRED`. This guarantees the current version exists **and belongs to this document** (DOC-017) |
| latest_version_number | integer | NN | 1 | CK `>= 1`. Used to allocate the next version number under a row lock |
| created_by | uuid | NN | — | FK → users. Original uploader (DOC-008) |
| created_at / updated_at | timestamptz(3) | NN | now() | |
| archived_at | timestamptz(3) | NULL | — | |
| archived_by | uuid | NULL | — | FK → users |
| archive_reason | varchar(1000) | NULL | — | |
| row_version | integer | NN | 1 | |

IX:
- `(case_id, status, created_at DESC)`
- `(category_id)`
- `(created_by, created_at DESC)`
- GIN `(title gin_trgm_ops)`

**Why `current_version_id` is NOT NULL with a deferred FK:** the document and its first version are inserted in one transaction, with the version ID generated beforehand. The FK is checked at commit, so the database itself guarantees that **every committed document has a valid current version**. A document without bytes cannot exist.
**Trade-off:** Prisma cannot declare `DEFERRABLE`, so it is added in migration SQL (§6).
**Deletion:** none (Q-21). Archive and restore only. `DELETE /documents/{id}` exists only to reject and audit deletion attempts (API_DESIGN).

### 4.15 `document_versions`

**Purpose:** one immutable record per stored file. It holds the object-store reference (S3-compatible store, provider per Q-06) and the integrity hash (DOC-015, DOC-016, DOC-019). **Version 1 is the original upload and is preserved forever.**

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| id | uuid | NN | — (app-generated) | PK. Part of the storage key |
| document_id | uuid | NN | — | FK → documents |
| version_number | integer | NN | — | CK `>= 1`. UQ `(document_id, version_number)` |
| storage_bucket | varchar(63) | NN | — | The evidence bucket name |
| storage_key | varchar(512) | NN | — | UQ `(storage_bucket, storage_key)`. Format in DOCUMENT_STORAGE_DESIGN §5. Contains only UUIDs |
| storage_object_version_id | varchar(255) | NULL | — | The object store's version ID returned by the copy (bucket versioning). NULL is permitted only if the chosen provider does not return one; the provider evaluation requires it (DOCUMENT_STORAGE_DESIGN §13) |
| original_filename | varchar(255) | NN | — | Sanitized for display (NFC, control characters stripped). **Never used as a path** |
| file_extension | varchar(10) | NN | — | Lowercase, from the allow-list. CK `file_extension ~ '^[a-z0-9]{1,10}$'` |
| declared_mime_type | varchar(127) | NULL | — | What the client sent (informational only) |
| detected_mime_type | varchar(127) | NN | — | What the signature check established. Used for `Content-Type` |
| size_bytes | bigint | NN | — | CK `size_bytes > 0` |
| sha256 | char(64) | NN | — | Lowercase hex. CK `sha256 ~ '^[0-9a-f]{64}$'`. Computed by the server over the exact stored bytes |
| scan_status | scan_status | NN | — | `CLEAN` if scanning is enabled, otherwise `NOT_SCANNED` (Q-08) |
| scan_engine | varchar(100) | NULL | — | e.g. ClamAV version |
| scan_signature_version | varchar(100) | NULL | — | |
| scanned_at | timestamptz(3) | NULL | — | CK `(scan_status = 'CLEAN') = (scanned_at IS NOT NULL)` |
| change_note | varchar(1000) | NULL | — | Required by the API for versions ≥ 2 |
| uploaded_by | uuid | NN | — | FK → users (DOC-008) |
| uploaded_at | timestamptz(3) | NN | now() | (DOC-008) |

Also UQ `(id, document_id)`, the target of the composite FK from `documents`.
IX `(sha256)` (duplicate detection, DOC-019), `(uploaded_by, uploaded_at DESC)`.
**Immutability:** the app role has INSERT and SELECT only, and the trigger `document_versions_immutable` rejects every UPDATE and DELETE. A new version is always a new row with a new storage key (DOC-016). The current version changes only through `documents.current_version_id`.
**V2 extension:** integrity anchoring adds a separate table referencing `document_versions(id)` and copying `sha256`. No change to this table is needed.

### 4.16 `document_access_grants` (Q-03 — APPROVED)

**Purpose:** explicit, individual, time-limited sharing of **one specific document** with **one individual** `RESTRICTED_VIEWER` case member (Court Authority: "access to explicitly shared records", SCOPE §3). Rules: AUTHORIZATION_DESIGN §7.1.

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| id | uuid | NN | gen_random_uuid() | PK |
| document_id | uuid | NN | — | FK → documents |
| grantee_user_id | uuid | NN | — | FK → users |
| granted_by | uuid | NN | — | FK → users |
| granted_at | timestamptz(3) | NN | now() | |
| expires_at | timestamptz(3) | **NN** | — | **Mandatory (approved Q-03).** CK `expires_at > granted_at`. The maximum duration (Q-31) is enforced by the application from configuration (`GRANT_MAX_DAYS`), not by a CHECK, so it can change without a migration |
| reason | varchar(500) | NN | — | Why the document is shared (e.g. court order reference) |
| revoked_at | timestamptz(3) | NULL | — | |
| revoked_by | uuid | NULL | — | FK → users. CK `(revoked_at IS NULL) = (revoked_by IS NULL)` |
| revoke_reason | varchar(500) | NULL | — | `MEMBER_REMOVED` when the system revokes it as part of removing the member |
| expiry_recorded_at | timestamptz(3) | NULL | — | Set by the expiry sweep (or by a new grant on the same pair) when `document.grant_expired` has been audited. CK `expiry_recorded_at IS NULL OR expiry_recorded_at >= expires_at`. CK `revoked_at IS NULL OR expiry_recorded_at IS NULL` (a grant ends exactly once) |

Indexes and uniqueness:

- Partial UQ `(document_id, grantee_user_id) WHERE revoked_at IS NULL AND expiry_recorded_at IS NULL`: at most one open grant per document and user. An expired grant whose expiry has not yet been recorded still blocks a new grant. The create-grant transaction therefore first records the old grant's expiry, with its audit event, before inserting the new one.
- IX `(grantee_user_id) WHERE revoked_at IS NULL AND expiry_recorded_at IS NULL` (access checks).
- IX `(expires_at) WHERE revoked_at IS NULL AND expiry_recorded_at IS NULL` (the sweep).

**Grants to the app role:** `SELECT`, `INSERT`, and `UPDATE` only on the columns `revoked_at`, `revoked_by`, `revoke_reason` and `expiry_recorded_at` (column-level grant). The grantee, document, period and reason can never change.
**Deletion:** never. A grant ends by revocation or recorded expiry. **Enforcement does not depend on the sweep:** every access checks `expires_at > now()` directly.

### 4.17 `audit_events`

**Purpose:** the security audit trail (AUD-001…AUD-009). Full semantics: AUDIT_AND_SECURITY_DESIGN §2.

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| id | bigint identity | NN | — | PK. Monotonic order |
| event_id | uuid | NN | gen_random_uuid() | UQ. External identifier |
| occurred_at | timestamptz(3) | NN | now() | **Set by the database only.** The trigger `audit_events_set_occurred_at` overwrites any client value with `now()`. *Revised 2026-12-04 (Q-28 spike):* originally a column-level grant withheld this column, but Prisma 7 fills `@default(now())` on the client, so every Prisma insert would fail. A DB-generated default instead causes permanent migration drift. The trigger gives the same guarantee (T-DB-07b) |
| actor_type | actor_type | NN | — | CK `actor_type <> 'SYSTEM' OR actor_user_id IS NULL` |
| actor_user_id | uuid | NULL | — | **No FK** (see below) |
| actor_subject | varchar(255) | NULL | — | Keycloak `sub`. Present even for unprovisioned identities |
| actor_username | varchar(64) | NULL | — | Snapshot for readability |
| session_id | varchar(255) | NULL | — | Token `sid` |
| action | varchar(64) | NN | — | CK `action ~ '^[a-z][a-z_]*(\.[a-z][a-z_]*)+$'`. Catalogue: AUDIT_AND_SECURITY_DESIGN §2.2 |
| outcome | audit_outcome | NN | — | |
| reason_code | varchar(64) | NULL | — | e.g. `CASE_NOT_MEMBER`, `FILE_SIGNATURE_MISMATCH` |
| resource_type | varchar(40) | NULL | — | `USER`, `DEPARTMENT`, `CASE`, `DOCUMENT`, `DOCUMENT_VERSION`, `ROLE_ASSIGNMENT`, … |
| resource_id | varchar(64) | NULL | — | Text, so unparseable IDs from denied requests can be logged after sanitizing |
| department_id | uuid | NULL | — | Department context (for future scoped auditors) |
| case_id | uuid | NULL | — | |
| document_id | uuid | NULL | — | |
| document_version_id | uuid | NULL | — | |
| request_id | varchar(64) | NULL | — | |
| ip_address | inet | NULL | — | |
| user_agent | varchar(512) | NULL | — | Truncated |
| http_method | varchar(10) | NULL | — | |
| route | varchar(255) | NULL | — | Route **template** (e.g. `/api/v1/documents/:documentId/content`), never the raw query string |
| metadata | jsonb | NULL | — | Allow-listed keys only. CK `pg_column_size(metadata) <= 32768` (8192 until migration `20261208000000_audit_metadata_size_limit`, approved 2026-12-08: complete department description values in `department.update`) |

IX:
- BRIN `(occurred_at)`
- `(actor_user_id, id DESC)`, `(case_id, id DESC)`, `(document_id, id DESC)`
- `(resource_type, resource_id, id DESC)`, `(action, id DESC)`, `(department_id, id DESC)`
- `(outcome, id DESC) WHERE outcome <> 'SUCCESS'`

**Why there are no FKs:** denied attempts often reference IDs that do not exist (IDOR probing). An FK would make the insert fail, and the attempt would go unrecorded. The audit trail must also outlive any future disposal of the rows it mentions ([FUTURE V6]).
**Protection:** the app role has SELECT and INSERT only (no UPDATE, DELETE or TRUNCATE), and the trigger `audit_events_append_only` rejects UPDATE and DELETE even for the owner unless it is explicitly disabled. **This is tamper-resistant against the application, not immutable** (AD-09).
**Partitioning:** not in V1 (no volume target is defined). The BRIN index plus a future monthly range partition is the migration path.

## 5. Important integrity rules (summary)

| # | Rule | Enforced by |
|---|---|---|
| I-1 | ACTIVE user ⇒ has a Keycloak subject | CHECK |
| I-2 | Keycloak subject and department code are immutable | Trigger |
| I-3 | Department role ⇒ a membership row exists for the same user and department | Composite FK, plus an app check that it is ACTIVE |
| I-4 | Platform role ⇔ NULL department | CHECK + composite FK to `roles(code, scope)` |
| I-5 | ≤ 1 active grant of a role per scope | Partial unique |
| I-6 | ≤ 1 active assignment per user per case; ≤ 1 active lead per case | Partial unique |
| I-7 | ≥ 1 lead on a non-archived case | Application (atomic lead swap only) |
| I-8 | Archived ⇒ CLOSED; CLOSED ⇔ `closed_at` | CHECK |
| I-9 | Every document has a current version that belongs to it | NOT NULL + deferred composite FK |
| I-10 | Version numbers unique and increasing per document | Unique + row lock on the document during allocation |
| I-11 | Versions, case events and audit events are never modified | Grants + triggers |
| I-12 | No row is ever hard-deleted by the application | No DELETE grant to `abhilekh_app` |
| I-13 | Storage key is unique and never reused | Unique `(bucket, key)` + UUID-based keys |
| I-14 | Every court grant has an expiry; at most one open grant per document and user; a grant ends exactly once | NOT NULL + CHECKs + partial unique |
| I-15 | The primary department is one of the user's own memberships, and that membership is ACTIVE (D-14) | Composite FK + guard G-1 (deferred constraint trigger) |
| I-16 | A DEACTIVATED user has no ACTIVE membership, no active role assignment and no primary department (D-15) | Guard G-2 (deferred constraint trigger) + the deactivation transaction |
| I-17 | A department role grant needs an ACTIVE membership in an ACTIVE department; memberships are created or reinstated only in ACTIVE departments (rule 8, D-17) | Guard G-3 (BEFORE trigger) + application |
| I-18 | A revoked role assignment is never changed or revived; membership and history identity columns never change | Triggers `user_role_assignments_revoke_once`, `department_memberships_identity_immutable` |
| I-19 | Membership history is append-only | Grants + triggers rejecting UPDATE, DELETE, TRUNCATE (not cryptographically immutable, AD-09) |
| I-20 | The last ACTIVE Super Admin can't lose the role or be deactivated | **Application**, serialized by one advisory lock (M0b §9.4). Not a database rule |

## 6. Prisma mapping notes

Prisma models map one-to-one to the tables above. Prisma cannot express the following, so they are written as **hand-authored SQL appended to the generated migration** and covered by migration tests (TESTING_STRATEGY §4, T-DB-01…05):

1. Partial unique indexes and `NULLS NOT DISTINCT`.
2. CHECK constraints.
3. Functional unique indexes (`lower(name)`).
4. `DEFERRABLE INITIALLY DEFERRED` foreign keys.
5. Triggers (immutability, append-only).
6. Role GRANTs and REVOKEs, including column-level grants.
7. The `pg_trgm` extension and GIN trigram indexes. Prisma may support the index form through `type: Gin` and `ops: raw(...)`; this is checked in the spike.

**Spike result (Q-28, done 2026-12-04 with Prisma 7.10.1; INFRASTRUCTURE_VERIFICATION §4):**

- CHECK constraints, partial and functional unique indexes, `DEFERRABLE` FKs, GIN trigram indexes, triggers, grants, extensions, and an identity column replacing `BIGSERIAL` are all left alone by `migrate diff` / `migrate dev`. No drift.
- **One hazard:** a plain-column unique index **not declared** in the Prisma schema (for example a hand-written `NULLS NOT DISTINCT` index) is **dropped** by the next generated migration.
  - **Rule:** declare every such index with `@@unique([...], map: "<exact name>")`, and keep the `NULLS NOT DISTINCT` SQL hand-written.
- Defaults that only the database may set use a `BEFORE INSERT` trigger (see `audit_events.occurred_at`), not a withheld column grant.
- `npm run drift` and the T-DB suite (`database/test/`) run in CI on every migration.

**Original spike description, before the first migration (Q-28):** confirm with the chosen Prisma major version that `prisma migrate diff` / `migrate dev` does **not** try to drop or recreate any of the objects above, and settle how to keep them stable if it does: drift is detected by a CI check, and objects are recreated idempotently in the migration. The circular `documents` ↔ `document_versions` relation needs named relations in Prisma (`DocumentCurrentVersion`, `DocumentVersions`).

## 7. Access patterns and indexing rationale

| Access pattern | Index used |
|---|---|
| Resolve actor on every request (by `sub`) | `users.keycloak_subject` UQ; `user_role_assignments (user_id) WHERE revoked_at IS NULL`; `department_memberships (user_id, status)` |
| "Cases I can see" listing, filtered by status, priority or department | `case_members (user_id, case_id) WHERE removed_at IS NULL` joined to `cases (owning_department_id, is_archived, status)` |
| Department Admin case listing | `cases (owning_department_id, is_archived, status)` |
| Case search by reference prefix or title substring | `varchar_pattern_ops` btree; GIN trigram |
| Document list within a case | `documents (case_id, status, created_at DESC)` |
| Cross-case document search | Authorization join on `case_members` + `documents` trigram title index |
| Version history | `document_versions (document_id, version_number)` UQ |
| Duplicate check | `document_versions (sha256)` joined to `documents.case_id` |
| Document access history | `audit_events (document_id, id DESC)` |
| Audit search | Composite `(dimension, id DESC)` indexes; BRIN for time ranges; keyset pagination on `id` |

## 8. Retention and deletion summary

| Data | V1 behaviour | Future |
|---|---|---|
| Users, departments, memberships, role assignments | Deactivate, end or revoke. Never deleted | — |
| Membership history | Append-only, kept indefinitely in V1 | V2 tamper evidence |
| Cases | Archive (CLOSED only) or reopen. Never deleted | V6 retention and disposal policy |
| Documents | Archive or restore. Never deleted (Q-21) | V6 disposal subject to legal hold |
| Document versions and objects | Immutable. Evidence objects under Object Lock (Q-18) | V2 anchoring, V6 holds |
| Case events, audit events | Append-only, kept indefinitely in V1 | V2 tamper evidence; partitioning and archival |
| Staging objects | Auto-expire (lifecycle rule, 24 h) | — |
| Auth sessions | Kept | Operator purge job |

## 9. Normalization notes

The model is in 3NF, with three deliberate denormalizations, each with a named owner:

- `documents.latest_version_number`: avoids `MAX()` under a lock. It is maintained in the same transaction as the version insert.
- `cases.document_counter`: per-case numbering. Same transaction as the document insert.
- `audit_events.actor_username`: a snapshot for readability. The audit record must not change when the profile does.

The lead investigator is deliberately **not** denormalized onto `cases` (see §4.9).

## 10. V1 vs. future scope

Everything in §4 is V1 (`document_access_grants` and `RESTRICTED_VIEWER` confirmed by Q-03); only `auth_sessions` still depends on an open decision (Q-11). No table exists for blockchain records, OCR text, entities, annotations, tasks, legal holds, workflows or inter-department exchange. Those come with their releases, as new tables that reference the V1 keys listed in SYSTEM_ARCHITECTURE §13.
