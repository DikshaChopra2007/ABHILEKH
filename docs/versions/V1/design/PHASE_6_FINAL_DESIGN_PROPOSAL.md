# ABHILEKH V1 — Phase 6 Final Design Proposal: Department and Authorization Management

**Status: PROPOSED. Not approved as a whole. Nothing in this document is implemented.** It consolidates the Phase 6 readiness assessment, the earlier D-1…D-12 proposal and the product owner's decisions of 2026-12-06, all recorded here as APPROVED:

- **D-4:** multiple memberships;
- **Q-15:** audit read access;
- **D-1:** administrative permission matrix;
- **D-13:** database model, **approved with conditions**;
- **D-14:** primary department. It is meant for review before any code, schema or migration is written.

**This document overrides nothing.** Where it proposes changing an existing design document, the change is listed in §15 and takes effect only after the product owner approves it and the target document is updated.

**Roadmap position:** IMPLEMENTATION_PLAN §8, **Phase 6 — Department and Authorization Management**. Phase 4 was the Backend Foundation and Phase 5 Authentication and User Management, accepted for development on 2026-12-05.

## Status labels

Every decision and rule in this document carries one of these labels:

| Label | Meaning |
|---|---|
| **APPROVED** | Explicitly approved by the product owner, here or in an earlier recorded project decision. The source is cited |
| **PROPOSED** | A recommendation awaiting approval. Not to be implemented until approved |
| **NEEDS CLARIFICATION** | Conflicting documents or not enough information. A product-owner answer is required |
| **DEFERRED** | Intentionally excluded from Phase 6. The target phase is given |

Abbreviations used for documents: AZ = AUTHORIZATION_DESIGN, DB = DATABASE_DESIGN, API = API_DESIGN, BE = BACKEND_DESIGN, AS = AUDIT_AND_SECURITY_DESIGN, TS = TESTING_STRATEGY, IR = IMPLEMENTATION_READINESS, PS = `docs/PROJECT_STATUS.md`.

Roles are abbreviated as SA (Super Admin), DA (Department Admin), AUD (Auditor), IO (Investigating Officer), PO (Police Officer), FE (Forensic Expert), PR (Prosecutor) and CA (Court Authority).

### Q-15: audit read access (APPROVED by the product owner, 2026-12-06)

- **Only users holding the platform-level `AUDITOR` role may read audit records.**
- **Department Admins do not automatically receive audit-reading permission.**
- **Super Admins do not automatically receive audit-reading permission.**
- **The audit-reading API and its implementation are deferred to Phase 9.**
- **Phase 6 defines the `AUDITOR` platform role and its audit-reading permission** (`audit:read`): the role is seeded and grantable, and the permission constant exists in the matrix, held by `AUDITOR` only. No route uses it until Phase 9.

The other project documents still record Q-15 as open (IR §8.2, AZ §12). They are updated in milestone M0 (§15). This decision is applied throughout this proposal: §2.1 P-17, §4.1, §4.3, §5.4, §7.1, §8, §12, §13, §14 and §15.

### D-1: administrative permission matrix (APPROVED by the product owner, 2026-12-06)

The administrative role matrix is approved **in accordance with Q-01**, with these role boundaries:

| Role | Approved boundary |
|---|---|
| `SUPER_ADMIN` | Platform-level administration. **No automatic case or document access, and no audit-reading permission** |
| `AUDITOR` | **Platform-level audit-reading permission only.** No department administration and no case or document access by default |
| `DEPARTMENT_ADMIN` | Department-scoped administration of users, memberships and permitted operational role assignments. **No automatic case-content or document access** |
| `INVESTIGATING_OFFICER` | May create cases within authorized departments. Case access is based on individual case membership |
| `POLICE_OFFICER` | Operational permissions through individual case membership |
| `FORENSIC_EXPERT` | Forensic contribution permissions through individual case membership |
| `PROSECUTOR` | Review permissions through individual case membership |
| `COURT_AUTHORITY` | Explicit, user-specific, time-limited document access grants |

**Department roles never automatically grant access to every case or document in a department.** Q-15 is preserved: only `AUDITOR` reads audit records, and the audit API is deferred to Phase 9.

The approval covers the matrix as defined by Q-01 (AZ §6.1). The **★ amendments** this proposal makes to it (§7.1: D-5, D-8, D-10, D-18) were not named in the approval. They remain **PROPOSED** changes to an approved matrix, and need explicit approval. D-2b now conflicts with the approved Auditor boundary (§14.4, C-1).

### D-13: database model (APPROVED WITH CONDITIONS by the product owner, 2026-12-06)

**Approved models:** `departments`, `department_memberships`, `roles`, `user_role_assignments`, and `users.primary_department_id` (subject to D-14).

**Conditions (requirements the schema must meet):**

| # | Condition | How §5 meets it |
|---|---|---|
| C13-1 | Support multiple simultaneous department memberships per user | UQ on the pair, not on `user_id` (§5.3) |
| C13-2 | Enforce uniqueness of `user_id` + `department_id` | UQ `(user_id, department_id)` (§5.3) |
| C13-3 | Scope department role assignments to the corresponding membership | Composite FK `(user_id, department_id)` → `department_memberships(user_id, department_id)` (§5.5) |
| C13-4 | Allow the same role in different departments | `department_id` is part of the active-grant unique key (§5.5) |
| C13-5 | Prevent duplicate active role assignments within the same membership | Partial UQ `(user_id, role_code, department_id) WHERE revoked_at IS NULL`. One membership row per (user, department) means this is exactly "per membership" (§5.5) |
| C13-6 | Preserve membership and role-assignment history | Role history: revoked rows kept, revoke-once trigger. Membership history: one row per pair plus `audit_events`. Whether that is enough is D-6 (§14.4, C-3) |
| C13-7 | Protect historical data with appropriate foreign keys and restrictive deletion | Every FK `ON DELETE RESTRICT ON UPDATE RESTRICT`; no DELETE grant to `abhilekh_app` |
| C13-8 | Audit all administrative changes | §10; same-transaction audit |
| C13-9 | Use transactions for membership and role changes | §5.9 |
| C13-10 | Preserve all existing Phase 5 database security protections | §5.6; the approved `users`/`auth_sessions` objects and the `audit_events` protections are unchanged |
| C13-11 | **Before implementation:** provide the final Prisma schema, relationships, indexes, constraints and migration design for review | Milestone **M0b** (§12): a review gate before M1 |
| C13-12 | **Approval of the conceptual model does not authorize executing migrations** without explicit implementation approval | No migration is created or run until the implementation plan is approved |

The detailed additions marked **[new]** in §5 (for example the revoke CHECK change, the revoke-once trigger, column-level UPDATE grants and seeding roles in the migration) are part of the M0b review. They aren't separately approved yet.

### D-14: primary department (APPROVED by the product owner, 2026-12-06)

`users.primary_department_id` is kept as an **optional default or display preference**. It must:

- reference one of the user's actual department memberships;
- never be used for authorization;
- never restrict multiple department memberships;
- be cleared when the corresponding membership ends;
- be changeable to another **ACTIVE** membership after validation.

Who may change it is D-20 (§14.4, C-5).

---

## 1. Phase 6 scope and exclusions

### 1.1 In scope

All of the following are PROPOSED for Phase 6, following IMPLEMENTATION_PLAN §8 tasks and the TRACEABILITY_MATRIX rows marked P6.

| Area | Content | Requirements |
|---|---|---|
| Departments | Create, update, deactivate, reactivate, list, view | DEPT-001, DEPT-002, DEPT-006 |
| Memberships | Add (including re-joining), end, list. Multiple memberships per user (D-4, APPROVED) | DEPT-003 |
| Roles | Eight seeded roles (reference data), `GET /roles`, startup consistency check | RBAC-001 |
| Role assignments | Grant and revoke, platform-wide or per department, with full history | RBAC-002, RBAC-006, RBAC-008 |
| Permission layer | Permission catalogue, `PERMISSION_MATRIX`, global `PermissionGuard`, `@RequirePermission`, `AdminPolicy`, scoped list queries | RBAC-003, RBAC-007, DEPT-004, DEPT-005 |
| Users HTTP API | Provisioning with department and roles, profile update, activate and deactivate, provisioning retry, credential reset, identity-provider re-sync. Deferred here from Phase 5 (see D-19) | AUTH-004, AUTH-008, DEPT-003 |
| Super Admin bootstrap | One-time CLI | RBAC-006 |
| Case-level foundations | Pure code only: case-role matrix constant and eligibility function, unit-tested (D-11) | (prepares RBAC-004, RBAC-005) |
| Phase 5 backlog | Items in §11.2 | — |
| MFA group sync | Only if D-9 is approved, plus a separate realm-change approval | AUTH-009 |

### 1.2 Excluded from Phase 6

| Excluded | Status | Target |
|---|---|---|
| Case tables, `case_members`, case APIs, `CasePolicy` decisions on real cases | DEFERRED | Phase 7 |
| Tests that need cases: T-AUTHZ-02…07, 08, 10, 11, 17–19, 22, 24–26; T-DEPT-04 "cases unchanged" part | DEFERRED | Phases 7–8 |
| Documents, versions, grants, `DocumentPolicy` | DEFERRED | Phase 8 |
| Audit query API (`/audit-events`) and its implementation. Phase 6 defines only the `AUDITOR` role and the `audit:read` permission constant | DEFERRED (Q-15, APPROVED) | Phase 9 |
| Tests of the audit API: T-AUTHZ-21 (non-auditor calls `/audit-events` → 403) | DEFERRED | Phase 9 |
| Case and document category management (`category:manage`) | PROPOSED deferral (D-16) | Phases 7 and 8 |
| SMTP configuration (the email itself) | DEFERRED | Phase 10 (BL-P5-12) |
| Request rate limiting, multi-instance denial throttling | DEFERRED | Phase 10 (BL-P5-04) |
| Production Keycloak, TLS, key rotation | DEFERRED | Phase 10 (BL-P5-07) |
| Real PostgreSQL outage tests | DEFERRED | Phase 10 (BL-P5-08) |
| Organizational hierarchy (`parent_id`), attribute-based access control | DEFERRED | Future versions (DB §4.4, AZ §7.4) |
| Frontend | DEFERRED | Phases 11–13 |

---

## 2. Architecture principles

### 2.1 Approved or established principles

| # | Principle | Status and source |
|---|---|---|
| P-1 | **Keycloak decides who you are; the ABHILEKH backend decides what you may do; the frontend decides nothing that matters for security** | AZ header principle. Implemented and accepted in Phase 5 |
| P-2 | **Application authorization data lives in PostgreSQL, not in Keycloak roles, groups or token claims. Token roles are ignored** | AD-03. Implemented in Phase 5 (B-AUTH-02) |
| P-3 | **Roles are reference data in the database; the role-to-permission mapping is versioned code** | AD-04 |
| P-4 | **Identity is mapped by token `sub` only** | AZ §2.4, DB I-2. Implemented in Phase 5 |
| P-5 | **No hard deletes; lifecycle by status changes. The runtime role has no DELETE or TRUNCATE** | AD-10, AD-13, I-12. Implemented |
| P-6 | **SA has no case or document access through the role. DA sees case metadata and never document content unless also a case member** | Q-01, APPROVED 2026-12-03 |
| P-7 | **Cross-department case participation only by individual case membership, with the three approved pairings, re-validated on every access. No department-wide grants** | Q-02, APPROVED 2026-12-03 |
| P-8 | **A user may hold several department memberships at once, with different roles in each.** Membership in one department never grants anything in another. Ending one membership doesn't deactivate the account or end the others. Platform roles are separate from department roles | **D-4, APPROVED by the product owner on 2026-12-06** |
| P-9 | **Credential setup:** administrator-set temporary passwords in development; expiring Keycloak password-setup email in production (subject to SMTP) | Q-16, APPROVED 2026-12-05 |
| P-10 | **Self-service:** users manage only their own password and one-time codes; names and email addresses are administrator-managed | Q-27, APPROVED 2026-12-05 |
| P-11 | **No authorization data cached across requests;** revocation takes effect on the next request | AZ §10. The Phase 5 resolver already works this way |
| P-17 | **Only the platform-level `AUDITOR` role reads audit records.** Super Admins and Department Admins get no audit-reading permission through their roles. The audit-reading API is Phase 9; Phase 6 defines the role and the `audit:read` permission | **Q-15, APPROVED by the product owner on 2026-12-06** |

AD-03, AD-04, AD-10 and AD-13 sit in SYSTEM_ARCHITECTURE, which is still labelled "awaiting approval of the revised design". Phases 4 and 5 were built and accepted on them, so they are treated here as the working baseline. They are not re-opened by this proposal.

### 2.2 Proposed principles for Phase 6

| # | Principle | Status |
|---|---|---|
| P-12 | **Deny by default.** A route without `@Public()` or `@RequirePermission()` is refused, and a test fails the build | AZ §9 (design; AZ as a whole not yet approved). PROPOSED |
| P-13 | **Every department-scoped permission is evaluated against one named department.** There is no "union across departments" check (§6.2) | PROPOSED, derived from D-4 |
| P-14 | **Account-wide actions on a person need authority over all of that person's departments,** or a Super Admin (§7.3) | PROPOSED (D-8) |
| P-15 | **Every administrative change and every administrative denial is audited,** in the same transaction for changes | AS §2.2, RBAC-008. PROPOSED for the new actions |
| P-16 | **No network call inside a database transaction** (saga pattern for Keycloak) | BE §9 rule; implemented in Phase 5 |

---

## 3. Department and membership model

### 3.1 Concepts

| Concept | What it is | What it is not |
|---|---|---|
| **Department** | An organizational unit (police station, forensic lab, prosecution office). The boundary for administration and, from Phase 7, case ownership | Not a security group. Belonging to it gives no case or document access |
| **Department membership** | A user's association with one department, ACTIVE or ENDED. **A user may have several ACTIVE memberships at once** (D-4, APPROVED) | Not a role. A membership alone grants no permissions |
| **Department-scoped role assignment** | A role (DA, IO, PO, FE, PR or CA) held **in one named department**. It requires an ACTIVE membership in that department | Never applies in any other department |
| **Platform role assignment** | SA or AUD, held platform-wide, with no department | Doesn't need a membership |
| **Primary department** | An optional default department for display (UI default, report headers) | **Not a restriction and not an authorization input.** See §3.4 |

### 3.2 Example: one user, two departments

User A has an ACTIVE membership in D1 (Cyber Cell), holding IO there, and an ACTIVE membership in D2 (Forensic Lab), holding FE there. `primary_department_id` = D1.

| Question | Answer |
|---|---|
| Can A create a case in D1 (Phase 7)? | Yes, through IO in D1 |
| Can A create a case in D2? | **No.** FE in D2 doesn't carry `case:create`, and IO in D1 never applies to D2 |
| Can A see D2's cases because of the D2 membership? | **No.** Case access only comes from individual case membership (P-7) |
| D2's admin ends A's D2 membership | A's FE role in D2 is revoked in the same transaction. A's D1 membership, IO role and account are untouched (P-8) |
| D1 is deactivated | A's IO role in D1 stops granting anything (§3.6). A's D2 roles are unaffected |
| Who can deactivate A's whole account? | A Super Admin, or a DA who administers **both** D1 and D2 (P-14, D-8) |

### 3.3 Membership lifecycle

```mermaid
stateDiagram-v2
    [*] --> ACTIVE: add (SA, or DA per D-5); or provisioning
    ACTIVE --> ENDED: end (reason required)
    ENDED --> ACTIVE: re-join (same row reactivated; D-5 rules apply again)
```

- **One row per (user, department), ever.** Re-joining reactivates that row (DB §4.5, PROPOSED). The full join and leave history is kept in `audit_events` (D-6).
- **Ending a membership** (one transaction, PROPOSED as in DB §4.5 and BE §9):
  1. lock the membership row;
  2. set ENDED with `ended_at`, `ended_by` and `end_reason`;
  3. revoke every active role assignment of that user **in that department only** (`revoke_reason` `MEMBERSHIP_ENDED`);
  4. clear `users.primary_department_id` if it pointed there;
  5. write audit rows.

  The account, other memberships and platform roles are untouched (P-8). From Phase 7 the response also lists that user's case assignments that have just become ineffective. In Phase 6 there are none to list.
- **A user may end up with zero memberships** (all ended, or a platform-only user). The account stays ACTIVE. Such a user is outside every DA's scope; only an SA (and AUD for identity fields) can see them.
- **Re-joining doesn't restore roles.** Revoked role rows stay revoked; roles must be granted again (AZ §3 principle).

### 3.4 `users.primary_department_id`: kept, as a default only

**Kept: D-14, APPROVED 2026-12-06.** The rules below implement the approved requirements. The composite FK is the mechanism proposed for "must reference one of the user's actual memberships", and is part of the M0b schema review.

| Rule | Mechanism |
|---|---|
| Nullable. A user with memberships may still have no primary department | Column is NULL-able |
| If set, it must be one of the user's **own** memberships | Composite FK `(id, primary_department_id)` → `department_memberships(user_id, department_id)` [proposed, new] |
| If set, that membership must be ACTIVE | Application check in the same transaction |
| Cleared automatically when that membership ends | Membership-end transaction (§3.3) |
| **Never used for authorization.** Every permission is evaluated against the department of the operation, not the primary department | Code review rule plus a unit test: changing the primary department changes no authorization decision |
| **Doesn't limit memberships.** A user may have any number of ACTIVE memberships whatever this field says | No constraint links the two |

**Why keep it:** API_DESIGN §3/§4 and AUTH-008 ("profile … department information") expect a department on the profile, and the UI needs a default context for a multi-department user.

**Alternative:** drop the column and let the UI remember the last-used department. This would amend API §3/§4 and DB §4.2.

### 3.5 Department lifecycle

```mermaid
stateDiagram-v2
    [*] --> ACTIVE: create (SA)
    ACTIVE --> INACTIVE: deactivate (SA, reason)
    INACTIVE --> ACTIVE: reactivate (SA, reason)
```

- Never deleted (DEPT-006, I-12).
- `code` is immutable once created, enforced by a trigger, because it is embedded in case references (DB §4.4, I-2).
- `name` is unique ignoring case.

### 3.6 What deactivating a department does

| Effect | Phase 6 behaviour | Status |
|---|---|---|
| New memberships, role grants, (Phase 7) cases in it | Refused: 409 `DEPARTMENT_INACTIVE` (D-17) | PROPOSED, consistent with DB §4.4 |
| Existing memberships and role assignment rows | **Kept unchanged** (not ended, not revoked), so reactivation restores the department as it was | PROPOSED (DB §4.4 says data stays intact) |
| Administrative powers held there (DA) | **Stop immediately.** The actor's effective permissions exclude every role held in an INACTIVE department (§6.2) | PROPOSED, consistent with DB §4.4 and AZ §2.4 |
| Operational roles held there | Grant **no** Phase 6 permission (Phase 6 has no case features) | PROPOSED |
| Read access to existing cases for their members | **Phase 7 question (D-3, NEEDS CLARIFICATION).** Phase 6 keeps the membership and department status in the Actor, so either answer can be implemented in Phase 7 without changing the Phase 6 schema | NEEDS CLARIFICATION |
| Users whose only department it was | Their account stays ACTIVE; only an SA can manage them while the department is inactive | PROPOSED |

---

## 4. Role and permission model

### 4.1 Roles (seeded reference data; RBAC-001)

| Role | Scope | Purpose | Status |
|---|---|---|---|
| `SUPER_ADMIN` | PLATFORM | Platform administration: departments, any user, DA/AUD/SA appointments. **No case or document access. No audit-reading permission** (Q-15) | APPROVED (Q-01, Q-15, AZ §5) |
| `AUDITOR` | PLATFORM | **The only role that reads audit records** (`audit:read`; the API arrives in Phase 9). Defined, seeded and grantable in Phase 6. Additional identity-level reads in Phase 6 (user identity fields, department names) are D-2b. **No case or document access** | Role and audit reading APPROVED (Q-01, **Q-15**); D-2b reads PROPOSED |
| `DEPARTMENT_ADMIN` | DEPARTMENT | Administer users, memberships and operational roles **inside the departments where held**. From Phase 7: case metadata, assignments, reopen. **No audit-reading permission** (Q-15) | APPROVED (Q-01, Q-15) |
| `INVESTIGATING_OFFICER` | DEPARTMENT | Phase 7: create cases (creator becomes lead) | APPROVED (Q-01) |
| `POLICE_OFFICER` | DEPARTMENT | Phase 7: work on assigned cases | APPROVED |
| `FORENSIC_EXPERT` | DEPARTMENT | Phase 7–8: contribute to assigned cases (cross-department pairing) | APPROVED (Q-02) |
| `PROSECUTOR` | DEPARTMENT | Phase 7–8: review assigned cases (cross-department pairing) | APPROVED (Q-02) |
| `COURT_AUTHORITY` | DEPARTMENT | Phase 8: view explicitly granted documents only | APPROVED (Q-03) |

**Operational roles grant no Phase 6 permissions** other than the implicit self-service ones (§4.3). Their case meaning arrives in Phase 7 through individual case membership (P-7). **No role, in any department, grants implicit access to all cases or all documents** (SCOPE §3, Q-01).

### 4.2 Permission scopes

Each permission constant declares one **scope type**. That type controls how it is evaluated:

| Scope type | Meaning | Evaluated against |
|---|---|---|
| `SELF` | Held by every ACTIVE user | The actor only |
| `PLATFORM` | Only meaningful platform-wide | The actor's platform roles |
| `DEPARTMENT` | Always exercised **in one named department** | The actor's roles in **that** department. Platform roles grant it in every department only where the matrix explicitly says **ALL** |

### 4.3 Phase 6 permission catalogue (PROPOSED)

| Permission | Scope type | Used by |
|---|---|---|
| `self:read`, `self:logout`, `reference:read` | SELF | `GET /me`, `POST /auth/logout`, `GET /roles` |
| `department:create`, `department:update`, `department:deactivate` (also reactivate) | PLATFORM | Department admin endpoints |
| `department:read` | DEPARTMENT | `GET /departments`, `GET /departments/{id}` |
| `department.member:read` | DEPARTMENT | `GET /departments/{id}/memberships` (proposed split from API §6's "manage or user:read") |
| `department.member:manage` | DEPARTMENT | Add and end memberships |
| `user:read` | DEPARTMENT | `GET /users`, `GET /users/{id}`, role-assignment listing |
| `user:provision` | DEPARTMENT | `POST /users`, `…/provisioning/retry` |
| `user:provision-platform` | PLATFORM | `POST /users` with no department and platform roles only (D-10) |
| `user:update` | DEPARTMENT | `PATCH /users/{id}`, `…/credential-reset`, `…/identity-sync` |
| `user:deactivate`, `user:activate` | DEPARTMENT | Account lifecycle |
| `role:assign-platform` | PLATFORM | Grant or revoke SA, AUD |
| `role:assign-department-admin` | PLATFORM | Grant or revoke DA in any department |
| `role:assign-department` | DEPARTMENT | Grant or revoke IO, PO, FE, PR, CA |
| `audit:read` | PLATFORM | **Defined in Phase 6, held only by `AUDITOR`** (Q-15, APPROVED). No route uses it until the audit API in Phase 9 |
| `category:manage` | PLATFORM | DEFERRED (D-16) |

The **case-role matrix** (AZ §7.1, APPROVED under Q-01) is added as a separate constant, `CASE_ROLE_MATRIX`, in Phase 6, with unit tests only. It isn't wired to any route until Phase 7 (D-11).

### 4.4 Relationships between the concepts

```mermaid
flowchart LR
    U[User account<br/>status ACTIVE / DEACTIVATED] -->|0..n| M[Department membership<br/>ACTIVE / ENDED]
    D[Department<br/>ACTIVE / INACTIVE] -->|0..n| M
    U -->|0..n| PRA[Platform role assignment<br/>SA, AUD<br/>no department]
    M -->|0..n, same user + department| DRA[Department role assignment<br/>DA, IO, PO, FE, PR, CA]
    R[Role reference data<br/>code + scope] --> PRA
    R --> DRA
    PRA --> PM[PERMISSION_MATRIX<br/>versioned code]
    DRA --> PM
    PM --> EP[Effective permissions<br/>platform set + per-department sets]
    EP --> G[PermissionGuard + AdminPolicy]
    CM[Phase 7: case membership<br/>individual, per case] -.-> CP[Phase 7–8: CasePolicy / DocumentPolicy]
    EP -.eligibility only.-> CP
```

Read it as follows:

- A **department role** can exist only on top of a membership of the same user in the same department (composite FK).
- **Permissions are never stored per user.** They are computed from role assignments through the code matrix.
- **Case and document access (Phase 7–8)** needs an individual case membership. A department role only makes a user *eligible* to be assigned (AZ §6.3); it never grants access by itself.

---

## 5. Database design (PROPOSED; not written to `schema.prisma`)

Base: DB §4.4–4.7 (PROPOSED) and the `primary_department_id` row of §4.2 (excluded from the 2026-12-05 approval). Items marked **[new]** go beyond the existing design documents.

**The approved Phase 5 objects stay as they are:** `users` (§4.2), `auth_sessions` (§4.3), the `users_subject_immutable` trigger and the grants. The only change to `users` is the new nullable `primary_department_id` column and its FK and index.

### 5.1 Enums

| Enum | Values |
|---|---|
| `department_status` | `ACTIVE`, `INACTIVE` |
| `membership_status` | `ACTIVE`, `ENDED` |
| `role_scope` | `PLATFORM`, `DEPARTMENT` |

### 5.2 `departments`

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| id | uuid | NN | gen_random_uuid() | PK |
| code | varchar(16) | NN | — | UQ. CK `^[A-Z][A-Z0-9]{1,15}$`. Immutable (trigger `departments_code_immutable`) |
| name | varchar(200) | NN | — | UQ index on `lower(name)`. CK not blank **[new]** |
| description | varchar(2000) | NULL | — | |
| status | department_status | NN | `ACTIVE` | |
| status_reason | varchar(500) | NULL | — | **[new]**: the deactivate and reactivate APIs take a reason (API §6), which DB §4.4 has no column for |
| status_changed_at | timestamptz(3) | NULL | — | |
| status_changed_by | uuid | NULL | — | FK → users (RESTRICT) |
| created_by | uuid | NULL | — | FK → users (RESTRICT) |
| created_at / updated_at | timestamptz(3) | NN | now() | |
| row_version | integer | NN | 1 | CK ≥ 1 |

- **Index:** `(status)` **[new]**.
- **Grants to `abhilekh_app`:** SELECT, INSERT; UPDATE only on `name`, `description`, `status`, `status_reason`, `status_changed_at`, `status_changed_by`, `updated_at`, `row_version` **[new: column-level]**.

### 5.3 `department_memberships`

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| id | uuid | NN | gen_random_uuid() | PK |
| user_id | uuid | NN | — | FK → users (RESTRICT) |
| department_id | uuid | NN | — | FK → departments (RESTRICT) |
| status | membership_status | NN | `ACTIVE` | |
| started_at | timestamptz(3) | NN | now() | Reset on re-join |
| added_by | uuid | NULL | — | FK → users. NULL when the actor is SYSTEM |
| ended_at | timestamptz(3) | NULL | — | |
| ended_by | uuid | NULL | — | FK → users. NULL when SYSTEM |
| end_reason | varchar(500) | NULL | — | |
| created_at | timestamptz(3) | NN | now() | **[new]**: the first-ever join, which `started_at` loses on re-join |
| updated_at | timestamptz(3) | NN | now() | |

**Constraints:**

| Constraint | Purpose |
|---|---|
| **UQ `(user_id, department_id)`** | One row per user–department pair. It **allows any number of departments per user** (D-4) and **prevents duplicate memberships**, active or not, for the same pair. It is also the target of the two composite FKs below |
| CK `(status = 'ENDED') = (ended_at IS NOT NULL)` | From DB §4.5 |
| CK `(ended_at IS NULL) = (end_reason IS NULL)` **[new]** | A reason is required to end a membership |

- **Indexes:** `(department_id, status)` (department member lists); `(user_id, status)` (actor resolution).
- **Grants:** SELECT, INSERT; UPDATE only on `status`, `started_at`, `added_by`, `ended_at`, `ended_by`, `end_reason`, `updated_at` **[new]**. `user_id` and `department_id` can never be re-pointed.

**Why one row per pair rather than one row per period:** a composite FK can only target a full unique key. A per-period design would need a partial unique index, which can't be an FK target, and would lose the database guarantee I-3. Join and leave history goes to `audit_events` instead (D-6).

### 5.4 `roles` (seeded reference data)

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| code | varchar(40) | NN | — | PK. CK `^[A-Z][A-Z_]+$` |
| name | varchar(100) | NN | — | |
| description | varchar(500) | NULL | — | |
| scope | role_scope | NN | — | |
| is_system | boolean | NN | true | |
| created_at | timestamptz(3) | NN | now() | |

- **UQ `(code, scope)`:** target of the composite FK.
- **Seed:** the 8 roles in §4.1, inserted **by the migration itself** **[new]**, so every database (dev, test, production) is identical. This includes `AUDITOR` with scope `PLATFORM`, as Q-15 (APPROVED) requires. Audit-reading permission is **not** stored in the database: it lives in the code matrix (AD-04), held by `AUDITOR` only, so Phase 6 adds no audit-related table or column. `audit_events` and its protections are unchanged. Recorded as `system.seed_reference_data` only if seeded by a command; seeding in a migration writes no audit row. That is the proposed trade-off.
- **Grants:** `abhilekh_app` SELECT only **[new]**.
- **Startup check:** the backend refuses to start if the database role set differs from the code's `Role` enum (DB §4.6).

### 5.5 `user_role_assignments`

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| id | uuid | NN | gen_random_uuid() | PK |
| user_id | uuid | NN | — | FK → users (RESTRICT) |
| role_code | varchar(40) | NN | — | |
| role_scope | role_scope | NN | — | Composite FK `(role_code, role_scope)` → `roles(code, scope)` |
| department_id | uuid | NULL | — | FK → departments (RESTRICT). NULL for platform roles |
| granted_by | uuid | NULL | — | FK → users. NULL when SYSTEM (bootstrap, CLI) |
| granted_at | timestamptz(3) | NN | now() | |
| revoked_at | timestamptz(3) | NULL | — | |
| revoked_by | uuid | NULL | — | FK → users. NULL when SYSTEM |
| revoke_reason | varchar(500) | NULL | — | Free text, or a system code: `MEMBERSHIP_ENDED`, `USER_DEACTIVATED` (if D-15) |

**Constraints:**

| Constraint | Purpose |
|---|---|
| CK `(role_scope = 'PLATFORM' AND department_id IS NULL) OR (role_scope = 'DEPARTMENT' AND department_id IS NOT NULL)` | I-4: platform roles never have a department; department roles always do |
| **Changed:** CK `(revoked_at IS NULL) = (revoke_reason IS NULL)` | **Replaces** DB §4.7's `(revoked_at IS NULL) = (revoked_by IS NULL)`, which would make SYSTEM revocations impossible (membership-end cascade run by the CLI, D-15). The acting user is still recorded in `revoked_by` when there is one, and always in the audit row |
| Composite FK `(user_id, department_id)` → `department_memberships(user_id, department_id)` (MATCH SIMPLE) | I-3: a department role can exist only where a membership row exists for the **same user in the same department**. Platform rows, with NULL department, are skipped |
| Partial UQ `(user_id, role_code, department_id) NULLS NOT DISTINCT WHERE revoked_at IS NULL` | I-5: at most one **active** grant of a role per user per department, or per platform. The same role in two different departments is allowed (D-4) |

- **Indexes:** `(user_id) WHERE revoked_at IS NULL` (actor resolution); `(department_id, role_code) WHERE revoked_at IS NULL` (DA lists, last-SA count).
- **Trigger `user_role_assignments_revoke_once` [new]:** rejects any UPDATE on a row whose `revoked_at` is already set, and any change to the identity columns. A revoked grant can't be revived or rewritten; a new grant is always a new row.
- **Grants:** SELECT, INSERT; UPDATE only on `revoked_at`, `revoked_by`, `revoke_reason` **[new]**.
- **History:** this table **is** the role history (RBAC-008). Rows are never deleted.

### 5.6 `users` (change)

- Add `primary_department_id uuid NULL` and index `(primary_department_id)`.
- Composite FK `(id, primary_department_id)` → `department_memberships(user_id, department_id)` ON DELETE RESTRICT ON UPDATE RESTRICT, MATCH SIMPLE **[new]**.
- The existing Phase 5 grant (SELECT, INSERT, UPDATE on the table) already covers the new column. The approved CHECKs, trigger and grants are unchanged.

**Circular reference** (`users` ← `department_memberships` ← `users`): the user row is inserted first with a NULL primary department, then the membership, then the user row is updated in the same transaction. No deferred constraint is needed.

### 5.7 Entity-relationship diagram (Phase 5 tables plus proposed Phase 6 tables)

```mermaid
erDiagram
    users ||--o{ auth_sessions : "user_id (Phase 5, APPROVED)"
    users ||--o{ department_memberships : "user_id"
    departments ||--o{ department_memberships : "department_id"
    department_memberships ||--o{ user_role_assignments : "(user_id, department_id) composite FK"
    roles ||--o{ user_role_assignments : "(role_code, role_scope) composite FK"
    users ||--o{ user_role_assignments : "user_id"
    department_memberships |o--o| users : "(id, primary_department_id) composite FK, optional"
    users ||..o{ audit_events : "by value, no FK"
    departments ||..o{ audit_events : "department_id by value, no FK"

    users {
        uuid id PK
        varchar keycloak_subject UK
        user_status status
        uuid primary_department_id "NEW, nullable, display default only"
    }
    departments {
        uuid id PK
        varchar code UK "immutable"
        varchar name "UQ lower(name)"
        department_status status
    }
    department_memberships {
        uuid id PK
        uuid user_id FK
        uuid department_id FK
        membership_status status
        varchar end_reason
    }
    roles {
        varchar code PK
        role_scope scope "UQ (code, scope)"
    }
    user_role_assignments {
        uuid id PK
        uuid user_id FK
        varchar role_code FK
        role_scope role_scope FK
        uuid department_id FK "NULL for platform roles"
        timestamptz revoked_at "partial UQ WHERE NULL"
    }
```

The self-references `created_by`, `status_changed_by`, `added_by`, `ended_by`, `granted_by` and `revoked_by` → `users` are left out of the diagram for readability. All of them are RESTRICT.

### 5.8 Database-level guarantees for multiple memberships

| Requirement | Guarantee |
|---|---|
| A user can belong to several departments | UQ is on the pair, not on `user_id` |
| No duplicate membership for the same user and department | UQ `(user_id, department_id)` |
| Different roles in different departments | Role rows carry `department_id`; partial UQ includes `department_id` |
| A department role can't exist without a membership in **that** department | Composite FK (I-3) |
| A platform role can't be tied to a department | CHECK plus composite FK to `roles(code, scope)` (I-4) |
| No duplicate active grant | Partial UQ (I-5) |
| Role history can't be rewritten | Revoke-once trigger plus column-level UPDATE |
| Membership can't be re-pointed to another user or department | Column-level UPDATE |
| Nothing is deleted | No DELETE grant (I-12) |
| Primary department belongs to the same user | Composite FK on `(id, primary_department_id)` |

**What the database does not enforce** (the application does, inside the transaction): that the membership is ACTIVE when a role is granted; that the department is ACTIVE; and all permission and anti-escalation rules. There is no row-level security in the design: `abhilekh_app` can read every row, so **authorization is enforced by the backend**, and the database enforces integrity.

### 5.9 Transaction boundaries

| Operation | Transaction | Locks |
|---|---|---|
| Create department | Insert → audit | Unique violation → 409 |
| Update department | Update with `row_version` (`If-Match`) → audit | Optimistic |
| Deactivate or reactivate department | Lock department `FOR UPDATE` → state check → update → audit | Pessimistic |
| Add or re-join membership | Lock department `FOR SHARE` (must be ACTIVE) → lock target user `FOR SHARE` (must not be DEACTIVATED) → insert or reactivate row → audit | Serializes with department deactivation |
| End membership | Lock membership `FOR UPDATE` → end → revoke that department's active roles → clear primary department if it matches → audit (one row per revoked role, plus the membership row) | Pessimistic |
| Grant role | **If SA or DA role:** take the super-admin advisory lock (SA only) → lock target user `FOR UPDATE` → lock department `FOR SHARE` and membership `FOR SHARE` (department roles) → re-check scope and escalation rules on the locked rows → insert → audit | Pessimistic |
| Revoke role | Same locks → **last-SA check** under the advisory lock → set `revoked_*` → audit | Pessimistic |
| Deactivate user | Advisory lock if the target holds SA → lock user `FOR UPDATE` → last-SA check → status → end sessions → (D-15) revoke roles → audit; **then** Keycloak disable and logout (saga, Phase 5) | Phase 5 behaviour extended |
| Provision user (with department and roles) | TX1: insert PENDING user + membership + role rows + primary department + audit (REQUESTED) → Keycloak → TX2 (Phase 5 unchanged) | — |
| Bootstrap Super Admin | Advisory lock → check no ACTIVE or PENDING user holds an active SA grant → provisioning TX1 including the SA grant (`granted_by` NULL) + audit `system.bootstrap_super_admin` → Keycloak → TX2 | Advisory lock |

**The super-admin advisory lock [new].** One transaction-level advisory lock key (`pg_advisory_xact_lock`) serializes every operation that can reduce the number of active SAs (revoke SA, deactivate an SA) or create the first one (bootstrap). BE §9 locks only the target user's row. That isn't enough when two SAs revoke or deactivate *each other* at the same moment: each locks a different row, both count two SAs, both succeed, and none is left.

All transactions keep the Phase 5 rules: a 5 s timeout, no network I/O inside, and audit in the same transaction.

---

## 6. Authorization flow

### 6.1 Request pipeline

```mermaid
flowchart TD
    R[Request] --> G1{JwtAuthGuard<br/>valid token? Phase 5}
    G1 -- no --> X401[401]
    G1 -- yes --> G2{ActorGuard<br/>provisioned, ACTIVE,<br/>session open? Phase 5}
    G2 -- no --> X403a[403 + audit auth.access_denied]
    G2 -- yes --> G3{PermissionGuard NEW<br/>@Public or @RequirePermission?}
    G3 -- neither --> X403d[403 PERMISSION_DENIED<br/>+ route-coverage test fails the build]
    G3 -- declared --> G4{Coarse check:<br/>could any effective role<br/>carry this permission?}
    G4 -- no --> X403b[403 PERMISSION_DENIED + audit DENIED]
    G4 -- yes --> G5{Department bound by the route?<br/>e.g. :departmentId}
    G5 -- yes --> G6{Permission held<br/>in THAT department<br/>or ALL via platform role?}
    G6 -- no --> X404[404 not visible + audit DENIED]
    G5 -- no --> S[Service loads the target]
    G6 -- yes --> S
    S --> P{AdminPolicy:<br/>department context,<br/>anti-escalation, P-14}
    P -- not visible --> X404
    P -- forbidden --> X403c[403 + reason code + audit DENIED]
    P -- allowed --> TX[Transaction: re-check on locked rows,<br/>write, audit SUCCESS]
```

### 6.2 Effective permissions (built once per request by `ActorResolver`)

```text
Actor {
  userId, keycloakSubject, username, sessionId,                     // Phase 5, unchanged
  platformRoles:   Set<Role>                                        // active SA / AUD grants
  departmentRoles: Map<departmentId, Set<Role>>                     // ONLY active grants on an ACTIVE membership of an ACTIVE department
  memberships:     Map<departmentId, { membershipStatus, departmentStatus }>   // kept for Phase 7 (D-3) and /me
}

hasPlatform(actor, p)       = p.scopeType == PLATFORM and ∃ r ∈ platformRoles : p ∈ MATRIX[r]
hasInDepartment(actor, p, d) =
      (∃ r ∈ platformRoles : MATRIX[r][p] == ALL)          // explicit platform-wide rule, e.g. SA
   or (∃ r ∈ departmentRoles.get(d) : MATRIX[r][p] == DEPT) // held in THIS department only
```

- **No function answers "does the actor hold `p` in some department?"** for a decision. The coarse guard check (G4) can only *refuse* early. It can never *allow* an operation by itself: every department-scoped operation also passes `hasInDepartment` with a concrete department, either in the guard (when the route names the department) or in `AdminPolicy`.
- **The only cross-department rule is an explicit `ALL` cell** in the matrix (§7.1), held by platform roles (SA, and AUD for identity-level reads if D-2b is approved; `audit:read` has no department scope and is held by AUD alone, Q-15). A department role never has `ALL`.
- **Inactive departments and ended memberships** contribute nothing to `departmentRoles` (§3.6).
- **Still one query, no cache** (P-11). Phase 5's query is extended with the active grants and memberships, served by the partial indexes in §5.5 and §5.3.

### 6.3 Which department is "the department of the operation"

| Operation kind | Department context | Examples |
|---|---|---|
| **Department-local** | The department in the route or body, validated to exist | Add or end membership in `d`; grant or revoke a role in `d`; view `d`; list `d`'s members |
| **Target-user read** | The departments where the target has an ACTIVE membership, **intersected** with the actor's administered departments | `GET /users/{id}` by a DA |
| **Account-wide** (affects the person in every department) | **All** of the target's ACTIVE memberships | Profile update, email change, deactivate, activate, credential reset, identity re-sync, provisioning retry |
| **Platform** | None | Departments CRUD, platform roles, DA appointments |

**Rule P-14 (PROPOSED, D-8).** A DA may perform an account-wide action only if **every** ACTIVE membership of the target is in a department where the DA holds `user:*` (i.e. DA). There must also be at least one such membership. Otherwise the action needs an SA, and the DA gets 403 `CROSS_DEPARTMENT_USER`. This is what stops a DA of D1 from deactivating, renaming or resetting the credentials of a person who also works in D2.

### 6.4 404 versus 403

| Situation | Response |
|---|---|
| Target (user, department, membership, assignment) is outside every department the actor may see | **404**, identical to a non-existent ID, audited DENIED |
| Target visible, but the action isn't allowed (escalation rule, P-14, self-modification) | **403** with a reason code, audited DENIED |
| Actor holds the permission nowhere (e.g. PO calls `POST /departments`) | **403 `PERMISSION_DENIED`**: reveals nothing about any resource |

---

## 7. Administrative policy matrix

### 7.1 Matrix

Legend: **ALL** = in every department · **D** = only in departments where the actor holds DA (ACTIVE membership, ACTIVE department) · **—** = denied.

This is AZ §6.1 with the D-5, D-8, D-10 and D-18 amendments **marked ★**. Whether §6.1 itself is already approved is D-1 (NEEDS CLARIFICATION). The ★ cells change it and need explicit approval either way. The `audit:read` row is **APPROVED** (Q-15, 2026-12-06).

| Permission | SA | DA | AUD | IO / PO / FE / PR / CA |
|---|---|---|---|---|
| `department:read` | ALL | D | ALL, names and codes only (D-2b) | own ACTIVE departments, name and code only |
| `department:create` / `:update` / `:deactivate` | ✅ | — | — | — |
| `department.member:read` | ALL | D | — | — |
| `department.member:manage` | ALL | D, **★ only for users already within the DA's scope (D-5)** | — | — |
| `user:read` | ALL | D, **★ response shows only memberships and roles in the DA's own departments (D-18)** | ALL, identity fields only (D-2b) | self only (`/me`) |
| `user:provision` (with department) | ALL | D (new user into own department) | — | — |
| `user:provision-platform` ★ (D-10) | ✅ | — | — | — |
| `user:update`, credential reset, identity re-sync | ALL | D, **★ P-14** + target holds no admin role anywhere | — | — |
| `user:deactivate` / `user:activate` | ALL | D, **★ P-14** + target holds no admin role anywhere | — | — |
| `role:assign-platform` (SA, AUD) | ✅ | — | — | — |
| `role:assign-department-admin` | ✅ | — | — | — |
| `role:assign-department` (IO, PO, FE, PR, CA) | ALL | D | — | — |
| `audit:read` (Q-15, APPROVED) | — (no automatic audit reading) | — (no automatic audit reading) | ✅ (permission defined in Phase 6; API in Phase 9) | — |
| `category:manage` | ✅ (DEFERRED, D-16) | — | — | — |
| `self:read`, `self:logout`, `reference:read` | ✅ | ✅ | ✅ | ✅ |

### 7.2 Anti-escalation rules

Rules 1–5 are AZ §6.2. Rules 6–9 are new or clarified.

| # | Rule | Error | Status |
|---|---|---|---|
| 1 | Nobody changes their own roles, status or memberships, Super Admins included | 403 `SELF_MODIFICATION_FORBIDDEN` | AZ §6.2. Implemented for status in Phase 5. Extend to roles and memberships: PROPOSED |
| 2 | A DA grants only the five operational roles, only in departments they administer, only to users with an ACTIVE membership there | 403 `ROLE_NOT_GRANTABLE`; 422 `NOT_A_MEMBER` | AZ §6.2, PROPOSED |
| 3 | A DA can't modify, deactivate, re-role or end the membership of a user who holds SA, AUD or DA **anywhere** | 403 `TARGET_IS_ADMINISTRATOR` [new code] | AZ §6.2 (membership ending added), PROPOSED |
| 4 | Only an SA creates SAs, AUDs or DAs. **The last active SA can't be deactivated or lose the role** | 403; 409 `LAST_SUPER_ADMIN` | AZ §6.2, PROPOSED; the advisory lock in §5.9 is [new] |
| 5 | Every grant and revoke is audited with before and after state | — | AZ §6.2, RBAC-008 |
| 6 | A permission held in one department never authorizes an operation in another; the only cross-department grants are the explicit `ALL` cells of platform roles | 404 / 403 | PROPOSED (P-13) |
| 7 | Account-wide actions need authority over all the target's departments (P-14) | 403 `CROSS_DEPARTMENT_USER` [new code] | PROPOSED (D-8) |
| 8 | Grants and memberships go only to users who are not DEACTIVATED, in ACTIVE departments | 409 `USER_NOT_ACTIVE`; 409 `DEPARTMENT_INACTIVE` | PROPOSED |
| 9 | Actor identity comes only from the token; `grantedBy`, `addedBy`, `userId` of the actor, `status` and similar fields are never accepted from a request body | 400 (unknown field) | AZ §11, PROPOSED |

### 7.3 Multi-department cases for a DA

DA1 administers D1 only. User U has ACTIVE memberships in D1 and D2 and holds no admin role.

| DA1 action on U | Result | Rule |
|---|---|---|
| View U | 200; shows U's identity, D1 membership and D1 roles only | D-18 |
| Grant PO to U in D1 | 201 | Rule 2 |
| Grant PO to U in D2 | 404 (DA1 has no scope in D2) | Rule 6 |
| End U's D1 membership | 200; U's D1 roles revoked; D2 untouched; account untouched | §3.3, P-8 |
| End U's D2 membership | 404 | Rule 6 |
| Change U's email or name | 403 `CROSS_DEPARTMENT_USER` (an SA must do it) | P-14 |
| Deactivate U's account | 403 `CROSS_DEPARTMENT_USER` | P-14, D-8 |
| U only in D1, DA1 deactivates U | 200 | P-14 satisfied |
| U only in D1 and holds IO in D1 and DA in D3 | 403 `TARGET_IS_ADMINISTRATOR` for any change | Rule 3 |

---

## 8. Security threat analysis

| Threat | Control | Verified by |
|---|---|---|
| **Vertical privilege escalation** | Role classes have separate permissions (`role:assign-platform`, `-department-admin`, `-department`); rules 2–4; composite FK keeps scope consistent | Unit: full actor-role × target-role × requested-role table. e2e: T-AUTHZ-13 |
| **Horizontal bypass / IDOR** | Load by ID, then `AdminPolicy`; out of scope → 404 identical to non-existent; membership and assignment IDs must belong to the user or department in the URL; `ParseUUIDPipe` | T-DEPT-03, T-AUTHZ-23 pattern for users, departments, memberships, assignments; mixed-ID routes |
| **Cross-department leakage (multi-membership)** | P-13: department-scoped permissions always evaluated against one department; no union check; D-18 response filtering | Persona U in D1+D2: every D1 power fails in D2; D1 roles never appear to DA2 |
| **Self-role assignment / self-modification** | Rule 1 in every lifecycle, role and membership operation | T-AUTHZ-13, T-AUTHZ-14 (self cases) |
| **Unauthorized Super Admin creation** | Over HTTP: SA only (`role:assign-platform`). Bootstrap: CLI only, needs server access plus database and Keycloak admin credentials; refused while any ACTIVE or PENDING user holds an active SA grant; serialized by the advisory lock; audited `system.bootstrap_super_admin` | Bootstrap refused when an SA exists; two concurrent bootstraps → one succeeds |
| **Last active Super Admin removal** | Advisory lock (§5.9) on every SA-reducing operation; count ACTIVE users with an active SA grant under the lock; 409 | Two SAs revoking or deactivating each other concurrently → exactly one succeeds |
| **Deactivated users** | Phase 5: blocked on every request. Phase 6: no grants or memberships to DEACTIVATED users (rule 8); D-15 decides whether deactivation revokes roles | B-AUTH-07, 10 (existing); new negative tests |
| **Deactivated departments** | No new work there; DA powers there vanish immediately (§3.6) | T-AUTHZ-08 (admin part), T-DEPT-04 (row counts) |
| **Ended memberships** | Roles in that department revoked in the same transaction; next request no longer has them | T-DEPT-02; request immediately after the end → 403/404 |
| **Role-assignment history tampering** | Revoke-once trigger; column-level UPDATE; no DELETE; audit before and after | T-DB tests as `abhilekh_app` and as owner (trigger) |
| **Audit-reading privilege creep** (an admin role quietly gaining audit access) | `audit:read` held by `AUDITOR` only (Q-15, APPROVED). It has no `ALL` cell for any other role, and Super Admins and Department Admins get it only if also explicitly granted `AUDITOR` by a Super Admin (`role:assign-platform`), which is audited | Unit test: `audit:read` appears in `PERMISSION_MATRIX` for `AUDITOR` and no other role. Phase 9: T-AUTHZ-21 |
| **Audit-event integrity** | Same-transaction audit for every change; allow-listed metadata; denials audited with reason codes; append-only table (not cryptographically immutable, AD-09) | T-USER-02, T-AUD style checks |
| **Deny-by-default failure** (a new route forgets its declaration) | Global guard denies; route-coverage test enumerates the router and fails the build | T-AUTHZ-20 |
| **Direct API calls bypassing the frontend** | All checks in the backend; token roles ignored; `/me` capabilities are UI hints only | T-AUTHZ-15; persona × endpoint suite |
| **Mass assignment** | Strict DTO whitelists (Phase 4 `ValidationPipe`); server-controlled fields never accepted | T-AUTHZ-16 |
| **Overly broad lists and counts** | Scope in the SQL `WHERE` before paging; `total` counts visible rows only; AUD field allow-list | `total` equals visible rows for each persona |
| **Stale privileges** | No cross-request cache; resolver reads grants each request | Revoke then immediately call → refused |
| **Race between grant and membership end or department deactivation** | Row locks in §5.9 | Concurrency tests (proposed) |
| **Keycloak drift** (disabled state, email, MFA group) | Database authoritative; saga; failures audited; identity re-sync operation (BL-P5-01) | B-KC style tests |
| **Insider linking at provisioning retry** (BL-P5-03) | Proposed: on retry, link only when the Keycloak account's username and email also match ABHILEKH's; otherwise stay PENDING and audit | B-KC-07 extended |

---

## 9. API design

All routes sit under `/api/v1`, use the Phase 4/5 conventions (RFC 9457 problems, strict DTOs, `ParseUUIDPipe`, `If-Match` on PATCH, paging 1–100) and carry exactly one `@RequirePermission`.

| Method | Route | Permission (scope) | Notes |
|---|---|---|---|
| GET | `/me` | `self:read` | Fills `primaryDepartment`, `memberships`, `roles`, `capabilities` (`perm@deptId`). UI hint only |
| POST | `/auth/logout` | `self:logout` | Unchanged behaviour |
| GET | `/roles` | `reference:read` | The 8 roles with scope |
| GET | `/departments` | `department:read` | Scoped in SQL |
| POST | `/departments` | `department:create` | 409 `DEPARTMENT_CODE_TAKEN` / `DEPARTMENT_NAME_TAKEN` |
| GET | `/departments/{departmentId}` | `department:read` (in that department) | 404 if not visible |
| PATCH | `/departments/{departmentId}` | `department:update` | `name`, `description`; `code` immutable |
| POST | `/departments/{departmentId}/deactivate` | `department:deactivate` | `{ reason }`; 409 `ALREADY_INACTIVE` |
| POST | `/departments/{departmentId}/reactivate` | `department:deactivate` | `{ reason }`; 409 `ALREADY_ACTIVE` |
| GET | `/departments/{departmentId}/memberships` | `department.member:read` (in that department) | Filters `status`, `role`, `q` |
| POST | `/departments/{departmentId}/memberships` | `department.member:manage` (in that department) | `{ userId }`; re-join reactivates; D-5 rules; 409 `MEMBERSHIP_ALREADY_ACTIVE`, `DEPARTMENT_INACTIVE`, `USER_NOT_ACTIVE` |
| POST | `/departments/{departmentId}/memberships/{membershipId}/end` | `department.member:manage` (in that department) | `{ reason }`; membership must belong to that department, else 404; revokes that department's roles only |
| GET | `/users` | `user:read` | Scoped in SQL; DA sees users with an ACTIVE membership in an administered department |
| POST | `/users` | `user:provision` in `departmentId`, or `user:provision-platform` (D-10) | 201 ACTIVE / 202 PENDING |
| GET | `/users/{userId}` | `user:read` | D-18 response filtering |
| PATCH | `/users/{userId}` | `user:update` + P-14 | Email change pushed to Keycloak (saga); `primaryDepartmentId` must be an ACTIVE membership |
| POST | `/users/{userId}/deactivate` | `user:deactivate` + P-14 | Adds 409 `LAST_SUPER_ADMIN`, 403 `CROSS_DEPARTMENT_USER` |
| POST | `/users/{userId}/activate` | `user:activate` + P-14 | Roles are not restored |
| POST | `/users/{userId}/provisioning/retry` | `user:provision` in a department of the pending user, or SA | Phase 5 retry |
| POST | `/users/{userId}/credential-reset` | `user:update` + P-14 | BL-P5-12 endpoint. Without SMTP: a clear error (proposed 503 `CREDENTIAL_EMAIL_UNAVAILABLE`), audited FAILURE |
| POST | `/users/{userId}/identity-sync` **[new]** | `user:update` + P-14 | BL-P5-01: re-applies Keycloak enabled state (and MFA group if D-9); idempotent |
| GET | `/users/{userId}/role-assignments` | `user:read` | Active and historical; D-18 filtering |
| POST | `/users/{userId}/role-assignments` | per role class (§7.1) | `{ role, departmentId \| null }` |
| POST | `/users/{userId}/role-assignments/{assignmentId}/revoke` | same as grant | `{ reason }`; 409 `LAST_SUPER_ADMIN`, `ALREADY_REVOKED` |

**Changes to API_DESIGN that need approval:**

- **`POST /users`:** `departmentId` becomes optional **only** for `user:provision-platform` with platform roles only (D-10). `roles` may then be platform roles.
- **`DEPARTMENT_INACTIVE` is 409 everywhere** (D-17). API §4 currently says 422.
- New endpoint `identity-sync`.
- New error codes `CROSS_DEPARTMENT_USER`, `TARGET_IS_ADMINISTRATOR`, `USER_NOT_ACTIVE` (409 for grants and memberships), `CREDENTIAL_EMAIL_UNAVAILABLE`.
- `department.member:read` split from API §6's "`department.member:manage` or `user:read` scope".

---

## 10. Audit requirements

**Rules (PROPOSED for the new actions; the mechanism already exists):**

- Every successful change writes its audit row **in the same transaction** (`AuditService.record(tx)`).
- Every denial is written with outcome `DENIED` and a `reason_code` (`recordOutsideTransaction`). The action is the attempted action (e.g. `role.assign` DENIED).
- `department_id` is filled whenever a department is involved, so the trail can be searched by department.
- Metadata is allow-listed per action (Phase 5 mechanism). Values are never free-form objects and never secrets.
- Audit storage remains **append-only by grants and triggers, not cryptographically immutable** (AD-09).

| Action | Outcomes | Allow-listed metadata (proposed) | In AS §2.2? |
|---|---|---|---|
| `department.create` | S / D | `code`, `name` | yes |
| `department.update` | S / D | `changedFields`, `before`, `after` (name and description only) | yes |
| `department.deactivate` / `department.reactivate` | S / D | `reason` | yes |
| `department.membership_add` | S / D | `userId`, `rejoined` | yes |
| `department.membership_end` | S / D | `userId`, `reason`, `rolesRevoked` | yes |
| `role.assign` | S / D | `userId`, `role`, `departmentId`, `before`, `after` | yes |
| `role.revoke` | S / D | `userId`, `role`, `departmentId`, `reason`, `cause` (`MANUAL` / `MEMBERSHIP_ENDED` / `USER_DEACTIVATED`) | yes |
| `user.provision` (extended) | S / F / D | adds `departmentId`, `roles` | yes |
| `user.update` | S / D | `changedFields`, `emailChanged`, `idpSyncPending` | yes |
| `user.credential_reset` | S / F / D | `idpError` | yes |
| `user.idp_sync` **[new]** | S / F / D | `operation`, `idpError` | **no**, catalogue addition needed |
| `user.deactivate` / `user.activate` (extended) | S / D | adds `rolesRevoked` (if D-15) | yes |
| `system.bootstrap_super_admin` | S / F | `username` | yes (already allow-listed in code) |

---

## 11. Phase 5 dependencies and backlog

### 11.1 Phase 5 code that Phase 6 must change

**Kept unchanged:**
- `TokenVerifierService` and `JwtAuthGuard` (except BL-P5-02, if approved);
- `AuthSessionService.logout`;
- `KeycloakAdminClient` existing methods;
- `AuditService` mechanism;
- `DomainError` family and `ProblemExceptionFilter`;
- database roles and the Phase 5 migration.

| Phase 5 code | Change | Justification |
|---|---|---|
| `security/auth/actor.ts`, `actor-resolver.service.ts` | Same single query extended with active grants and memberships; Actor gains `platformRoles`, `departmentRoles`, `memberships` | AZ §2.4; needed for every permission decision |
| `security/auth/auth-session.service.ts`, `auth.controller.ts` | `/me` real fields; `@RequirePermission('self:read' / 'self:logout')` | API §3; deny-by-default |
| `security/auth/auth.module.ts` | Register `PermissionGuard` as the third global guard | AZ §9 |
| `platform/health/health.controller.ts`, `test/support/probe.module.ts` | Declarations (`@Public` stays on health; probe routes declared) | Route coverage |
| `modules/users/user-provisioning.service.ts` | `provision` takes department and roles in TX1; `deactivate` gains the last-SA check, the advisory lock and (D-15) role revocation; `activate` unchanged except P-14 at the API layer | API §4, AZ §6.2 rule 4 |
| `platform/identity-provider/*` | New port methods: `sendRequiredActionsEmail`, `updateEmail`, (D-9) `setGroupMembership`; existing methods untouched | API §4, BL-P5-01/12 |
| `cli/users.ts` | Optional `--department` and `--role`; new `bootstrap-super-admin` and `sync-idp` commands | D-7, BL-P5-01 |
| `security/audit/audit.service.ts` | Allow-list additions (§10) | RBAC-008 |
| B-AUTH-12 | Becomes T-AUTHZ-20 (checks `@Public` **or** `@RequirePermission`) | RBAC-007 |

**Every Phase 5 authentication behaviour stays the same,** including 401/403/503 codes, session handling and audit, unless BL-P5-02 or BL-P5-05 below is approved. The full B-AUTH and B-KC suites must stay green at every checkpoint.

### 11.2 Backlog items (PS §8)

| Item | Proposal | Status |
|---|---|---|
| BL-P5-01 No re-sync after failed Keycloak update | `identity-sync` endpoint and CLI `sync-idp`; list users whose latest `user.idp_sync_failed` has no later success, **derived from `audit_events`** (no change to the approved `users` table). Alternative: a persisted `idp_sync_pending` column, which would amend approved §4.2 | PROPOSED (D-12) |
| BL-P5-02 Tokens without `sid` | **Reject** access tokens without `sid` (401 `AUTH_TOKEN_INVALID`). Changes Phase 5 verifier behaviour. Today's Keycloak browser tokens always carry `sid`, so no current client is affected | PROPOSED; **changes Phase 5 behaviour** (D-12a) |
| BL-P5-03 Insider risk in retry linking | Phase 6: require username and email to match too when linking at retry. Phase 10: restrict realm admins, monitor admin events | PROPOSED (D-12b) |
| BL-P5-04 Throttling | — | DEFERRED, Phase 10 (PS) |
| BL-P5-05 Dead session-ownership check | Look the session up by `session_id` alone; a session owned by another user → 403 `SESSION_ENDED`, audited | PROPOSED; small Phase 5 change (D-12) |
| BL-P5-06 Dev data leftovers | — | DEFERRED, Phase 10 (PS) |
| BL-P5-07 Production IdP, key rotation | — | DEFERRED, Phase 10 (PS) |
| BL-P5-08 Real database outage | — | DEFERRED, Phase 10 (PS) |
| BL-P5-09 Keycloak outage against real Keycloak | Test during deactivate and activate | PROPOSED (D-12) |
| BL-P5-10 Concurrency | Two deactivations; plus the new last-SA races | PROPOSED (D-12) |
| BL-P5-11 Lifecycle edge cases, CLI | Tests | PROPOSED (D-12) |
| BL-P5-12 Production onboarding | Endpoint only (`credential-reset`, with `CONFIGURE_TOTP` if D-9); SMTP stays Phase 10 | PROPOSED (D-12) |
| BL-P5-13 T-INT-11 strictness | — | DEFERRED, Phase 10 (PS) |
| BL-P5-14 Tests leave users ACTIVE | Fixtures deactivate their users | PROPOSED (D-12) |

---

## 12. Implementation milestones (after approval)

| # | Milestone | Content | Depends on | Exit criteria |
|---|---|---|---|---|
| M0 | Record decisions | Update the documents in §15 to match the approved decisions | Approval | Docs reviewed by the product owner |
| M1 | Schema | `schema.prisma`; migration `…_departments_and_roles` (enums, 4 tables, `users.primary_department_id`, triggers, column grants, role seed); `database/src/index.ts` exports | M0 | T-DB green; drift clean; T-INT-11 table list updated |
| M2 | Authorization core | `security/authorization/`: `Role` (including `AUDITOR`, PLATFORM), permission catalogue with scope types (including `audit:read`, Q-15), `PERMISSION_MATRIX`, escalation rules, `CASE_ROLE_MATRIX` and eligibility function (D-11) | M0 | Unit tests for every cell, including `audit:read` held by `AUDITOR` only |
| M3 | Actor enrichment | Resolver, Actor, startup role check, `/me` | M1, M2 | B-AUTH and B-KC regression green |
| M4 | Permission guard | `PermissionGuard`, `@RequirePermission`, declarations on existing routes | M3 | **Checkpoint A:** T-AUTHZ-20 green; full Phase 5 regression green |
| M5 | Departments and memberships | Service, controller, `AdminPolicy` (department part), audit | M4 | T-DEPT-01…03 (department and membership parts) |
| M6 | Role assignments and bootstrap | `RoleAssignmentService`, last-SA lock, `bootstrap-super-admin` CLI | M5 | T-AUTHZ-13, 14; concurrency tests |
| M7 | Users HTTP API | Controller; provisioning with department and roles; PATCH; lifecycle with P-14; retry; credential reset; identity sync; BL-P5 items | M6 | T-USER-01/02; T-DEPT-03; BL-P5 tests |
| M8 | MFA group sync | Only if D-9 approved, with a separate realm-change approval and a realm apply script | M6 | B-KC MFA tests |
| M9 | Generated suite and docs | Persona fixture; persona × endpoint suite for Phase 6 routes; PS, TS, TRACEABILITY | M1–M8 | **Checkpoint B:** all suites green; Phase 6 review |

M1 and M2 are independent of each other and can be built in either order. Each milestone ends with typechecks and the relevant suites, run sequentially on the 16 GB development machine.

---

## 13. Testing strategy

### 13.1 Personas (fake issuer, synthetic data)

| Persona | Holds |
|---|---|
| SA1, SA2 | SUPER_ADMIN |
| AUD | AUDITOR |
| DA1 | DA in D1 |
| DA2 | DA in D2 |
| DA12 | DA in D1 and D2 |
| IO1 | IO in D1 |
| PO1 | PO in D1 |
| **MULTI** | IO in D1, FE in D2 (multi-membership, D-4) |
| FE2, PR3, CA4 | FE in D2, PR in D3, CA in D4 |
| NOROLE | ACTIVE, no memberships or roles |
| DEACT | DEACTIVATED |
| D3-INACTIVE-DA | DA in D3, after D3 is deactivated |

### 13.2 Tests per milestone

| Milestone | Tests |
|---|---|
| M1 database (as `abhilekh_app`, plus owner for triggers) | Code pattern and immutability; `lower(name)` unique; membership UQ allows several departments and rejects a duplicate pair; ended CHECKs; department role without membership → 23503 (composite FK); platform role with a department → 23514; same role in two departments → allowed; duplicate active grant → 23505; re-grant after revoke → allowed; revoke-once trigger (app and owner); column grants (cannot re-point membership, cannot change `role_code`); no DELETE on any new table; role seed equals 8 rows; primary department must be the user's own membership; drift and T-DB-04 clean |
| M2 unit | Every `PERMISSION_MATRIX` cell; **`audit:read` is held by `AUDITOR` and by no other role, in particular not `SUPER_ADMIN` or `DEPARTMENT_ADMIN` (Q-15)**; no admin role holds any case or document permission; department roles never hold `ALL`; escalation table (actor role × target roles × requested role); `CASE_ROLE_MATRIX` cells (AZ §7.1); eligibility pairings (Q-02); `hasInDepartment` never true for a department the actor has no role in |
| M3 | B-AUTH-01…13 and B-KC-01…10 regression; Actor excludes ended memberships and inactive departments; revoked role gone on the next request; startup refuses on role mismatch; T-AUTHZ-15 (forged token roles); BL-P5-02 and BL-P5-05 tests if approved |
| M4 | T-AUTHZ-20 route coverage; NOROLE → 403 on every admin route; undeclared probe route → denied; no Phase 6 route declares `audit:read` (the audit API is Phase 9) |
| M5 | T-DEPT-01 (create, update, duplicate 409, code immutable); T-DEPT-02 (add, end, roles revoked in **that** department only, other memberships untouched, primary cleared); T-DEPT-04 (deactivation keeps rows, blocks new memberships and grants, removes DA powers there); DA1 → D2 resources = 404; D-5 behaviour |
| M6 | T-AUTHZ-13 (DA1 grants DA; grants in D2; edits DA2 or SA; changes own roles → 403 each); T-AUTHZ-14 (last SA → 409; self → 403); concurrent mutual SA revoke and mutual SA deactivate → exactly one succeeds; bootstrap refused when an ACTIVE or PENDING SA exists; two concurrent bootstraps → one succeeds; T-USER-02 audit before and after |
| M7 | T-USER-01; T-DEPT-03; MULTI persona: DA1 can't update, deactivate or reset MULTI (403 `CROSS_DEPARTMENT_USER`), DA12 can; DA1 sees only D1 data of MULTI; T-AUTHZ-16 mass assignment; D-10; BL-P5-01 (identity sync), 09 (real Keycloak outage), 10, 11, 12 (error without SMTP), 14 |
| M8 | B-KC: granting SA, AUD or DA adds `mfa-required`; revoking the last such role removes it; OTP enforced at login |
| M9 | T-AUTHZ-01 generated persona × endpoint suite for every Phase 6 route; `total` matches visible rows per persona |

**Not in Phase 6** (need cases, documents or the audit API, §1.2): T-AUTHZ-02…07, 08 (case part), 10–12, 17–19, 21 (Phase 9), 22, 24–26. Their scheduling in TS and TRACEABILITY moves to Phases 7–8.

---

## 14. Decision register

### 14.1 D-1 … D-12

| # | Question | Recommendation | Status |
|---|---|---|---|
| **D-1** | Is the AZ §6.1 admin matrix already approved under Q-01? Its header says "PROPOSED — Q-01, Q-15"; AZ §12 and IR §8.1 record Q-01 ("matrices") as approved, and IR cites "AZ §6" | Confirm §6.1 as approved under Q-01, **then separately approve the ★ amendments in §7.1** (D-5, D-8, D-10, D-18) and the Auditor reads (D-2b). The `audit:read` row is already settled by Q-15 | **NEEDS CLARIFICATION** |
| **D-2** | Q-15: who reads audit records? | Only the platform-level `AUDITOR` role; SA and DA get no automatic audit reading; audit API deferred to Phase 9; Phase 6 defines the role and `audit:read` | **APPROVED (Q-15, product owner, 2026-12-06)** |
| **D-2b** | Besides audit records, may AUD read in Phase 6 **user identity fields** (`user:read`, platform-wide) and **department names and codes** (`department:read`), as AZ §6.1 shows? Q-15 doesn't cover these. They let an auditor resolve names in audit filters | Yes, read-only, identity fields and names only; no memberships, roles or profile details beyond identity | **PROPOSED** (part of the §6.1 matrix, see D-1) |
| **D-3** | Do existing case members keep **read** access to a deactivated department's cases? AZ §6.3 (eligibility requires an ACTIVE department) conflicts with DB §4.4 and T-AUTHZ-08 (members keep reading) | Reads continue for existing case members; new work, uploads and administration stop. Amend AZ §6.3. **Doesn't block Phase 6**: the Actor carries both statuses; must be decided before Phase 7 | **NEEDS CLARIFICATION** (document conflict) |
| **D-4** | Q-17: multiple ACTIVE memberships | Allowed, with the principles in P-8 | **APPROVED (product owner, 2026-12-06)** |
| **D-5** | May a DA add to their department a user who belongs to other departments? | A DA may add only users already within their scope: users with an ACTIVE membership in another department **that the same DA administers**, or users they provision. Adding someone from outside their scope (including users with no membership) needs an SA. Reason: otherwise a DA could browse or pull in any user in the platform | **PROPOSED** |
| **D-6** | Is membership join and leave history in `audit_events` enough? | Yes (IR §7 finding D-03 already lists it as "Accepted"); plus the new `created_at` column for the first join | **PROPOSED** |
| **D-7** | How is the first Super Admin created? | Separate CLI `bootstrap-super-admin` (BE and INFRASTRUCTURE_DESIGN naming), new user only, refused while any ACTIVE or PENDING user holds an active SA grant, advisory lock, `granted_by` NULL, audited. No HTTP route | **PROPOSED** |
| **D-8** | May a DA deactivate the whole account of a user who also belongs to another department? | No. P-14: account-wide actions (deactivate, activate, profile and email, credential reset, identity sync) need authority over all the target's ACTIVE departments; otherwise an SA. Ending the membership in the DA's own department is always available | **PROPOSED** (amends §6.1) |
| **D-9** | Keep `mfa-required` in sync and add the conditional OTP flow in Phase 6? | Yes, as milestone M8, after a **separate** realm-change approval. Must be verified against Keycloak 26.8.2 first: AZ §2.1 assumes a group-based condition, while Keycloak's conditional authenticators are role-, attribute- or credential-based to my knowledge, so the group may need a role mapping. The realm import runs only on first start, so a realm-apply script (like `apply-user-profile.mjs`) is needed. If declined: DEFERRED to Phase 10 | **PROPOSED** (or DEFERRED) |
| **D-10** | May an SA provision platform-only users (AUD, SA) with no department? API §4 requires `departmentId` | Allow, only for SA, only when every requested role is a platform role (`user:provision-platform`) | **PROPOSED** (amends API §4) |
| **D-11** | What are "case-level authorization foundations" in Phase 6? | Pure code only: `CASE_ROLE_MATRIX` (AZ §7.1, approved) and the eligibility function (AZ §6.3, approved), unit-tested. No case tables or routes. Case-dependent tests move to Phase 7 | **PROPOSED** |
| **D-12** | Which Phase 5 backlog items go into Phase 6? | BL-P5-01, 05, 09, 10, 11, 12 (endpoint), 14; **D-12a** BL-P5-02: reject tokens without `sid` (changes Phase 5 behaviour); **D-12b** BL-P5-03: username and email match on retry. 04, 06, 07, 08, 13 stay in Phase 10 | **PROPOSED**; 04, 06, 07, 08, 13 **DEFERRED** (as already targeted in PS) |

### 14.2 New decisions found while consolidating

| # | Question | Recommendation | Status |
|---|---|---|---|
| **D-13** | Approve DB §4.4–4.7 for implementation, with this proposal's changes: `departments.status_reason`; membership `created_at` and end-reason CHECK; revoke CHECK change for SYSTEM revocations; revoke-once trigger; column-level UPDATE grants; role seed in the migration | Approve as written in §5 | **PROPOSED** (the DB design gate: no migration without it) |
| **D-14** | Keep `users.primary_department_id`, as a display default only, with the composite FK? | Keep (§3.4) | **PROPOSED** |
| **D-15** | Does account deactivation revoke the user's role assignments? AZ §3 says deactivation is "status + reason + audit", but also that on reactivation "role assignments are **not** restored, because revoked rows stay revoked", which only makes sense if deactivation revoked them | Yes: revoke all active grants with cause `USER_DEACTIVATED` (memberships kept). Least privilege: a reactivated account comes back with no powers until re-granted | **NEEDS CLARIFICATION** (document ambiguity) |
| **D-16** | Is category management (`category:manage`, DOC-009 mapped "P6, P8") in Phase 6? | DEFER: case categories with Phase 7 (they need `cases`), document categories with Phase 8 (IMPLEMENTATION_PLAN §10). Phase 6 only defines the permission constant | **PROPOSED** deferral |
| **D-17** | `DEPARTMENT_INACTIVE`: 409 (API §6) or 422 (API §4)? | 409 everywhere: it is a state conflict, not invalid input | **PROPOSED** |
| **D-18** | When a DA views a user who is also in other departments, what do they see? | Identity fields plus memberships and roles in the DA's own departments only; other departments are not disclosed | **PROPOSED** |
| **D-19** | Record that Phase 5's "user profile management" and "user administration APIs" tasks (IMPLEMENTATION_PLAN §7) were delivered as services and CLI in Phase 5, with the HTTP API moved to Phase 6 | Record in PS and the plan | **PROPOSED** (documentation only) |

### 14.3 Previously approved decisions, unchanged by this proposal

- **Q-01** (matrices, with clarifications);
- **Q-02** (individual cross-department pairings);
- **Q-03** (court grants);
- **Q-04** (case lifecycle);
- **Q-15** (only `AUDITOR` reads audit records; API in Phase 9), approved 2026-12-06;
- **Q-16** (credential setup);
- **Q-27** (self-service);
- **D-4** (multiple memberships), approved 2026-12-06.

The only proposals touching an approved decision are the ★ amendments to the §6.1 matrix, *if* D-1 confirms §6.1 as part of Q-01. They are listed for explicit approval and are not applied.

---

## 15. Documents to update after approval

Nothing below has been changed. Each update is made only after approval, in milestone M0.

| Document | Updates |
|---|---|
| AUTHORIZATION_DESIGN | Status line and §12: **Q-15 approved** (2026-12-06) and Q-17/D-4 approved; §5 roles table (`AUDITOR` reads audit records, SA and DA do not); §6.1 `audit:read` row recorded as approved, status of the rest and ★ amendments (D-1, D-2b, D-5, D-8, D-10, D-18); §2.1 MFA row (D-9); §2.4 Actor shape and the per-department evaluation (P-13); §3 deactivation and role revocation (D-15); §6.2 rules 3, 6–9; §6.3 inactive-department reads (D-3); §9 guard mechanics and scope types |
| DATABASE_DESIGN | Status block (approve §4.4–4.7, `primary_department_id`); §4.6 seed note "`AUDITOR` (PLATFORM, Q-15)" updated to approved, seed in migration, SELECT-only grant; §4.2 primary department wording; §4.4 `status_reason`, index; §4.5 `created_at`, CHECK, column grants, multi-membership note (Q-17 resolved); §4.7 revoke CHECK change, revoke-once trigger, column grants; §5 integrity rules |
| API_DESIGN | §3 `/me`; §4 `POST /users` (D-10), `DEPARTMENT_INACTIVE` 409 (D-17), `identity-sync`, new error codes; §6 `department.member:read`, D-5 rule on adding members |
| BACKEND_DESIGN | §2/§4 module layout (`security/authorization`, `modules/departments`); §9 advisory lock for SA-reducing operations; bootstrap CLI name |
| AUDIT_AND_SECURITY_DESIGN | Audit-read rule: reader is `AUDITOR` only, SA and DA excluded (Q-15); §2.2 add `user.idp_sync`; metadata allow-lists (§10) |
| TESTING_STRATEGY | Phase 6 tests in §13; move case-dependent T-AUTHZ tests to Phases 7–8; personas |
| TRACEABILITY_MATRIX | DEPT-005 tests split P6 and P7; DOC-009 (D-16); AUTH-009 phase (D-9); RBAC rows' tests; AUD-008 row: `AUDITOR`-only reading (Q-15), role and permission defined in P6, API in P9 |
| IMPLEMENTATION_READINESS | §8: move **Q-15** and Q-17 from Open (§8.2) to Resolved, with the 2026-12-06 decisions |
| IMPLEMENTATION_PLAN | §8 Phase 6: "define the `AUDITOR` platform role and the audit-reading permission" (Q-15); §11 Phase 9: audit-reading API restricted to `AUDITOR`; §7/§8 note on the user-admin API move (D-19) |
| SYSTEM_ARCHITECTURE | No change expected |
| INFRASTRUCTURE_DESIGN, `infra/README.md` | Bootstrap command name; realm-change procedure (D-9) |
| `docs/PROJECT_STATUS.md` | Phase 6 status; backlog targets (D-12); D-19 note |
| `backend/README.md` | Users CLI (department and role options, bootstrap, sync) |

---

## 16. Readiness

- **Approved for Phase 6 design:** D-4 (multiple memberships) and D-2 / **Q-15** (only `AUDITOR` reads audit records; API in Phase 9), both on 2026-12-06. Unchanged and preserved: Q-01, Q-02, Q-03, Q-04, Q-16, Q-27.
- **Needing approval before coding:**
  - **NEEDS CLARIFICATION:** D-1, D-3, D-15;
  - **PROPOSED:** D-2b, D-5, D-6, D-7, D-8, D-9, D-10, D-11, D-12 (including D-12a and D-12b), D-13, D-14, D-16, D-17, D-18, D-19.
- **Ready for implementation:** **not yet.** Implementation can start at M1 once at least these are settled:
  - D-13 (schema);
  - D-14 (primary department);
  - D-1 (matrix status);
  - D-2b (Auditor's identity-level reads);
  - D-5, D-8, D-18 (DA boundaries);
  - D-15 (deactivation and roles).

  D-3 can wait until before Phase 7. D-9 can be decided at M8.
