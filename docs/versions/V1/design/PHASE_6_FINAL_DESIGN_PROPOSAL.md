# ABHILEKH V1 — Phase 6 Final Design Proposal: Department and Authorization Management

**Status: PROPOSED. Not approved as a whole. Nothing in this document is implemented.** It consolidates the Phase 6 readiness assessment, the earlier D-1…D-12 proposal and the product owner's decisions of 2026-12-06, all recorded here as APPROVED:

- **D-4:** multiple memberships;
- **Q-15:** audit read access;
- **D-1:** administrative permission matrix;
- **D-13:** database model, **approved with conditions**;
- **D-14:** primary department;
- **D-2b, D-3, D-5, D-6, D-8, D-10, D-11, D-15:** approved; **D-9:** approved to defer (§0);
- **D-16, D-17, D-18, D-20, D-5a, D-8a:** approved; **D-19:** approved with a scope condition; **D-21:** deferred (§0b);
- **D-7 (with D-7a, D-7b, D-7c), D-12, D-12a, D-12b, P-14** and the **Q-15 clarification for BL-P5-01:** approved 2026-12-07 (§0c).
- **The remaining Phase 6 design rules R-1…R-12** (scope §1.1, P-12, P-13, P-15 and §10, §3.6, §4.3, rules 1, 2, 3, 4, 6, 8, 9): approved 2026-12-07 (§0d). **R-13** (ending memberships and revoking roles of `PENDING_PROVISIONING` users): **deferred under D-21** (§0d.2).

- **Phase 6 test isolation design (Option B, revision 2):** approved 2026-12-07, in [PHASE_6_TEST_ISOLATION_DESIGN.md](PHASE_6_TEST_ISOLATION_DESIGN.md). Design only; nothing is created.
- **R-11a** (no administrative addition of memberships or roles for `PENDING_PROVISIONING` users): approved 2026-12-07 (§0d.3).
- **Implementation plan (C13-12): APPROVED 2026-12-07, subject to the boundaries in §0e.** Work proceeds one milestone at a time, starting with M0, with a review stop after each.

- **M0b schema and migration design (revision 2):** approved 2026-12-07, in [PHASE_6_M0B_SCHEMA_DESIGN.md](PHASE_6_M0B_SCHEMA_DESIGN.md). It doesn't authorize implementation or migrations.

It is meant for review before any code, schema or migration is written.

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

The other project documents recorded Q-15 as open (IR §8.2, AZ §12); milestone M0 (§15) updated them to record it as resolved. This decision is applied throughout this proposal: §2.1 P-17, §4.1, §4.3, §5.4, §7.1, §8, §12, §13, §14 and §15.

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

The approval covers the matrix as defined by Q-01 (AZ §6.1). The later approvals of D-2b, D-5, D-8 and D-10 (§0), and of D-5a, D-8a, D-18 and D-20 (§0b), settle those amendments. P-14 (for the remaining account-wide actions) was **APPROVED on 2026-12-07** (§0c.6). The C-1 conflict is resolved by D-2b.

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
| C13-6 | Preserve membership and role-assignment history | Role history: revoked rows kept, revoke-once trigger. Membership history: **a separate append-only `department_membership_history` table** (D-6, APPROVED; §5.5a), plus `audit_events` |
| C13-7 | Protect historical data with appropriate foreign keys and restrictive deletion | Every FK `ON DELETE RESTRICT ON UPDATE RESTRICT`; no DELETE grant to `abhilekh_app` |
| C13-8 | Audit all administrative changes | §10; same-transaction audit |
| C13-9 | Use transactions for membership and role changes | §5.9 |
| C13-10 | Preserve all existing Phase 5 database security protections | §5.6; the approved `users`/`auth_sessions` objects and the `audit_events` protections are unchanged |
| C13-11 | **Before implementation:** provide the final Prisma schema, relationships, indexes, constraints and migration design for review | Milestone **M0b** (§12): **met**, the M0b design was approved 2026-12-07 |
| C13-12 | **Approval of the conceptual model does not authorize executing migrations** without explicit implementation approval | No migration is created or run until the implementation plan is approved. **The corrected plan (§12) was APPROVED on 2026-12-07, with boundaries (§0e).** Its approval authorizes migration testing only on the isolated test server (`abhilekh_phase6_migration_test`, §12.1, Option B); first start and resets of the test stack, the development database, production and destructive operations each need separate explicit approval or are not authorized |

The detailed additions marked **[new]** in §5 (for example the revoke CHECK change, the revoke-once trigger, column-level UPDATE grants and seeding roles in the migration) were part of the M0b review and are **approved with M0b** (2026-12-07), in the form M0b gives them.

### D-14: primary department (APPROVED by the product owner, 2026-12-06)

`users.primary_department_id` is kept as an **optional default or display preference**. It must:

- reference one of the user's actual department memberships;
- never be used for authorization;
- never restrict multiple department memberships;
- be cleared when the corresponding membership ends;
- be changeable to another **ACTIVE** membership after validation.

Who may change it: D-20 (APPROVED, §0b): the user for themselves; a Super Admin administratively; never a Department Admin for another user.

## 0. Decisions of 2026-12-06 (second set), as approved by the product owner

The rules below are recorded as given. Where a rule needs an interpretation to be implemented, the interpretation is labelled and listed separately in §14.3 for confirmation. The interpretations are not part of the approval.

The instruction ended mid-sentence after D-15 ("Ensure the design handles this"). §0.9 shows how the design handles D-15. If more was intended, it needs to be restated.

### 0.1 D-2b: Auditor access (APPROVED)

- Only users with the platform-level `AUDITOR` role may read audit records.
- Auditors must not receive general department-directory or user-directory access merely because they can read audit events.
- Information contained within an authorized audit record may be displayed as part of that record.
- The audit-reading API implementation remains deferred to Phase 9.

**Effect on this design:** `AUDITOR` holds `audit:read` (plus the self-service permissions) and nothing else. The AZ §6.1 cells giving AUD `department:read` and `user:read` are removed (§7.1). In Phase 9, an audit record may show what it already contains (for example `actor_username`, `department_id`). Whether the audit API may resolve a `department_id` in a record to its department name is a Phase 9 detail (C-8).

### 0.2 D-3: deactivated department (APPROVED)

- Existing individually authorized case members retain **read-only** access to their existing cases when a department becomes inactive.
- No new case assignments, uploads, versions or modifications may be performed through the inactive department.
- Do not grant department-wide case access.

**Effect on this design:**
- Phase 6 has no cases. The Actor keeps the roles held through ACTIVE memberships in INACTIVE departments as a separate **read-only eligibility set** (§6.2). That set is never used for administration, and from Phase 7 only for read eligibility.
- AZ §6.3 is amended in M0.
- The Phase 7 detail of cases *owned* by an inactive department but worked on by members from active departments is C-9.

### 0.3 D-5: cross-department membership (APPROVED)

- Only `SUPER_ADMIN` may create the first membership connecting a user to another department.
- `DEPARTMENT_ADMIN` may manage users and memberships within their authorized department, subject to the approved provisioning and membership rules.

**Effect on this design:**
- A DA creates memberships only by **provisioning a new user into their own department** (the user's first membership).
- Adding an existing user to the DA's department is SA-only, even if the DA also administers the user's other department.
- Re-joining (reinstating an ENDED membership) is **SA-only** (D-5a, APPROVED, §0b).

### 0.4 D-6: membership history (APPROVED)

- Use a **separate append-only membership history table.**
- The current membership record represents current state.
- The history table preserves membership creation, role changes, termination and other relevant lifecycle events.
- Do not rely exclusively on the current membership row to preserve history.
- Present the proposed table structure, relationships and write restrictions in M0b.

**Effect on this design:** a new table `department_membership_history` (outline in §5.5a; full design in M0b). It is written in the same transaction as every membership and department-role change, next to the audit row.

### 0.5 D-8: account deactivation authority (APPROVED)

- Only `SUPER_ADMIN` may deactivate an entire user account.
- `DEPARTMENT_ADMIN` may end a user's membership in their own authorized department, with a mandatory reason.
- Ending one department membership must not deactivate the account or affect other department memberships.

**Effect on this design:**
- `user:deactivate` becomes SA-only (§7.1).
- Account **reactivation** is **SA-only** (D-8a, APPROVED, §0b).

### 0.6 D-9: MFA synchronisation (APPROVED TO DEFER)

- Do not implement MFA synchronisation in Phase 6.
- Record it as a **separate security milestone.**

**Effect on this design:**
- Recorded as security milestone **SEC-MFA** (§12.5), outside Phase 6.
- No Keycloak realm change is made in Phase 6.
- The BL-P5-12 credential-reset email in Phase 6 requests `UPDATE_PASSWORD` only; `CONFIGURE_TOTP` joins SEC-MFA.

### 0.7 D-10: platform-only users (APPROVED)

- `SUPER_ADMIN` may provision platform-only users without requiring a department membership.
- Their access remains limited to their explicitly assigned platform-level permissions.

### 0.8 D-11: case authorization foundations (APPROVED)

- Phase 6 may implement reusable authorization foundations needed for future case-level access control.
- Actual case tables and case-management functionality remain in Phase 7.

**Effect on this design:** Phase 6 adds:
- `CASE_ROLE_MATRIX`;
- the eligibility function (including D-3's read-only rule);
- the policy interfaces (`Allow` / `NotVisible` / `Forbidden`);

all with unit tests. There are no case tables or routes.

### 0.9 D-15: account deactivation and role assignments (APPROVED)

- When an account is deactivated, **all its active department memberships and role assignments must be revoked or deactivated.**
- Preserve historical records.
- Reactivation must not automatically restore previous permissions. Explicit reassignment is required.

**How the design handles it** (§5.9, "Deactivate user"). One database transaction, SA only (D-8):

1. Take the super-admin advisory lock if the target holds an active `SUPER_ADMIN` grant, and refuse with 409 `LAST_SUPER_ADMIN` if it is the last one.
2. Lock the user row.
3. Set status `DEACTIVATED` with the reason.
4. End every open `auth_sessions` row (Phase 5).
5. End **every** ACTIVE membership (`end_reason` "Account deactivated: <reason>", cause `USER_DEACTIVATED`).
6. Revoke **every** active role assignment, platform roles included (`revoke_reason` cause `USER_DEACTIVATED`).
7. Clear `primary_department_id`.
8. Write one history row per ended membership and per revoked department role.
9. Write audit rows: `user.deactivate` with counts, plus one `department.membership_end` and one `role.revoke` per item.

Then, outside the transaction, the Phase 5 Keycloak step (disable and log out; three attempts; `user.idp_sync_failed` on failure).

- **Nothing is deleted.** Ended memberships, revoked grants, history rows and audit rows all remain.
- **Reactivation** (SA only, D-8a) sets the status back to `ACTIVE` and nothing else. It does **not** restore ended memberships, revoked roles or the previous primary department (verified in §0b.9). The user holds no permissions until an SA explicitly reinstates memberships (D-5a) and grants roles.
- Case membership rows (Phase 7) are not touched. They grant nothing while the eligibility conditions fail (AZ §6.3).
- **Deactivating a PENDING_PROVISIONING user** stays as Phase 5 has it (refused with `NOT_ACTIVE`): **D-21 is DEFERRED** (§0b.8).

## 0b. Decisions of 2026-12-06 (third set), as recorded by the product owner

The product owner stated that D-16 to D-20 had already been approved and instructed that they are not to be reopened. This document previously listed them as PROPOSED or NEEDS CLARIFICATION; they are corrected below as given. D-5a, D-8a and D-21 are new decisions.

### 0b.1 D-16: category management (APPROVED)

- Category management is **deferred outside Phase 6 unless a documented dependency exists.**

**Effect:** no Phase 6 dependency on categories was found, so Phase 6 adds no category table, route or service. The `category:manage` permission is **not** added to the Phase 6 catalogue; it is introduced with the phase that needs it (case categories in Phase 7, document categories in Phase 8).

### 0b.2 D-17: inactive department (APPROVED)

- **HTTP 409 Conflict with `DEPARTMENT_INACTIVE`.**

**Effect:** 409 everywhere, including the API §4 places that said 422 (amended in M0).

### 0b.3 D-18: Department Admin visibility (APPROVED)

- **Department Admin visibility is limited to authorized departments.**

**Effect:** a DA viewing a user sees identity fields plus memberships and roles in the DA's own departments only; other departments are not disclosed (§7.1, §7.3, §9).

### 0b.4 D-19: user-administration APIs (APPROVED WITH SCOPE CONDITION)

- **Include user-administration APIs where required by the official implementation plan, enforcing the approved authorization boundaries.**

**Effect:** the Users HTTP API (§9) is in Phase 6 only to the extent IMPLEMENTATION_PLAN requires it, and every route enforces D-1, D-2b, D-5, D-5a, D-8, D-8a, D-10, D-18 and D-20. A route not traceable to the plan is not added. M0 checks each route in §9 against the plan.

### 0b.5 D-20: primary department changes (APPROVED)

- **Users can change their own primary department.**
- **A Super Admin may manage it administratively.**
- **A Department Admin cannot change another user's preference.**

**Effect:**
- `PATCH /me` `{ primaryDepartmentId }` for the user (not a self-modification of roles, status or memberships, so rule 1 doesn't apply).
- `PATCH /users/{id}` accepts `primaryDepartmentId` **only from an SA**. From a DA it is refused with 403 `PERMISSION_DENIED`, even when the DA administers every department of the target.
- In every case the value must be one of the user's own ACTIVE memberships (D-14).

### 0b.6 D-5a: reinstating an ended membership (APPROVED)

- **Super Admin-only reinstatement of an ended membership, consistent with D-5.**

**Effect:** reinstatement uses the same SA-only permission as adding an existing user (`department.member:add-existing`). A DA never reinstates, even in their own department.

### 0b.7 D-8a: account reactivation (APPROVED)

- **Super Admin-only account reactivation.**

**Effect:** `user:activate` is PLATFORM-scoped and held by SA only. Reactivation restores nothing (D-15, §0b.9).

### 0b.8 D-21: deactivating PENDING_PROVISIONING users (DEFERRED)

- **Deferred pending review of the Phase 5 provisioning workflow. Phase 5 code and behaviour are not changed.**

**Effect:**
- `POST /users/{id}/deactivate` on a PENDING user keeps the Phase 5 answer (409 `NOT_ACTIVE`). The D-15 cascade runs only for ACTIVE users.
- A PENDING user may hold memberships and roles written by provisioning TX1. These grant nothing while the user is PENDING, because the Phase 5 `ActorGuard` admits only ACTIVE users.
- Residual gap, recorded for the deferred review: an abandoned PENDING user keeps those rows until provisioning is retried. **Ending those memberships or revoking those roles individually is also deferred under D-21 (R-13, §0d.2):** Phase 6 returns 409 `NOT_ACTIVE` for them, as Phase 5 does for deactivation.

### 0b.9 D-15 verification: reactivation restores nothing

The rule: account reactivation must not automatically restore ended memberships, revoked roles or the previous primary department.

| Item | At deactivation | At reactivation | What prevents automatic restoration |
|---|---|---|---|
| Memberships | Every ACTIVE row → ENDED (`USER_DEACTIVATED`), history row written | Untouched: rows stay ENDED | The reactivation transaction writes only `users.status` and audit. Reinstatement is a separate, explicit SA action (D-5a) with its own history and audit rows |
| Role assignments | Every active row → revoked (`USER_DEACTIVATED`) | Untouched | **Database:** the revoke-once trigger rejects any update to a revoked row, so a revoked grant can't be revived by anyone; a new grant is always a new row with a new `granted_at`/`granted_by` |
| Primary department | Cleared to NULL | Stays NULL | The reactivation transaction doesn't write it. The previous value is not stored on the user row (only in audit and history), so nothing can copy it back. **Database:** M0b proposes a deferred constraint trigger so that `primary_department_id` can only reference an **ACTIVE** membership (the composite FK alone accepts an ENDED one) |
| Sessions | Ended | Not restored | Phase 5: the user must log in again |
| Keycloak account | Disabled, logged out | Enabled | Phase 5 saga; Keycloak holds no roles that ABHILEKH trusts |

**Tests** (M0b §12 and §13 here): after reactivation the user has zero ACTIVE memberships, zero active grants and a NULL primary department; every ended/revoked row is byte-for-byte unchanged; an attempt to update a revoked grant fails at the database; an attempt to point the primary department at an ENDED membership fails at the database.

---

## 0c. Product-owner decisions of 2026-12-07 (third set)

Recorded as given by the product owner. None of them changes an earlier approved decision. **They didn't authorize implementation;** C13-12 (the implementation plan) was approved separately afterwards (§0e).

### 0c.1 D-7: Super Admin bootstrap (APPROVED)

- **The CLI-only bootstrap mechanism is approved.** The first Super Admin is created only by the server-side command `npm run users -- bootstrap-super-admin`. **No public HTTP endpoint is permitted.** It runs under the Super Admin advisory lock (M0b §9.4), as actor `SYSTEM`, with `granted_by` NULL, and is audited (`system.bootstrap_super_admin` SUCCESS or DENIED, plus the provisioning and `role.assign` rows). It never handles passwords. Full design: M0b §16.
- **D-7a (APPROVED):** bootstrap may create **only a new user**. It must refuse an existing username or email.
- **D-7b (APPROVED):** bootstrap must be refused if an **ACTIVE or PENDING_PROVISIONING** Super Admin already exists.
- **D-7c (APPROVED):** bootstrap may be used for **break-glass recovery if no Super Admin exists**, subject to the documented administrative controls (server shell access and the server's secrets), the advisory lock and audit logging.
- **Recorded limitation:** MFA is deferred under D-9, so **the initial Super Admin uses password-only authentication** until the separate MFA milestone (SEC-MFA, §12.5) is implemented.

### 0c.2 D-12: Phase 5 backlog allocation (APPROVED)

- **Brought into Phase 6:** BL-P5-01, BL-P5-05, BL-P5-09, BL-P5-10, BL-P5-11, BL-P5-12 (**endpoint only, with `UPDATE_PASSWORD` only**) and BL-P5-14.
- **Kept in Phase 10:** BL-P5-04, BL-P5-06, BL-P5-07, BL-P5-08 and BL-P5-13.

### 0c.3 D-12a: missing session ID (APPROVED)

- **Access tokens without a `sid` claim must be rejected with HTTP 401 and error code `AUTH_TOKEN_INVALID`.** This changes Phase 5 token verification (BL-P5-02).
- The relevant token-verification tests and documentation are to be updated. Under this task's restrictions, that happens during implementation (milestone M3, §13.2) and in M0 (§15). Nothing is changed yet.

### 0c.4 D-12b: provisioning-retry identity matching (APPROVED)

- **Provisioning retry may link an existing Keycloak account only when both its username and email match ABHILEKH's existing user record.**
- **Otherwise the account remains PENDING_PROVISIONING and the mismatch is audited.** This changes Phase 5 retry linking (BL-P5-03).

### 0c.5 Q-15 clarification: internal audit-record use by BL-P5-01 (APPROVED)

- **BL-P5-01 may read audit records internally** to identify users who need identity re-synchronization (§11.2).
- **This grants no user, and no Department Admin, permission to read audit records.**
- **Only users holding the platform-level `AUDITOR` role may read audit records through authorized application functionality. Super Admins and Department Admins do not automatically receive audit-reading permission.** This restates Q-15 and P-17 unchanged.

**Effect:** the internal read is a service-level query with no route, no `audit:read` check and no output of audit content to the caller beyond the list of affected users the identity-sync function needs. It stays inside the module that owns identity sync.

### 0c.6 P-14: Department Admin account-wide actions (APPROVED)

A Department Admin may **update a user's profile or email, reset credentials, re-sync identity or retry provisioning** only when:
- the target user has **at least one ACTIVE membership**; and
- **every** ACTIVE membership of the target user belongs to a department where the acting Department Admin holds `DEPARTMENT_ADMIN`.

Otherwise only a Super Admin may perform the operation, and **a Department Admin receives HTTP 403 with `CROSS_DEPARTMENT_USER`**. **Rule 3** (the target holds no admin role anywhere) **and D-20** (a DA never changes another user's primary department) **remain in force.**

**Effect:** the provisioning-retry rule in §9 is replaced by this stricter rule; the earlier weaker rule ("`user:provision` in a department of the pending user") is withdrawn. A platform-only PENDING user (no membership) can be retried only by an SA.

---

## 0d. Product-owner decisions of 2026-12-07 (fourth set): remaining design rules

Recorded as given by the product owner, after a rule-by-rule review: "Approve the 12 design rules as recommended. For the 13th rule concerning operations on `PENDING_PROVISIONING` users, defer it under D-21. Do not change Phase 5 behaviour; operations on pending users should continue to return `409 NOT_ACTIVE`."

**This approval covers the design rules only.** It doesn't authorize implementation, migrations, database changes, Docker operations, commits or pushes. (C13-12 was approved separately afterwards, §0e.)

### 0d.1 Approved rules (APPROVED, 2026-12-07)

The labels R-1…R-13 number the rule review only. They are not M0b's refinements R-1…R-9 (cited as "M0b R-n") or the isolation design's risks R-1…R-5.

| # | Rule | Where | Recorded with it |
|---|---|---|---|
| R-1 | Phase 6 scope | §1.1 | — |
| R-2 | P-12: deny by default | §2.2 | — |
| R-3 | P-13 and rule 6: every department-scoped permission is evaluated against one named department | §2.2, §7.2 | — |
| R-4 | P-15 and the §10 audit rules | §2.2, §10 | Accepted risk: a signed-in user can generate many DENIED rows until request rate limiting arrives in Phase 10 (BL-P5-04). Each row names the user |
| R-5 | Department deactivation effects (four rows) | §3.6 | Reactivating a department restores its admins' powers, by design (a suspension, not a removal); only an SA reactivates, with a reason. The optional "count of grants effective again" in the `department.reactivate` audit row was **not** approved and is not added |
| R-6 | Phase 6 permission catalogue | §4.3 | — |
| R-7 | Rule 1: no self-modification of roles, status or memberships | §7.2 | — |
| R-8 | Rule 2: what a DA may grant | §7.2 | — |
| R-9 | Rule 3: protected administrators (`TARGET_IS_ADMINISTRATOR`) | §7.2 | Accepted: the error reveals that the target holds an admin role somewhere, as P-14's `CROSS_DEPARTMENT_USER` does |
| R-10 | Rule 4: only an SA creates admins; the last active SA is protected | §7.2 | The advisory lock is the M0b §9.4 protocol (approved with M0b) |
| R-11 | Rule 8: grant and membership preconditions | §7.2 | Extended by R-11a (§0d.3): a PENDING target → 409 `NOT_ACTIVE` |
| R-12 | Rule 9: actor identity only from the token | §7.2 | — |

### 0d.2 R-13 DEFERRED under D-21

- **Ending memberships and revoking role assignments of a `PENDING_PROVISIONING` user is deferred with D-21** (pending review of the Phase 5 provisioning workflow).
- **Phase 5 behaviour is not changed.** In Phase 6, `POST /departments/{departmentId}/memberships/{membershipId}/end` and `POST /users/{userId}/role-assignments/{assignmentId}/revoke` on a `PENDING_PROVISIONING` target return **409 `NOT_ACTIVE`**, like `POST /users/{userId}/deactivate` (§0b.8). Nothing is changed and the refusal is audited DENIED.
- The residual gap recorded in §0b.8 stays open for the D-21 review: an abandoned PENDING user keeps the rows written by provisioning until provisioning is retried. They grant nothing while the user is PENDING (`ActorGuard` admits only ACTIVE users).

### 0d.3 R-11a: no administrative additions for PENDING users (APPROVED, 2026-12-07)

**The question.** Rule 8 refuses grants and memberships only for **DEACTIVATED** users. Read literally, it let an administrator add a membership or grant a role to a `PENDING_PROVISIONING` user over HTTP, while §0d.2 refuses to end or revoke them.

**The decision, recorded as given by the product owner:**
- "Administrative HTTP/API operations must not add memberships or grant roles to a user whose status is `PENDING_PROVISIONING`. They must return HTTP `409 NOT_ACTIVE`, make no state changes, and record the refused operation in the audit log."
- "This restriction does not prohibit explicitly authorised internal provisioning and Super Admin bootstrap workflows from performing the minimum operations necessary to complete their defined processes. These exceptions must be narrowly scoped, separately tested, and must not create a general bypass for administrative APIs."

**Effect:**

| Operation on a `PENDING_PROVISIONING` target | Result |
|---|---|
| `POST /departments/{departmentId}/memberships` (add existing user, or reinstate) | 409 `NOT_ACTIVE`, nothing changed, audited `department.membership_add` DENIED (`NOT_ACTIVE`) |
| `POST /users/{userId}/role-assignments` (any role class) | 409 `NOT_ACTIVE`, nothing changed, audited `role.assign` DENIED (`NOT_ACTIVE`) |
| Ending a membership, revoking a role, deactivating | 409 `NOT_ACTIVE` (deferred under D-21, §0d.2, §0b.8) |
| A DEACTIVATED target of an addition | 409 `USER_NOT_ACTIVE`, unchanged (rule 8) |

**The two permitted exceptions (narrow):**
1. **Provisioning TX1** (`POST /users`, the Users CLI `provision`) writes the new user's own membership and the roles requested in that same provisioning request, inside that one transaction, for the user it has just inserted. Provisioning retry (Phase 5, with D-12b) only links the Keycloak account and activates; it **adds no membership or role**.
2. **Super Admin bootstrap** (D-7, CLI only) writes the one `SUPER_ADMIN` grant for the new user it has just inserted, under the advisory lock.

**How the exceptions are kept narrow:**
- The writes are made by the provisioning and bootstrap code paths themselves, on the user row created in the same transaction. There is no flag, parameter or header that lets an administrative route skip the PENDING check, and the services behind `…/memberships` and `…/role-assignments` always apply it.
- Separate tests (§13.2 M5–M7): each administrative addition route refuses a PENDING target; provisioning still writes its membership and roles; bootstrap still writes its grant; and the administrative routes reject a PENDING target even when the caller is an SA.
- **Database note:** the database guards (G-2, G-3) allow writes for a PENDING user, because provisioning and bootstrap need them. **R-11a is therefore enforced in the application, not in the database.** That is a deliberate limitation, and it doesn't change the M0b schema.

---

## 0e. C13-12: implementation plan approved (2026-12-07)

**C13-12 (the corrected implementation plan, §12) is APPROVED by the product owner on 2026-12-07, subject to these boundaries, recorded as given:**
- Follow the approved M0–M8 milestone plan in order.
- Stop for the product owner's review at every milestone and at the M1 Part A/Part B boundary.
- Use only the approved isolated Phase 6 test environment.
- Do not modify or migrate the development database without separate approval.
- Do not delete development data, Docker volumes or existing project data.
- Obtain approval before starting, resetting or stopping the test stack.
- Do not commit or push anything to GitHub without explicit approval.
- Report actual test results, changed files, unresolved issues and security implications at each milestone.

"Begin with M0 only. Do not proceed to M1 until M0 is complete and reported for my review."

---

## 1. Phase 6 scope and exclusions

### 1.1 In scope

All of the following are in Phase 6 (**APPROVED 2026-12-07, R-1, §0d**), following IMPLEMENTATION_PLAN §8 tasks and the TRACEABILITY_MATRIX rows marked P6.

| Area | Content | Requirements |
|---|---|---|
| Departments | Create, update, deactivate, reactivate, list, view | DEPT-001, DEPT-002, DEPT-006 |
| Memberships | Add (including re-joining), end, list. Multiple memberships per user (D-4, APPROVED) | DEPT-003 |
| Roles | Eight seeded roles (reference data), `GET /roles`, startup consistency check | RBAC-001 |
| Role assignments | Grant and revoke, platform-wide or per department, with full history | RBAC-002, RBAC-006, RBAC-008 |
| Permission layer | Permission catalogue, `PERMISSION_MATRIX`, global `PermissionGuard`, `@RequirePermission`, `AdminPolicy`, scoped list queries | RBAC-003, RBAC-007, DEPT-004, DEPT-005 |
| Users HTTP API | Provisioning with department and roles, profile update, activate and deactivate, provisioning retry, credential reset, identity-provider re-sync. Deferred here from Phase 5; included only where the implementation plan requires it (D-19, APPROVED with scope condition) | AUTH-004, AUTH-008, DEPT-003 |
| Super Admin bootstrap | One-time CLI | RBAC-006 |
| Membership history | Append-only `department_membership_history` (D-6, APPROVED) | DEPT-003, RBAC-008 |
| Case-level foundations | Reusable code only: case-role matrix, eligibility function (with D-3 read-only rule), policy interfaces, unit-tested (D-11, APPROVED) | (prepares RBAC-004, RBAC-005) |
| Phase 5 backlog | Items in §11.2 | — |

### 1.2 Excluded from Phase 6

| Excluded | Status | Target |
|---|---|---|
| Case tables, `case_members`, case APIs, `CasePolicy` decisions on real cases | DEFERRED | Phase 7 |
| Tests that need cases: T-AUTHZ-02…07, 08, 10, 11, 17–19, 22, 24–26; T-DEPT-04 "cases unchanged" part | DEFERRED | Phases 7–8 |
| Documents, versions, grants, `DocumentPolicy` | DEFERRED | Phase 8 |
| Audit query API (`/audit-events`) and its implementation. Phase 6 defines only the `AUDITOR` role and the `audit:read` permission constant | DEFERRED (Q-15, APPROVED) | Phase 9 |
| Tests of the audit API: T-AUTHZ-21 (non-auditor calls `/audit-events` → 403) | DEFERRED | Phase 9 |
| Case and document category management (`category:manage`), including the permission constant | **DEFERRED (D-16, APPROVED)**; no documented Phase 6 dependency | Phases 7 and 8 |
| Deactivating `PENDING_PROVISIONING` users; any change to the Phase 5 provisioning workflow | **DEFERRED (D-21)** | Separate review of the Phase 5 provisioning workflow |
| MFA synchronisation (`mfa-required` group sync, conditional OTP flow, `CONFIGURE_TOTP` in onboarding emails), and any Keycloak realm change for it | **DEFERRED (D-9, APPROVED TO DEFER)** | Separate security milestone SEC-MFA (§12.5) |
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
| P-17 | **Only the platform-level `AUDITOR` role reads audit records.** Super Admins and Department Admins get no audit-reading permission through their roles. Auditors get no general user or department directory access; information inside an authorized audit record may be shown with that record. The audit-reading API is Phase 9; Phase 6 defines the role and the `audit:read` permission | **Q-15 and D-2b, APPROVED 2026-12-06** |
| P-18 | **Only a Super Admin creates the first membership connecting a user to another department.** Department Admins manage users and memberships within their own departments | **D-5, APPROVED 2026-12-06** |
| P-19 | **Only a Super Admin deactivates a whole account.** Department Admins end memberships in their own departments, with a mandatory reason; that never deactivates the account or touches other memberships | **D-8, APPROVED 2026-12-06** |
| P-20 | **Deactivating an account ends all its active memberships and revokes all its active role assignments; history is kept; reactivation restores nothing automatically** | **D-15, APPROVED 2026-12-06** |
| P-21 | **Membership history is kept in a separate append-only table;** the membership row is current state only | **D-6, APPROVED 2026-12-06** |
| P-22 | **When a department becomes inactive, existing individually authorized case members keep read-only access to their existing cases; nothing new happens through that department; no department-wide case access** | **D-3, APPROVED 2026-12-06** (applies from Phase 7) |
| P-23 | **Super Admins may provision platform-only users with no department; such users hold only their explicitly assigned platform permissions** | **D-10, APPROVED 2026-12-06** |

AD-03, AD-04, AD-10 and AD-13 sit in SYSTEM_ARCHITECTURE, which is still labelled "awaiting approval of the revised design". Phases 4 and 5 were built and accepted on them, so they are treated here as the working baseline. They are not re-opened by this proposal.

### 2.2 Proposed principles for Phase 6

| # | Principle | Status |
|---|---|---|
| P-12 | **Deny by default.** A route without `@Public()` or `@RequirePermission()` is refused, and a test fails the build | AZ §9. **APPROVED (product owner, 2026-12-07), R-2, §0d** |
| P-13 | **Every department-scoped permission is evaluated against one named department.** There is no "union across departments" check (§6.2) | Derived from D-4. **APPROVED (product owner, 2026-12-07), R-3, §0d** |
| P-14 | **The remaining account-wide actions** (profile and email update, credential reset, identity re-sync, provisioning retry) **need an ACTIVE membership and DEPARTMENT_ADMIN over every ACTIVE membership of the target, or a Super Admin;** otherwise 403 `CROSS_DEPARTMENT_USER` (§7.3). Deactivation and reactivation are SA-only (D-8, D-8a, approved); a DA never changes another user's primary department (D-20, approved); rule 3 applies | **APPROVED (product owner, 2026-12-07), §0c.6** |
| P-15 | **Every administrative change and every administrative denial is audited,** in the same transaction for changes | AS §2.2, RBAC-008. **APPROVED (product owner, 2026-12-07), R-4, §0d** |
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
| D1 is deactivated | A's IO role in D1 stops granting anything new (§3.6). From Phase 7, A keeps read-only access to cases A was individually assigned to (D-3). A's D2 roles are unaffected |
| Who can deactivate A's whole account? | **Only a Super Admin** (D-8). That ends both memberships and revokes both roles (D-15) |
| D1's admin wants A to also join D3 | Not possible for the DA: only a Super Admin connects A to another department (D-5) |

### 3.3 Membership lifecycle

```mermaid
stateDiagram-v2
    [*] --> ACTIVE: provisioning (SA, or DA into own department);\nadd existing user (SA only, D-5)
    ACTIVE --> ENDED: end (SA, or DA of that department; reason required, D-8)\nor account deactivation (D-15)
    ENDED --> ACTIVE: reinstate (same row; SA only, D-5a)
```

- **Current state: one row per (user, department), ever.** Re-joining reactivates that row. **History: every lifecycle event is also written to the append-only `department_membership_history` table** (D-6, APPROVED; §5.5a), and to `audit_events`.
- **Who creates memberships** (D-5, APPROVED):
  - **SA:** any membership, including the first one connecting a user to another department.
  - **DA:** only through provisioning a **new** user into their own department.
  - Reinstating an ENDED membership: SA only (D-5a).
- **Ending a membership** (one transaction; SA, or a DA of that department, with a mandatory reason, D-8):
  1. lock the membership row;
  2. set ENDED with `ended_at`, `ended_by` and `end_reason`;
  3. revoke every active role assignment of that user **in that department only** (`revoke_reason` cause `MEMBERSHIP_ENDED`);
  4. clear `users.primary_department_id` if it pointed there;
  5. write the history rows (membership ended, one per revoked role);
  6. write audit rows.

  The account, other memberships and platform roles are untouched (P-8, D-8). From Phase 7 the response also lists that user's case assignments that have just become ineffective. In Phase 6 there are none to list.
- **Account deactivation** ends **all** of the user's ACTIVE memberships in the same way, in one transaction, with cause `USER_DEACTIVATED` (D-15, §0.9).
- **A user may end up with zero memberships** (all ended, a deactivated and later reactivated account, or a platform-only user). Such a user is outside every DA's scope; only an SA can see and manage them (D-2b gives AUD no user directory).
- **Re-joining doesn't restore roles.** Revoked role rows stay revoked; roles must be granted again (AZ §3 principle).

### 3.4 `users.primary_department_id`: kept, as a default only

**Kept: D-14, APPROVED 2026-12-06.** The rules below implement the approved requirements. The composite FK is the mechanism proposed for "must reference one of the user's actual memberships", and is part of the M0b schema review.

| Rule | Mechanism |
|---|---|
| Optional. A user with memberships may still have no primary department | Column is NULL-able |
| If set, it must be one of the user's **own** memberships (D-14, APPROVED) | Composite FK `(id, primary_department_id)` → `department_memberships(user_id, department_id)` (mechanism approved with M0b, plus guard G-1) |
| If set, that membership must be ACTIVE | Application check in the same transaction |
| Cleared automatically when that membership ends | Membership-end transaction (§3.3) |
| **Never used for authorization.** Every permission is evaluated against the department of the operation, not the primary department | Code review rule plus a unit test: changing the primary department changes no authorization decision |
| **Doesn't limit memberships.** A user may have any number of ACTIVE memberships whatever this field says | No constraint links the two |
| **Changeable to another ACTIVE membership after validation** | `PATCH /users/{id}` `primaryDepartmentId`: lock the target membership `FOR SHARE`, check it is the user's and ACTIVE (else 422 `NOT_A_MEMBER`), update, audit `user.update`. Who may: the user via `PATCH /me`; an SA via `PATCH /users/{id}`; **never a DA for another user** (D-20, APPROVED). Database: a deferred constraint trigger keeps it pointing at an ACTIVE membership (M0b) |

**Why it was kept:** API_DESIGN §3/§4 and AUTH-008 ("profile … department information") expect a department on the profile, and the UI needs a default context for a multi-department user.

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
| New memberships, role grants, (Phase 7) cases in it | Refused: 409 `DEPARTMENT_INACTIVE` (D-17) | **APPROVED (D-17)**, consistent with DB §4.4 |
| Existing memberships and role assignment rows | **Kept unchanged** (not ended, not revoked), so reactivation restores the department as it was | **APPROVED (2026-12-07), R-5, §0d** (DB §4.4 says data stays intact) |
| Administrative powers held there (DA) | **Stop immediately.** The actor's effective permissions exclude every role held in an INACTIVE department (§6.2) | **APPROVED (2026-12-07), R-5**, consistent with DB §4.4 and AZ §2.4 |
| Operational roles held there | Grant **no** Phase 6 permission (Phase 6 has no case features) | **APPROVED (2026-12-07), R-5** |
| Read access to existing cases for their members | **D-3 rule (applies from Phase 7):** existing individually authorized case members keep **read-only** access to their existing cases. No new case assignments, uploads, versions or modifications through the inactive department. No department-wide case access. Phase 6 provides the Actor's read-only eligibility set (§6.2) and the unit-tested eligibility rule (D-11). Cases owned by the inactive department with members from active departments: C-9 | **APPROVED (D-3)** |
| Users whose only department it was | Their account stays ACTIVE; only an SA can manage them while the department is inactive | **APPROVED (2026-12-07), R-5** |

Reactivating a department restores its admins' powers immediately, by design (approved with R-5): deactivation suspends the department, it doesn't remove anyone. This differs from account reactivation, which restores nothing (D-15).

---

## 4. Role and permission model

### 4.1 Roles (seeded reference data; RBAC-001)

| Role | Scope | Purpose | Status |
|---|---|---|---|
| `SUPER_ADMIN` | PLATFORM | Platform administration: departments, any user, DA/AUD/SA appointments. **No case or document access. No audit-reading permission** (Q-15) | APPROVED (Q-01, Q-15, D-1, AZ §5) |
| `AUDITOR` | PLATFORM | **Platform-level audit-reading permission only** (`audit:read`; the API arrives in Phase 9). Defined, seeded and grantable in Phase 6. No department administration, **no case or document access** by default. **No general department-directory or user-directory access** merely because of `audit:read`; information contained within an authorized audit record may be displayed as part of that record (D-2b) | APPROVED (Q-01, **Q-15**, **D-1**, **D-2b**) |
| `DEPARTMENT_ADMIN` | DEPARTMENT | Administer users, memberships and operational roles **inside the departments where held**. From Phase 7: case metadata, assignments, reopen. **No automatic case-content or document access; no audit-reading permission** | APPROVED (Q-01, Q-15, D-1) |
| `INVESTIGATING_OFFICER` | DEPARTMENT | Phase 7: create cases within authorized departments (creator becomes lead); case access through individual case membership | APPROVED (Q-01, D-1) |
| `POLICE_OFFICER` | DEPARTMENT | Phase 7: operational permissions through individual case membership | APPROVED (Q-01, D-1) |
| `FORENSIC_EXPERT` | DEPARTMENT | Phase 7–8: forensic contribution through individual case membership (cross-department pairing) | APPROVED (Q-02, D-1) |
| `PROSECUTOR` | DEPARTMENT | Phase 7–8: review through individual case membership (cross-department pairing) | APPROVED (Q-02, D-1) |
| `COURT_AUTHORITY` | DEPARTMENT | Phase 8: explicit, user-specific, time-limited document access grants | APPROVED (Q-03, D-1) |

**Operational roles grant no Phase 6 permissions** other than the implicit self-service ones (§4.3). Their case meaning arrives in Phase 7 through individual case membership (P-7). **No department role grants automatic access to every case or document in a department** (SCOPE §3, Q-01, D-1, APPROVED).

### 4.2 Permission scopes

Each permission constant declares one **scope type**. That type controls how it is evaluated:

| Scope type | Meaning | Evaluated against |
|---|---|---|
| `SELF` | Held by every ACTIVE user | The actor only |
| `PLATFORM` | Only meaningful platform-wide | The actor's platform roles |
| `DEPARTMENT` | Always exercised **in one named department** | The actor's roles in **that** department. Platform roles grant it in every department only where the matrix explicitly says **ALL** |

### 4.3 Phase 6 permission catalogue (APPROVED 2026-12-07, R-6, §0d)

| Permission | Scope type | Used by |
|---|---|---|
| `self:read`, `self:logout`, `reference:read` | SELF | `GET /me`, `POST /auth/logout`, `GET /roles` |
| `self:update-preferences` | SELF | `PATCH /me` (primary department only, D-20) |
| `department:create`, `department:update`, `department:deactivate` (also reactivate) | PLATFORM | Department admin endpoints |
| `department:read` | DEPARTMENT | `GET /departments`, `GET /departments/{id}` |
| `department.member:read` | DEPARTMENT | `GET /departments/{id}/memberships` (proposed split from API §6's "manage or user:read") |
| `department.member:manage` | DEPARTMENT | End memberships in that department (D-8) |
| `department.member:add-existing` | PLATFORM | Connect an existing user to a department, including the first membership in another department, and reinstate an ENDED membership (**SA only, D-5, D-5a**) |
| `user:read` | DEPARTMENT | `GET /users`, `GET /users/{id}`, role-assignment listing |
| `user:provision` | DEPARTMENT | `POST /users`; `…/provisioning/retry` **only under P-14** (all the target's ACTIVE memberships in the actor's DA departments, §0c.6) |
| `user:provision-platform` | PLATFORM | `POST /users` with no department and platform roles only (D-10) |
| `user:update` | DEPARTMENT | `PATCH /users/{id}`, `…/credential-reset`, `…/identity-sync` |
| `user:deactivate` | PLATFORM | Whole-account deactivation, **SA only** (D-8, APPROVED) |
| `user:activate` | PLATFORM | Reactivation, **SA only** (D-8a, APPROVED); restores nothing (D-15) |
| `user:set-primary-department` | PLATFORM | `primaryDepartmentId` in `PATCH /users/{id}`, **SA only** (D-20, APPROVED). Users change their own through `PATCH /me` under `self:update-preferences` (SELF) |
| `role:assign-platform` | PLATFORM | Grant or revoke SA, AUD |
| `role:assign-department-admin` | PLATFORM | Grant or revoke DA in any department |
| `role:assign-department` | DEPARTMENT | Grant or revoke IO, PO, FE, PR, CA |
| `audit:read` | PLATFORM | **Defined in Phase 6, held only by `AUDITOR`** (Q-15, APPROVED). No route uses it until the audit API in Phase 9 |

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

## 5. Database design (conceptual model APPROVED WITH CONDITIONS, D-13; not written to `schema.prisma`)

**Status:**
- The four models and `users.primary_department_id` are **APPROVED as a conceptual model** (D-13, D-14, 2026-12-06), subject to conditions C13-1…C13-12 (top of this document).
- The column-level details below, and every item marked **[new]**, are the input to the **final Prisma schema and migration design**. That design was reviewed and **approved in milestone M0b (2026-12-07)**; it doesn't authorize implementation or migrations.
- No migration may be created or run until the implementation plan is explicitly approved.
- **The M0b design ([PHASE_6_M0B_SCHEMA_DESIGN.md](PHASE_6_M0B_SCHEMA_DESIGN.md)) refines this section.** Where they differ, **M0b's version is the approved one** (2026-12-07). Its refinements R-1…R-9 include `end_cause` and `revoke_cause` columns, a history table without copied user and department columns, and the optional database guards G-1…G-3.

Base: DB §4.4–4.7 and the `primary_department_id` row of §4.2 (excluded from the 2026-12-05 approval), **conceptually approved with conditions (D-13, D-14) and approved in final form with M0b (2026-12-07)**; where this section and M0b differ, M0b governs. Items marked **[new]** go beyond the existing design documents.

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

**Why one row per pair rather than one row per period:** a composite FK can only target a full unique key. A per-period design would need a partial unique index, which can't be an FK target, and would lose the database guarantee I-3. This row is **current state only**; every lifecycle event goes to the append-only `department_membership_history` table (§5.5a, D-6, APPROVED) and to `audit_events`.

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
| revoke_reason | varchar(500) | NULL | — | Free text, or a system code: `MEMBERSHIP_ENDED`, `USER_DEACTIVATED` (D-15, APPROVED) |

**Constraints:**

| Constraint | Purpose |
|---|---|
| CK `(role_scope = 'PLATFORM' AND department_id IS NULL) OR (role_scope = 'DEPARTMENT' AND department_id IS NOT NULL)` | I-4: platform roles never have a department; department roles always do |
| **Changed:** CK `(revoked_at IS NULL) = (revoke_reason IS NULL)` | **Replaces** DB §4.7's `(revoked_at IS NULL) = (revoked_by IS NULL)`, which would make SYSTEM revocations impossible (membership-end or deactivation cascade run by the CLI, D-15). The acting user is still recorded in `revoked_by` when there is one, and always in the audit row |
| Composite FK `(user_id, department_id)` → `department_memberships(user_id, department_id)` (MATCH SIMPLE) | I-3: a department role can exist only where a membership row exists for the **same user in the same department**. Platform rows, with NULL department, are skipped |
| Partial UQ `(user_id, role_code, department_id) NULLS NOT DISTINCT WHERE revoked_at IS NULL` | I-5: at most one **active** grant of a role per user per department, or per platform. The same role in two different departments is allowed (D-4) |

- **Indexes:** `(user_id) WHERE revoked_at IS NULL` (actor resolution); `(department_id, role_code) WHERE revoked_at IS NULL` (DA lists, last-SA count).
- **Trigger `user_role_assignments_revoke_once` [new]:** rejects any UPDATE on a row whose `revoked_at` is already set, and any change to the identity columns. A revoked grant can't be revived or rewritten; a new grant is always a new row.
- **Grants:** SELECT, INSERT; UPDATE only on `revoked_at`, `revoked_by`, `revoke_reason` **[new]**.
- **History:** this table **is** the role history (RBAC-008). Rows are never deleted. Department role grants and revocations are also written to `department_membership_history` (§5.5a), so a membership's full story is in one place; platform role history stays here and in `audit_events`.

### 5.5a `department_membership_history` [new] (D-6, APPROVED; outline, final design in M0b)

The approved rule: a separate append-only table; the membership row is current state only; history preserves creation, role changes, termination and other lifecycle events. The structure, relationships and write restrictions below are an **outline for review**. M0b presents the final version (D-13 condition).

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| id | bigint | NN | identity | PK, gives a stable order |
| membership_id | uuid | NN | — | FK → `department_memberships(id)` (RESTRICT) |
| user_id | uuid | NN | — | Composite FK `(user_id, department_id)` → `department_memberships(user_id, department_id)`, so the copy can't disagree with the membership |
| department_id | uuid | NN | — | (see above) |
| event_type | membership_event_type [new enum] | NN | — | `MEMBERSHIP_CREATED`, `MEMBERSHIP_REINSTATED`, `MEMBERSHIP_ENDED`, `ROLE_GRANTED`, `ROLE_REVOKED` (M0b R-4: renamed from `MEMBERSHIP_REACTIVATED`; no `PRIMARY_*` events) |
| role_assignment_id | uuid | NULL | — | FK → `user_role_assignments(id)` (RESTRICT). CK: required for `ROLE_*` events, NULL otherwise |
| role_code | varchar(40) | NULL | — | Copied for readability; CK same rule as `role_assignment_id` |
| cause | varchar(40) | NULL | — | System cause: `MEMBERSHIP_ENDED`, `USER_DEACTIVATED`, `PROVISIONING`, `BOOTSTRAP` |
| reason | varchar(500) | NULL | — | Human reason. CK: required for `MEMBERSHIP_ENDED` when `actor_type = 'USER'` and no `cause` (D-8: mandatory reason) |
| actor_type | varchar(20) | NN | — | `USER` or `SYSTEM` (same vocabulary as `audit_events`) |
| actor_user_id | uuid | NULL | — | FK → users (RESTRICT). CK: NULL exactly when `actor_type = 'SYSTEM'` |
| request_id | varchar(100) | NULL | — | Correlates with the audit row |
| occurred_at | timestamptz(3) | NN | now() | Set by a BEFORE INSERT trigger to the transaction time, ignoring any supplied value |

- **Write restrictions:** `abhilekh_app` gets SELECT and INSERT only (column-level INSERT, excluding `id` and `occurred_at`); no UPDATE, DELETE or TRUNCATE grant. A trigger rejects UPDATE, DELETE and TRUNCATE **for every role, including the owner**, as `audit_events` does. Like `audit_events`, this is append-only by grants and triggers, **not cryptographically immutable** (AD-09).
- **Written** in the same transaction as the change it records, by the same service method; never by a separate job.
- **Indexes:** `(membership_id, id)`, `(user_id, id)`, `(department_id, id)`.
- **Reads:** SA, and a DA for memberships in their own departments, if a history endpoint is approved (none is proposed for Phase 6; the API is an M0b/M0 point). AUD gets no access through this table (D-2b).
- **Backfill:** none needed; Phase 6 starts with no memberships.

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
    department_memberships ||--o{ department_membership_history : "membership_id; (user_id, department_id) composite FK"
    user_role_assignments |o--o{ department_membership_history : "role_assignment_id, role events only"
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
    department_membership_history {
        bigint id PK
        uuid membership_id FK
        membership_event_type event_type
        uuid role_assignment_id FK "role events only"
        timestamptz occurred_at "append-only"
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
| Membership history can't be rewritten or removed (D-6) | `department_membership_history`: INSERT/SELECT grants only, plus a trigger rejecting UPDATE, DELETE and TRUNCATE for all roles |
| Nothing is deleted | No DELETE grant (I-12) |
| Primary department belongs to the same user | Composite FK on `(id, primary_department_id)` |

**What the database does not enforce** (the application does, inside the transaction): that the membership is ACTIVE when a role is granted; that the department is ACTIVE; and all permission and anti-escalation rules. There is no row-level security in the design: `abhilekh_app` can read every row, so **authorization is enforced by the backend**, and the database enforces integrity.

### 5.9 Transaction boundaries

| Operation | Transaction | Locks |
|---|---|---|
| Create department | Insert → audit | Unique violation → 409 |
| Update department | Update with `row_version` (`If-Match`) → audit | Optimistic |
| Deactivate or reactivate department | Lock department `FOR UPDATE` → state check → update → audit | Pessimistic |
| Add or re-join membership | Lock department `FOR SHARE` (must be ACTIVE) → lock target user `FOR SHARE` (must not be DEACTIVATED) → insert or reactivate row → history row → audit | Serializes with department deactivation |
| End membership | Lock membership `FOR UPDATE` → end (reason required) → revoke that department's active roles → clear primary department if it matches → history rows → audit (one row per revoked role, plus the membership row) | Pessimistic |
| Grant role | **If SA or DA role:** take the super-admin advisory lock (SA only) → lock target user `FOR UPDATE` → lock department `FOR SHARE` and membership `FOR SHARE` (department roles) → re-check scope and escalation rules on the locked rows → insert → audit | Pessimistic |
| Revoke role | Same locks → **last-SA check** under the advisory lock → set `revoked_*` → audit | Pessimistic |
| Deactivate user (**SA only**, D-8) | Advisory lock if the target holds SA → lock user `FOR UPDATE` → last-SA check → status DEACTIVATED → end sessions → **end every ACTIVE membership** (cause `USER_DEACTIVATED`) → **revoke every active role assignment, platform roles included** → clear primary department → history rows → audit (D-15, §0.9); **then** Keycloak disable and logout (saga, Phase 5) | Phase 5 behaviour extended |
| Reactivate user (**SA only**, D-8a) | Lock user `FOR UPDATE` → status ACTIVE → audit; **no** membership, role or primary department restored (D-15, §0b.9) → Keycloak enable (saga) | Phase 5 behaviour |
| Provision user (with department and roles) | TX1: insert PENDING user + membership + role rows + primary department + history rows + audit (REQUESTED) → Keycloak → TX2 (Phase 5 unchanged) | — |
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
  readOnlyDepartmentRoles: Map<departmentId, Set<Role>>             // D-3: active grants on an ACTIVE membership of an INACTIVE department.
                                                                    // Never used by hasInDepartment; only for Phase 7 read-only case eligibility
  memberships:     Map<departmentId, { membershipStatus, departmentStatus }>   // /me and Phase 7
}

hasPlatform(actor, p)       = p.scopeType == PLATFORM and ∃ r ∈ platformRoles : p ∈ MATRIX[r]
hasInDepartment(actor, p, d) =
      (∃ r ∈ platformRoles : MATRIX[r][p] == ALL)          // explicit platform-wide rule, e.g. SA
   or (∃ r ∈ departmentRoles.get(d) : MATRIX[r][p] == DEPT) // held in THIS department only
```

- **No function answers "does the actor hold `p` in some department?"** for a decision. The coarse guard check (G4) can only *refuse* early. It can never *allow* an operation by itself: every department-scoped operation also passes `hasInDepartment` with a concrete department, either in the guard (when the route names the department) or in `AdminPolicy`.
- **The only cross-department rule is an explicit `ALL` cell** in the matrix (§7.1), held by SA only. AUD has no `ALL` cell (D-2b); `audit:read` has no department scope and is held by AUD alone (Q-15). A department role never has `ALL`.
- **Inactive departments and ended memberships** contribute nothing to `departmentRoles` (§3.6). Roles in an inactive department go only to `readOnlyDepartmentRoles`, which grants no Phase 6 permission and, from Phase 7, only read-only access to cases the user was individually assigned to (D-3). Ended memberships contribute to neither set.
- **Still one query, no cache** (P-11). Phase 5's query is extended with the active grants and memberships, served by the partial indexes in §5.5 and §5.3.

### 6.3 Which department is "the department of the operation"

| Operation kind | Department context | Examples |
|---|---|---|
| **Department-local** | The department in the route or body, validated to exist | Add or end membership in `d`; grant or revoke a role in `d`; view `d`; list `d`'s members |
| **Target-user read** | The departments where the target has an ACTIVE membership, **intersected** with the actor's administered departments | `GET /users/{id}` by a DA |
| **Account-wide** (affects the person in every department) | **All** of the target's ACTIVE memberships | Profile update, email change, credential reset, identity re-sync, provisioning retry |
| **Platform** | None | Departments CRUD, platform roles, DA appointments, **account deactivation (D-8)**, reactivation (D-8a), adding an existing user to a department or reinstating a membership (D-5, D-5a), administrative change of a primary department (D-20) |

**Rule P-14 (APPROVED 2026-12-07, §0c.6).** A DA may perform an account-wide action (profile or email update, credential reset, identity re-sync, provisioning retry) only if the target has **at least one** ACTIVE membership and **every** ACTIVE membership of the target is in a department where the DA holds `DEPARTMENT_ADMIN`. Rule 3 and D-20 still apply. Otherwise the action needs an SA, and the DA gets 403 `CROSS_DEPARTMENT_USER`. This is what stops a DA of D1 from renaming or resetting the credentials of a person who also works in D2. Deactivation no longer depends on P-14: it is SA-only (D-8, APPROVED).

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

This is AZ §6.1, **APPROVED as D-1 (2026-12-06, in accordance with Q-01)**, with the `audit:read` row **APPROVED** (Q-15). Cells marked **●** record the amendments approved on 2026-12-06 (D-2b, D-5, D-5a, D-8, D-8a, D-10, D-18, D-20). Cells **marked ★** record P-14, **approved on 2026-12-07** (§0c.6). No cell remains proposed. AZ §6.1 is amended to match in M0.

| Permission | SA | DA | AUD | IO / PO / FE / PR / CA |
|---|---|---|---|---|
| `department:read` | ALL | D | **● — (D-2b: no department directory)** | own ACTIVE departments, name and code only |
| `department:create` / `:update` / `:deactivate` | ✅ | — | — | — |
| `department.member:read` | ALL | D | — | — |
| `department.member:manage` (end membership) | ALL | **● D: end a membership in own department, mandatory reason (D-8)** | — | — |
| `department.member:add-existing` (add existing user; reinstate ended membership) | **● ✅ (D-5, D-5a: SA only)** | — | — | — |
| `user:read` | ALL | D, **● response shows only memberships and roles in the DA's own departments (D-18)** | **● — (D-2b: no user directory)** | self only (`/me`) |
| `user:provision` (with department) | ALL | D (new user into own department); provisioning retry only **★ P-14** | — | — |
| `user:provision-platform` **● (D-10)** | ✅ | — | — | — |
| `user:update`, credential reset, identity re-sync | ALL | D, **★ P-14** + target holds no admin role anywhere | — | — |
| `user:deactivate` | **● ✅ (D-8: SA only)** | — | — | — |
| `user:activate` | **● ✅ (D-8a: SA only)** | — | — | — |
| `user:set-primary-department` (another user's) | **● ✅ (D-20)** | **● — (D-20)** | — | — |
| `self:update-preferences` (own primary department) | ✅ | ✅ | ✅ | ✅ (D-20) |
| `role:assign-platform` (SA, AUD) | ✅ | — | — | — |
| `role:assign-department-admin` | ✅ | — | — | — |
| `role:assign-department` (IO, PO, FE, PR, CA) | ALL | D | — | — |
| `audit:read` (Q-15, APPROVED) | — (no automatic audit reading) | — (no automatic audit reading) | ✅ (permission defined in Phase 6; API in Phase 9) | — |
| `self:read`, `self:logout`, `reference:read` | ✅ | ✅ | ✅ | ✅ |

### 7.2 Anti-escalation rules

Rules 1–5 are AZ §6.2. Rules 6–15 are new or clarified. Every rule in this table is now APPROVED, except rule 14, which records the D-21 deferral (§0d).

| # | Rule | Error | Status |
|---|---|---|---|
| 1 | Nobody changes their own roles, status or memberships, Super Admins included | 403 `SELF_MODIFICATION_FORBIDDEN` | AZ §6.2. Implemented for status in Phase 5. Extension to roles and memberships **APPROVED (2026-12-07), R-7** |
| 2 | A DA grants only the five operational roles, only in departments they administer, only to users with an ACTIVE membership there | 403 `ROLE_NOT_GRANTABLE`; 422 `NOT_A_MEMBER` | AZ §6.2. **APPROVED (2026-12-07), R-8** |
| 3 | A DA can't modify, deactivate, re-role or end the membership of a user who holds SA, AUD or DA **anywhere** | 403 `TARGET_IS_ADMINISTRATOR` [new code] | AZ §6.2 (membership ending added). **APPROVED (2026-12-07), R-9** |
| 4 | Only an SA creates SAs, AUDs or DAs. **The last active SA can't be deactivated or lose the role** | 403; 409 `LAST_SUPER_ADMIN` | AZ §6.2. **APPROVED (2026-12-07), R-10**; the advisory lock (§5.9) is the M0b §9.4 protocol, approved with M0b |
| 5 | Every grant and revoke is audited with before and after state | — | AZ §6.2, RBAC-008 |
| 6 | A permission held in one department never authorizes an operation in another; the only cross-department grants are the explicit `ALL` cells of platform roles | 404 / 403 | **APPROVED (2026-12-07), R-3** (P-13) |
| 7 | The remaining account-wide actions (profile, email, credential reset, identity sync, provisioning retry) need an ACTIVE membership and DA authority over all the target's ACTIVE memberships (P-14). Deactivation is SA-only | 403 `CROSS_DEPARTMENT_USER` [new code]; 403 `PERMISSION_DENIED` for a DA deactivating | **P-14 APPROVED (2026-12-07)**; deactivation **APPROVED (D-8)** |
| 8 | Grants and memberships go only to users who are not DEACTIVATED, in ACTIVE departments | 409 `USER_NOT_ACTIVE`; 409 `DEPARTMENT_INACTIVE` | **APPROVED (2026-12-07), R-11.** A `PENDING_PROVISIONING` target: rule 15 |
| 9 | Actor identity comes only from the token; `grantedBy`, `addedBy`, `userId` of the actor, `status` and similar fields are never accepted from a request body | 400 (unknown field) | AZ §11. **APPROVED (2026-12-07), R-12** |
| 14 | Ending a membership or revoking a role of a `PENDING_PROVISIONING` user is refused, as Phase 5 refuses deactivating one | 409 `NOT_ACTIVE` | **DEFERRED with D-21 (R-13, §0d.2):** Phase 5 behaviour unchanged |
| 15 | Administrative routes never add a membership or grant a role to a `PENDING_PROVISIONING` user, whoever the caller is; the only writes for a PENDING user are provisioning TX1 (its own membership and requested roles, for the user it inserts) and bootstrap (its one SA grant). No route can skip this check | 409 `NOT_ACTIVE`, audited DENIED, nothing changed | **APPROVED (2026-12-07), R-11a, §0d.3** |
| 10 | A DA creates a membership only by provisioning a new user into their own department. Connecting an existing user to a department, including the first membership in another department, is SA-only | 403 `PERMISSION_DENIED` | **APPROVED (D-5)**; reinstating an ENDED membership is also SA-only (**D-5a, APPROVED**) |
| 12 | Account reactivation is SA-only and restores no membership, role or primary department | 403 `PERMISSION_DENIED` | **APPROVED (D-8a, D-15)** |
| 13 | A DA never changes another user's primary department | 403 `PERMISSION_DENIED` | **APPROVED (D-20)** |
| 11 | Ending a membership requires a reason and never changes the account status or other memberships | 400 (missing reason) | **APPROVED (D-8)** |

### 7.3 Multi-department cases for a DA

DA1 administers D1 only. User U has ACTIVE memberships in D1 and D2 and holds no admin role.

| DA1 action on U | Result | Rule |
|---|---|---|
| View U | 200; shows U's identity, D1 membership and D1 roles only | D-18 |
| Grant PO to U in D1 | 201 | Rule 2 |
| Grant PO to U in D2 | 404 (DA1 has no scope in D2) | Rule 6 |
| End U's D1 membership (with reason) | 200; U's D1 roles revoked; D2 untouched; account untouched | §3.3, P-8, D-8 |
| End U's D1 membership without a reason | 400 | Rule 11 |
| End U's D2 membership | 404 | Rule 6 |
| Change U's email or name | 403 `CROSS_DEPARTMENT_USER` (an SA must do it) | P-14 |
| Deactivate U's account | 403 `PERMISSION_DENIED` (SA only) | D-8 |
| U only in D1, DA1 deactivates U | 403 `PERMISSION_DENIED` (SA only) | D-8 |
| Add user V (member of D2 only) to D1 | 403 `PERMISSION_DENIED` (SA only) | D-5, rule 10 |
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
| **Deactivated users** | Phase 5: blocked on every request. Phase 6: deactivation ends all memberships and revokes all grants in one transaction; reactivation restores nothing (D-15); no grants or memberships to DEACTIVATED users (rule 8) | B-AUTH-07, 10 (existing); D-15 row-count tests; new negative tests |
| **Deactivated departments** | No new work there; DA powers there vanish immediately (§3.6) | T-AUTHZ-08 (admin part), T-DEPT-04 (row counts) |
| **Ended memberships** | Roles in that department revoked in the same transaction; next request no longer has them | T-DEPT-02; request immediately after the end → 403/404 |
| **Role-assignment and membership history tampering** | Revoke-once trigger; column-level UPDATE; no DELETE; `department_membership_history` INSERT/SELECT only plus a trigger rejecting UPDATE, DELETE and TRUNCATE (D-6); audit before and after | T-DB tests as `abhilekh_app` and as owner (trigger) |
| **Auditor directory browsing** | AUD has no `department:read` or `user:read` (D-2b); only `audit:read` (Phase 9) | Persona × endpoint suite: AUD → 403 on every Phase 6 directory route |
| **Audit-reading privilege creep** (an admin role quietly gaining audit access) | `audit:read` held by `AUDITOR` only (Q-15, APPROVED). It has no `ALL` cell for any other role, and Super Admins and Department Admins get it only if also explicitly granted `AUDITOR` by a Super Admin (`role:assign-platform`), which is audited | Unit test: `audit:read` appears in `PERMISSION_MATRIX` for `AUDITOR` and no other role. Phase 9: T-AUTHZ-21 |
| **Audit-event integrity** | Same-transaction audit for every change; allow-listed metadata; denials audited with reason codes; append-only table (not cryptographically immutable, AD-09) | T-USER-02, T-AUD style checks |
| **Deny-by-default failure** (a new route forgets its declaration) | Global guard denies; route-coverage test enumerates the router and fails the build | T-AUTHZ-20 |
| **Direct API calls bypassing the frontend** | All checks in the backend; token roles ignored; `/me` capabilities are UI hints only | T-AUTHZ-15; persona × endpoint suite |
| **Mass assignment** | Strict DTO whitelists (Phase 4 `ValidationPipe`); server-controlled fields never accepted | T-AUTHZ-16 |
| **Overly broad lists and counts** | Scope in the SQL `WHERE` before paging; `total` counts visible rows only | `total` equals visible rows for each persona |
| **Stale privileges** | No cross-request cache; resolver reads grants each request | Revoke then immediately call → refused |
| **Race between grant and membership end or department deactivation** | Row locks in §5.9 | Concurrency tests (proposed) |
| **Keycloak drift** (disabled state, email; MFA group deferred to SEC-MFA, D-9) | Database authoritative; saga; failures audited; identity re-sync operation (BL-P5-01) | B-KC style tests |
| **Insider linking at provisioning retry** (BL-P5-03) | **D-12b (APPROVED 2026-12-07):** on retry, link only when the Keycloak account's username and email also match ABHILEKH's; otherwise stay PENDING and audit | B-KC-07 extended |

---

## 9. API design

All routes sit under `/api/v1`, use the Phase 4/5 conventions (RFC 9457 problems, strict DTOs, `ParseUUIDPipe`, `If-Match` on PATCH, paging 1–100) and carry exactly one `@RequirePermission`.

| Method | Route | Permission (scope) | Notes |
|---|---|---|---|
| GET | `/me` | `self:read` | Fills `primaryDepartment`, `memberships`, `roles`, `capabilities` (`perm@deptId`). UI hint only |
| PATCH | `/me` **[new]** | `self:update-preferences` | `{ primaryDepartmentId \| null }` only; must be one of the caller's own ACTIVE memberships, else 422 `NOT_A_MEMBER` (D-20) |
| POST | `/auth/logout` | `self:logout` | Unchanged behaviour |
| GET | `/roles` | `reference:read` | The 8 roles with scope |
| GET | `/departments` | `department:read` | Scoped in SQL |
| POST | `/departments` | `department:create` | 409 `DEPARTMENT_CODE_TAKEN` / `DEPARTMENT_NAME_TAKEN` |
| GET | `/departments/{departmentId}` | `department:read` (in that department) | 404 if not visible |
| PATCH | `/departments/{departmentId}` | `department:update` | `name`, `description`; `code` immutable |
| POST | `/departments/{departmentId}/deactivate` | `department:deactivate` | `{ reason }`; 409 `ALREADY_INACTIVE` |
| POST | `/departments/{departmentId}/reactivate` | `department:deactivate` | `{ reason }`; 409 `ALREADY_ACTIVE` |
| GET | `/departments/{departmentId}/memberships` | `department.member:read` (in that department) | Filters `status`, `role`, `q` |
| POST | `/departments/{departmentId}/memberships` | `department.member:add-existing` (**SA only**, D-5, D-5a) | `{ userId }`; an ENDED row is reinstated (same row, SA only); 409 `MEMBERSHIP_ALREADY_ACTIVE`, `DEPARTMENT_INACTIVE`, `USER_NOT_ACTIVE`; `PENDING_PROVISIONING` target → 409 `NOT_ACTIVE` (R-11a) |
| POST | `/departments/{departmentId}/memberships/{membershipId}/end` | `department.member:manage` (in that department) | `{ reason }` **mandatory** (D-8); membership must belong to that department, else 404; revokes that department's roles only; account and other memberships untouched. `PENDING_PROVISIONING` target → 409 `NOT_ACTIVE` (D-21 DEFERRED, R-13) |
| GET | `/users` | `user:read` | Scoped in SQL; DA sees users with an ACTIVE membership in an administered department |
| POST | `/users` | `user:provision` in `departmentId` (DA: new user into own department only, D-5), or `user:provision-platform` (SA, D-10) | 201 ACTIVE / 202 PENDING |
| GET | `/users/{userId}` | `user:read` | D-18 response filtering (APPROVED) |
| PATCH | `/users/{userId}` | `user:update` + P-14; **plus `user:set-primary-department` (SA only) if the body contains `primaryDepartmentId`** | Email change pushed to Keycloak (saga); a DA sending `primaryDepartmentId` → 403 `PERMISSION_DENIED` (D-20); the value must be an ACTIVE membership of the target |
| POST | `/users/{userId}/deactivate` | `user:deactivate` (**SA only**, D-8) | `{ reason }`; ends all memberships and revokes all roles (D-15); response gives `membershipsEnded`, `rolesRevoked`; adds 409 `LAST_SUPER_ADMIN`. PENDING target → 409 `NOT_ACTIVE`, unchanged from Phase 5 (D-21 DEFERRED) |
| POST | `/users/{userId}/activate` | `user:activate` (**SA only**, D-8a) | Status only; memberships, roles and primary department are **not** restored (D-15) |
| POST | `/users/{userId}/provisioning/retry` | SA; or a DA under **P-14** (the user has at least one ACTIVE membership and every ACTIVE membership is in a department where the actor holds DA) + rule 3 | Phase 5 retry, with D-12b matching (link only when username **and** email match; otherwise stays PENDING_PROVISIONING, mismatch audited). A DA failing P-14 → 403 `CROSS_DEPARTMENT_USER`; a platform-only PENDING user → SA only. The earlier rule (any department of the pending user) is withdrawn (§0c.6) |
| POST | `/users/{userId}/credential-reset` | `user:update` + P-14 | BL-P5-12 endpoint. Without SMTP: a clear error (proposed 503 `CREDENTIAL_EMAIL_UNAVAILABLE`), audited FAILURE |
| POST | `/users/{userId}/identity-sync` **[new]** | `user:update` + P-14 | BL-P5-01: re-applies Keycloak enabled state and email; idempotent (MFA group: SEC-MFA, D-9) |
| GET | `/users/{userId}/role-assignments` | `user:read` | Active and historical; D-18 filtering |
| POST | `/users/{userId}/role-assignments` | per role class (§7.1) | `{ role, departmentId \| null }`; DEACTIVATED target → 409 `USER_NOT_ACTIVE`; `PENDING_PROVISIONING` target → 409 `NOT_ACTIVE` (R-11a; roles for a new user are given in `POST /users` instead) |
| POST | `/users/{userId}/role-assignments/{assignmentId}/revoke` | same as grant | `{ reason }`; 409 `LAST_SUPER_ADMIN`, `ALREADY_REVOKED`; `PENDING_PROVISIONING` target → 409 `NOT_ACTIVE` (D-21 DEFERRED, R-13) |

**Changes to API_DESIGN that need approval:**

- **`POST /users`:** `departmentId` becomes optional **only** for `user:provision-platform` with platform roles only (D-10, APPROVED). `roles` may then be platform roles.
- **`POST /users/{id}/deactivate`:** SA only (D-8, APPROVED); ends memberships and revokes roles (D-15, APPROVED).
- **`POST /departments/{id}/memberships`:** SA only, for adding an existing user and for reinstatement (D-5, D-5a, APPROVED); `reason` mandatory on `…/end` (D-8, APPROVED).
- **`POST /users/{id}/activate`:** SA only (D-8a, APPROVED).
- **`DEPARTMENT_INACTIVE` is 409 everywhere** (D-17, APPROVED). API §4 currently says 422.
- **`PATCH /me`** for the primary department, and `primaryDepartmentId` in `PATCH /users/{id}` SA-only (D-20, APPROVED).
- Every Users route must trace to the implementation plan (D-19, APPROVED with scope condition); checked in M0.
- New endpoint `identity-sync`.
- New error codes `CROSS_DEPARTMENT_USER`, `TARGET_IS_ADMINISTRATOR`, `USER_NOT_ACTIVE` (409 for grants and memberships), `CREDENTIAL_EMAIL_UNAVAILABLE`.
- `department.member:read` split from API §6's "`department.member:manage` or `user:read` scope".

---

## 10. Audit requirements

**Rules (APPROVED 2026-12-07 for the new actions, R-4, §0d; the mechanism already exists):**

- Every successful change writes its audit row **in the same transaction** (`AuditService.record(tx)`).
- Every denial is written with outcome `DENIED` and a `reason_code` (`recordOutsideTransaction`). The action is the attempted action (e.g. `role.assign` DENIED).
- `department_id` is filled whenever a department is involved, so the trail can be searched by department.
- Metadata is allow-listed per action (Phase 5 mechanism). Values are never free-form objects and never secrets.
- Audit storage remains **append-only by grants and triggers, not cryptographically immutable** (AD-09).
- Membership and department-role changes also write `department_membership_history` rows in the same transaction (D-6). The history table complements the audit trail; it does not replace it.
- Audit records are read only by `AUDITOR` (Q-15, D-2b), through the Phase 9 API.

**Metadata table amended to the implementation (decision 2026-12-08, Phase 6 final verification, finding B-2).**

- **Source of truth:** the keys below are those in `METADATA_ALLOW_LIST` (`backend/src/security/audit/audit.service.ts`). That list is authoritative.
- **History:** the 2026-12-07 version of this table proposed different names. The differences and what they mean are listed under the table.
- **Common keys:**
  - any denial row may also carry `permission`, the permission that was checked;
  - the target user is always the row's `resource_id`, with resource type `USER`.

| Action | Outcomes | Allow-listed metadata (as implemented) | In AS §2.2? |
|---|---|---|---|
| `department.create` | S / D | `code`, `name` | yes |
| `department.update` | S / D | `fields` (names of the changed fields), `nameBefore`, `nameAfter`, `descriptionBefore`, `descriptionAfter` (only when the request contains `description`; added 2026-12-08) | yes |
| `department.deactivate` / `department.reactivate` | S / D | `reason` | yes |
| `department.read` | D only | `permission`, `departmentId` | yes (approved 2026-12-07) |
| `department.membership_add` | S / D | `membershipId`, `departmentId`, `userId`, `reinstated` | yes |
| `department.membership_end` | S / D | `membershipId`, `departmentId`, `userId`, `reason`, `cause` (`MANUAL` / `USER_DEACTIVATED`), `rolesRevoked`, `primaryCleared` | yes |
| `role.assign` | S / D | `role`, `departmentId`, `assignmentId`, `rolesBefore`, `rolesAfter` | yes |
| `role.revoke` | S / D | `role`, `departmentId`, `assignmentId`, `reason`, `cause` (`MANUAL` / `MEMBERSHIP_ENDED` / `USER_DEACTIVATED`), `rolesBefore`, `rolesAfter` | yes |
| `user.provision` (extended) | S / F / D | `stage`, `username`, `idpError`, `departmentId`, `roles` | yes |
| `user.provision_retry` | S / F / D | `stage`, `idpError`, `linkedExisting`, `mismatch` (D-12b) | yes |
| `user.update` | S / D | `fields` (names of the changed fields), `primaryDepartmentBefore`, `primaryDepartmentAfter`, `self` (PATCH `/me`), `idpSyncPending` (allowed; not written today) | yes |
| `user.read` | D only | `permission`, `departmentId` | yes (approved 2026-12-07) |
| `user.credential_reset` | S / F / D | `actions`, `idpError` | yes |
| `user.idp_sync` **[new]** | S / F / D | `enabled`, `emailSynced`, `idpError` | yes (added to AS §2.2) |
| `user.idp_sync_failed` | F | `operation` (`deactivate` / `activate` / `email` / `end_session`), `idpError` | yes |
| `user.deactivate` (extended) | S / D | `reason`, `sessionsEnded`, `idpSyncPending`, `membershipsEnded`, `rolesRevoked`, `primaryCleared` (D-15) | yes |
| `user.activate` | S / D | `reason`, `idpSyncPending`; nothing restored (D-15) | yes |
| `system.bootstrap_super_admin` | S / F / D | `username`, `stage`, `idpError` | yes |

**Differences from the 2026-12-07 proposal, and what each means:**

- **`changedFields` → `fields`** (`department.update`, `user.update`): the same content, a list of the changed field names.
- **`department.update` before and after values:**
  - the name is always recorded with its values (`nameBefore` / `nameAfter`);
  - **since 2026-12-08 (approved enhancement)**, a request that contains `description` also records `descriptionBefore` and `descriptionAfter`. A cleared description is `null`, and the stored, trimmed value is the one recorded;
  - **both values are recorded complete, up to 2000 characters each** (the API maximum). This is the only exception to the 500-character limit on audit metadata strings (`LONG_STRING_LIMITS`, approved 2026-12-08). A value above 2000 characters is refused, never cut; the API already rejects such a description with 400. "Characters" are Unicode code points, the unit of the API validator and of `VARCHAR(2000)` (Unicode defect fix, 2026-12-08): 2000 emoji or other astral characters are recorded whole. To hold the largest such row (about 17.3 KB in 4-byte characters), the database limit on audit metadata was raised from 8192 to 32768 bytes (migration `20261208000000_audit_metadata_size_limit`).
- **`rejoined` → `reinstated`** (`department.membership_add`): the same meaning (D-5a: an ENDED membership row was reinstated).
- **`role.assign`:**
  - `before`/`after` are named `rolesBefore`/`rolesAfter`: the user's active role labels, `ROLE@departmentId` or `ROLE`;
  - the target user is the row's `resource_id`, not a `userId` key;
  - `assignmentId` is added.
- **`user.update` `emailChanged`:** not a separate key. An email change appears as `"email"` in `fields`.
- **`user.update` `idpSyncPending`:** allowed but not written. A failed Keycloak email update writes its own `user.idp_sync_failed` row (`operation: "email"`). `idpSyncPending` is derived from that row on reads (BL-P5-01).
- **`user.idp_sync` `operation`:** this key belongs to `user.idp_sync_failed`. A `user.idp_sync` row, which is always a full re-sync, records `enabled` and `emailSynced` instead.
- **Additions not in the proposal:**
  - `membershipId`, `assignmentId`, `primaryCleared`, `sessionsEnded`, `stage`, `actions`, `self` and `permission`;
  - the DENIED-only `user.read` / `department.read`;
  - `user.provision_retry`, with D-12b `mismatch` and `linkedExisting`.
- **`system.bootstrap_super_admin`:** also records `stage` and `idpError`. A refused bootstrap (`SUPER_ADMIN_EXISTS`) is audited DENIED.

---

## 11. Phase 5 dependencies and backlog

### 11.1 Phase 5 code that Phase 6 must change

**Kept unchanged:**
- `TokenVerifierService` and `JwtAuthGuard` (except BL-P5-02, approved as D-12a);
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
| `modules/users/user-provisioning.service.ts` | `provision` takes department and roles in TX1; `deactivate` gains the last-SA check, the advisory lock, and ending all memberships and revoking all roles with history rows (D-15); `activate` changes status only (D-15). PENDING handling unchanged (D-21 DEFERRED: the `NOT_ACTIVE` refusal stays) | API §4, AZ §6.2 rule 4, D-8, D-15 |
| `platform/identity-provider/*` | New port methods: `sendRequiredActionsEmail` (`UPDATE_PASSWORD` only in Phase 6, D-9), `updateEmail`; existing methods untouched. No group-membership method (SEC-MFA) | API §4, BL-P5-01/12 |
| `cli/users.ts` | Optional `--department` and `--role`; new `bootstrap-super-admin` and `sync-idp` commands | D-7, BL-P5-01 |
| `security/audit/audit.service.ts` | Allow-list additions (§10) | RBAC-008 |
| B-AUTH-12 | Becomes T-AUTHZ-20 (checks `@Public` **or** `@RequirePermission`) | RBAC-007 |

**Every Phase 5 authentication behaviour stays the same,** including 401/403/503 codes, session handling and audit, except the two approved changes BL-P5-02 (D-12a) and BL-P5-05 (D-12), plus D-12b retry matching. The full B-AUTH and B-KC suites must stay green at every checkpoint.

### 11.2 Backlog items (PS §8)

| Item | Proposal | Status |
|---|---|---|
| BL-P5-01 No re-sync after failed Keycloak update | `identity-sync` endpoint and CLI `sync-idp`; list users whose latest `user.idp_sync_failed` has no later success, **derived from `audit_events`** (no change to the approved `users` table). Alternative: a persisted `idp_sync_pending` column, which would amend approved §4.2 | **APPROVED (D-12, 2026-12-07).** Internal audit read approved under the Q-15 clarification (§0c.5); grants nobody `audit:read` |
| BL-P5-02 Tokens without `sid` | **Reject** access tokens without `sid` (401 `AUTH_TOKEN_INVALID`). Changes Phase 5 verifier behaviour. Today's Keycloak browser tokens always carry `sid`, so no current client is affected | **APPROVED (D-12a, 2026-12-07)**; **changes Phase 5 behaviour.** Token-verification tests and docs updated during implementation (M3) and M0 |
| BL-P5-03 Insider risk in retry linking | Phase 6: require username and email to match too when linking at retry. Otherwise the user stays PENDING_PROVISIONING and the mismatch is audited. Phase 10: restrict realm admins, monitor admin events | **APPROVED (D-12b, 2026-12-07)**; changes Phase 5 retry linking |
| BL-P5-04 Throttling | — | DEFERRED, Phase 10 (PS) |
| BL-P5-05 Dead session-ownership check | Look the session up by `session_id` alone; a session owned by another user → 403 `SESSION_ENDED`, audited | **APPROVED (D-12, 2026-12-07)**; small Phase 5 change |
| BL-P5-06 Dev data leftovers | — | DEFERRED, Phase 10 (PS) |
| BL-P5-07 Production IdP, key rotation | — | DEFERRED, Phase 10 (PS) |
| BL-P5-08 Real database outage | — | DEFERRED, Phase 10 (PS) |
| BL-P5-09 Keycloak outage against real Keycloak | Test during deactivate and activate | **APPROVED (D-12)** |
| BL-P5-10 Concurrency | Two deactivations; plus the new last-SA races | **APPROVED (D-12)** |
| BL-P5-11 Lifecycle edge cases, CLI | Tests | **APPROVED (D-12)** |
| BL-P5-12 Production onboarding | Endpoint only (`credential-reset`, `UPDATE_PASSWORD` only; `CONFIGURE_TOTP` moves to SEC-MFA, D-9); SMTP stays Phase 10 | **APPROVED (D-12): endpoint only, `UPDATE_PASSWORD` only** |
| BL-P5-13 T-INT-11 strictness | — | DEFERRED, Phase 10 (PS) |
| BL-P5-14 Tests leave users ACTIVE | Fixtures deactivate their users | **APPROVED (D-12)** |

---

## 12. Implementation milestones: corrected implementation plan (C13-12)

**Status: APPROVED by the product owner on 2026-12-07 (C13-12), subject to the boundaries in §0e.** Milestones run in order, M0 first; each ends with a report and a stop for review, and M1 also stops between Part A and Part B.

**Revision history:**
- **2026-12-07, first correction:** the D-15 account-deactivation change moves from M7 to M5, as G-2 requires (M0b §7, §15 C-7). G-2 rejects at commit any DEACTIVATED user who still holds a primary department, an ACTIVE membership or an active grant. The Phase 5 `deactivate` doesn't yet end memberships or revoke grants, so it would fail for any user holding one. Memberships can first exist in M5. The approved decisions of §0c are placed: D-12a and BL-P5-05 in M3; D-7 bootstrap in M6; P-14 (including the stricter retry rule), D-12b, BL-P5-01 (with the internal audit read, §0c.5) and BL-P5-12 in M7.
- **2026-12-07, third correction (product owner's review, Option B):** all Phase 6 testing moves to an isolated test stack with its own PostgreSQL server and Keycloak test realm (§12.1, PHASE_6_TEST_ISOLATION_DESIGN.md); M1 gains Part A (test environment and Phase 5 baseline). No milestone added or renumbered. **Isolation design revision 2:** resource-checked launcher, stubs instead of the dev object store and ClamAV, exact guarantees and limitations, Keycloak test lifecycle.
- **2026-12-07, second correction (product owner's review):** the migration authorization boundary (§12.1), the testing framework (§12.2) and the milestone review and Git policy (§12.3) are written down; M0 now precedes M1 (§12.0); the Super Admin lock rule is made explicit (§12.4); milestone numbering corrected (§12.0, note).

### 12.0 Milestones

| # | Milestone | Content | Depends on | Acceptance criteria |
|---|---|---|---|---|
| **M0b** | **Final schema and migration design review** (D-13 condition C13-11) | A written design, for review only (M0b document). **No `schema.prisma` edit, no migration file, no migration run** | D-13, D-14, D-6, D-15 (all approved) | **Done: approved 2026-12-07** |
| M0 | Record decisions | Update the design documents listed in §15 so they agree with every approved decision (Q-15, D-1…D-21, D-5a, D-8a, D-7a/b/c, D-12a/b, P-14, M0b, the §0d rules R-1…R-13 and R-11a, C13-12), and record B-06 as an accepted deviation in TESTING_STRATEGY (§12.2). Documents only | C13-12 approved | Every §15 document updated; no remaining contradiction with an approved decision (cross-check list in the milestone report); product owner's review |
| M1 | Schema | `schema.prisma`; migration `…_departments_and_roles` (4 enums, 5 tables including `department_membership_history`, `users.primary_department_id`, triggers, guards G-1…G-3, column grants, role seed); `database/src/index.ts` exports. **Part A:** isolated test stack (Option B, §12.1) and the Phase 5 baseline on it, then a review stop. **Part B:** the migration gates in §12.1, in order | **M0; M0b approved; C13-12 approved;** first start of the test stack separately authorized | **Part A:** test stack running only after authorization; preflight passes; Phase 5 migrations, database suite, drift check and Phase 5 backend suites green on the test stack; dev and existing test databases and the dev realm untouched. **Part B:** gate 1 typecheck passes; gate 3 atomicity passes on `abhilekh_phase6_migration_test`; the M0b §12 database tests pass there (as `abhilekh_app`, and as owner where required); drift clean against the test shadow; T-DB-01…04 and T-DB-12 green; T-INT-11 table list updated. Development database **not** migrated |
| M2 | Authorization core | `security/authorization/`: `Role` (including `AUDITOR`, PLATFORM), permission catalogue with scope types (including `audit:read`, Q-15), `PERMISSION_MATRIX`, escalation rules, `CASE_ROLE_MATRIX`, eligibility function with the D-3 read-only rule, policy interfaces (D-11). Pure code | M0 | Unit test for every matrix cell; `audit:read` held by `AUDITOR` only; no admin role holds a case or document permission; department roles never hold `ALL`; D-3 eligibility tests (§13.2 M2) |
| M3 | Actor enrichment | Resolver, Actor, startup role check, `/me`; **D-12a** (tokens without `sid` → 401 `AUTH_TOKEN_INVALID`); **BL-P5-05** (session-ownership check) | M1, M2 | B-AUTH-01…13 and B-KC-01…10 green **on the test stack** (B-KC in realm `abhilekh-test`), with the token-verification tests updated for D-12a; §13.2 M3 tests green |
| M4 | Permission guard | `PermissionGuard`, `@RequirePermission`, declarations on existing routes | M3 | **Checkpoint A:** T-AUTHZ-20 route coverage green; NOROLE → 403 on every admin route; full Phase 5 regression green |
| M5 | Departments and memberships, **the Super Admin lock helper, and the D-15 deactivation change** | Department and membership service, controller, `AdminPolicy` (department part), audit. **The reusable Super Admin advisory-lock helper and last-SA check** (M0b §9.4, §12.4 here). **`user-provisioning.service.ts` `deactivate`:** takes the lock, runs the last-SA check, then ends every ACTIVE membership (`USER_DEACTIVATED`), revokes every active grant (`USER_DEACTIVATED`), clears the primary department, writes history and audit rows, in one READ COMMITTED transaction. `activate` keeps writing status only (D-15). Reached through the existing Phase 5 service and CLI paths; the HTTP routes come in M7. PENDING handling unchanged (D-21 deferred) | M4 | T-DEPT-01…03 (department and membership parts); D-15 service-level tests; last-SA deactivation → 409 `LAST_SUPER_ADMIN` with nothing changed; concurrent mutual SA deactivation → exactly one succeeds; Phase 5 deactivate and activate regression green with G-2 in place |
| M6 | Role assignments and bootstrap | `RoleAssignmentService`; **`bootstrap-super-admin` CLI as approved in D-7, D-7a, D-7b, D-7c** (M0b §16). **Both reuse the M5 lock helper; no second locking implementation** | M5 | T-AUTHZ-13, 14; concurrent mutual SA revoke → exactly one succeeds; M0b §16 bootstrap tests (no HTTP route; refused for ACTIVE or PENDING_PROVISIONING SA; refused for existing username or email; two concurrent runs → one succeeds; Keycloak failure → PENDING, completed by `retry`; no secret in output); a code check that the lock key is defined once |
| M7 | Users HTTP API | Controller; provisioning with department and roles (D-10 platform-only); PATCH with **P-14**; SA-only deactivate and activate routes calling the M5 service (D-8, D-8a); `PATCH /me` and SA-only primary-department change (D-20); retry under **P-14** with **D-12b** matching; credential reset (**BL-P5-12**, `UPDATE_PASSWORD` only); identity sync (**BL-P5-01**, with the internal audit read of §0c.5); BL-P5-09, 10, 11, 14 | M6 | T-USER-01/02; T-DEPT-03; D-15 and D-8a HTTP tests; D-20 tests; P-14 tests including retry; D-12b mismatch test; BL-P5 tests (§13.2 M7) |
| M8 | Generated suite and docs | Persona fixture; T-AUTHZ-01 persona × endpoint suite for every Phase 6 route; PROJECT_STATUS, TESTING_STRATEGY and TRACEABILITY_MATRIX updated with results | M1–M7 | **Checkpoint B:** every suite green (run sequentially); `total` matches visible rows per persona; Phase 6 review by the product owner |

**Dependency graph:**

```text
M0b (approved) ──┐
C13-12 approval ─┴─► M0 ─┬─► M1 ─┐
                         └─► M2 ─┴─► M3 ─► M4 ─► M5 ─► M6 ─► M7 ─► M8
```

M1 needs M0, the M0b approval and the C13-12 approval. M1 and M2 are independent of each other and both follow M0; either may be done first, one at a time, each with its own review stop (§12.3).

**Numbering note.** The earlier plan had M8 (MFA group sync) and left the number unused when D-9 deferred MFA to SEC-MFA, so the list jumped from M7 to M9. The gap had no other purpose and no document outside this proposal referred to Phase 6's M8 or M9. The generated-suite milestone is therefore **renumbered M9 → M8**; all references in this document follow. No milestone was added. SEC-MFA keeps its name (§12.5).

Each milestone ends with typechecks and the relevant suites, run **sequentially** on the 16 GB development machine. **From M1 on, every database and integration suite runs on the isolated test stack only (§12.1).**

### 12.1 Migration authorization boundary and the isolated test environment (Option B)

**Test environment (product owner's choice, 2026-12-07: Option B).** All Phase 6 database, migration and backend-integration testing runs on a **separate test stack**: Compose project `abhilekh-test` with its own PostgreSQL server (`postgres-test`, volume `pg_test_data`, `127.0.0.1:5433`) and its own Keycloak (`keycloak-test`, realm `abhilekh-test`, `127.0.0.1:8081`), on its own Docker network, with test-only credentials in `.env.test`. Full design, isolation layers, workflow and limitations: **[PHASE_6_TEST_ISOLATION_DESIGN.md](PHASE_6_TEST_ISOLATION_DESIGN.md), revision 2: design APPROVED by the product owner on 2026-12-07** (design only; nothing created or implemented).

- Test databases (test server only): **`abhilekh_phase6_migration_test`** and the Prisma shadow **`abhilekh_phase6_migration_shadow`**.
- **The existing `abhilekh`, `abhilekh_test`, `abhilekh_shadow` and `keycloak` databases, the development Keycloak and its realm `abhilekh` are untouched by Phase 6 test setup.** No existing suite is run against them in Phase 6.
- Used for: the verified Phase 5 baseline; generating and applying the Phase 6 migration; atomicity testing; the Phase 6 database tests; Prisma drift checks; backend integration tests (including the B-KC tests, now in realm `abhilekh-test` only).
- **Startup only through the launcher** `tools/test-stack/test-stack.mjs` (design §5): it checks Docker headroom and host available memory against fixed thresholds (`db`: 1.5 GiB host available; `full`: 2.25 GiB) and **refuses to start** if they aren't met; starts only the services a run needs (`db` = PostgreSQL only; `full` = PostgreSQL and Keycloak) with their memory limits (256 MiB, 768 MiB) and without downloading images; reports requirements and expected impact; and **never stops, restarts or modifies any development service.** At the measured state (1.0 GB available on 2026-12-07) it would refuse.
- **No dependency on the development object store or ClamAV** (design §4): their readiness checks (the object-store check writes a probe object) run against in-process protocol stubs. `SCAN_MODE` stays `required`; no production code changes.
- **Credential and endpoint isolation** (design §6): test processes are started with an environment built only from `.env.test` (not inherited from the shell; the root `.env` is never read); a process refuses to start if any dev- or container-only variable is present; every process verifies the PostgreSQL server marker `cluster_name=abhilekh-test`, the database allow-list, explicit Prisma URLs, and the Keycloak issuer and realm `abhilekh-test` **before any operation**; the dev ports `5432`, `8080`, `9000`, `3310` are refused. **These are application- and credential-level controls, not network isolation:** a host process can still open a connection to a dev port (design §6.4, L-1).
- **Keycloak test lifecycle** (design §7): realm imported when `keycloak-test` is created; kept across stop and start; reset only by recreating that container (authorized each time); tests delete only their own users, in `abhilekh-test` only.

**C13-12 approval authorizes,** subject to the M1 gates: building the test-stack files (design §9), and, once the stack exists, migration testing on **`abhilekh_phase6_migration_test` and `abhilekh_phase6_migration_shadow` on the test server only.** It does **not** authorize:
- **starting the test stack for the first time** (which creates its network, volume, roles, databases and realm), **resetting `abhilekh_phase6_migration_test`, recreating the test Keycloak, or stopping test containers:** each needs the product owner's explicit go-ahead at the time (design §5, §8); the launcher's resource check must also pass;
- **removing the `pg_test_data` volume:** product owner only;
- **migrating the development database** (`abhilekh`), which needs a **separate explicit approval** from the product owner;
- **migrating any production database;**
- **any operation on the existing development or test databases or the development Keycloak;**
- **destructive operations or deletion of existing project data:** no `migrate reset`, no `docker compose down -v`, no volume or data deletion, no dropping of tables, triggers, constraints, indexes or grants to make a migration pass.

**M1 runs in two parts with a review stop between them:**
- **Part A, test environment:** create the test-stack files; run `test-stack check`; after the product owner authorizes the first start, run the preflight and establish the **Phase 5 baseline** on the test stack (existing migrations applied to the empty test database; existing database suite, drift check and Phase 5 backend suites green there, with the stubs replacing the dev object store and ClamAV). Verify the open points of design §6.4 L-6 (Keycloak storage and import, `cluster_name` visibility, the runner's real memory use). Report, then stop.
- **Part B, schema:** the migration gates below.

**M1 gates (Part B), in order:**
1. **Regenerate the Prisma Client from the approved schema and typecheck the backend before writing the migration** (M0b §15 C-5). This runs in a scratch copy first. If Phase 5 code fails to compile, it is reported, with the impact and a proposed fix, before any Phase 5 change.
2. Write `schema.prisma` and the migration (Part 1 generated against the **test shadow** database, Part 2 hand-written, M0b §10).
3. **Prove migration atomicity on `abhilekh_phase6_migration_test`** (M0b §15 C-6, §12): a deliberately broken copy fails and leaves nothing behind, then is marked rolled back (no reset). Then apply the real migration and run the M0b §12 database tests and drift checks there.
4. **Stop.** The development database is migrated only after the product owner's separate approval, given after gates 1–3 have passed and been reported.

The earlier point about the harness resetting `abhilekh_test` is withdrawn: under Option B no Phase 6 test touches `abhilekh_test`.

### 12.2 Testing framework (B-06, accepted deviation)

- **Phase 6 keeps the existing `node:test` runner** (backend README B-06: compiled with `tsc`, tests run by `node:test` on the compiled output), to stay compatible with Phase 5.
- **B-06 is an accepted deviation** from TESTING_STRATEGY and BACKEND_DESIGN §4, which name Jest. It is recorded in TESTING_STRATEGY in M0.
- **Supertest may be used for HTTP integration tests where appropriate,** under `node:test`, without changing the runner. It is not yet a dependency: adding it is a pinned dev dependency, proposed with its exact version in the milestone report of the first milestone that needs it.
- **The project is not migrated to Jest in Phase 6.**

### 12.3 Milestone review and Git policy

At the end of **every** milestone:
1. Run the required tests and checks (typecheck, the milestone's suites, the regression suites named in its acceptance criteria), sequentially.
2. Report the files changed and the implementation details.
3. Report the test results as actually run, and any unresolved issue or defect (with its impact and a proposed correction, never a silent change to accepted behaviour).
4. **Stop for the product owner's review before starting the next milestone.**

**Git:**
- **No automatic commits.** Every commit needs the product owner's explicit approval.
- **No push to GitHub or any remote** unless the product owner explicitly authorizes it.

### 12.4 Super Admin lock protocol (rule for every SA-reducing operation)

- **M5 introduces one reusable helper** that takes `pg_advisory_xact_lock(SUPER_ADMIN_LOCK_KEY)` as the transaction's first statement and runs the last-SA count of M0b §9.4 under it. `SUPER_ADMIN_LOCK_KEY` is defined once.
- **M6 reuses this helper** in `RoleAssignmentService` and the bootstrap CLI. No duplicate locking logic is written.
- **Every operation that can remove the last active Super Admin uses the same protocol:**

| Operation | Milestone | Why it can remove an active SA |
|---|---|---|
| Account deactivation (service, CLI and later the HTTP route) | M5 (route M7) | D-15 revokes all grants, including `SUPER_ADMIN` |
| Revoking a `SUPER_ADMIN` grant | M6 | Removes the role directly |
| Bootstrap (D-7) | M6 | Doesn't remove an SA, but takes the same lock so the "no SA exists" check and a concurrent deactivation or revocation are serialized |

  Ending a membership and deactivating a department can't remove an SA (`SUPER_ADMIN` is a PLATFORM grant with no department). Deactivating a PENDING_PROVISIONING user stays refused (D-21) and the last-SA count includes only ACTIVE users. A new operation that could reduce the set of active SAs must use the helper; the M8 review checks this.

### 12.5 Separate security milestone SEC-MFA (outside Phase 6; D-9)

Not scheduled and not approved for implementation. Recorded so it isn't lost:
- keep the `mfa-required` group (or a role mapping, since Keycloak's conditional authenticators may be role-, attribute- or credential-based; to verify against Keycloak 26.8.2) in sync with SA, AUD and DA grants;
- the conditional OTP browser flow;
- a realm-apply script, because the realm import runs only on first start;
- `CONFIGURE_TOTP` in onboarding and credential-reset emails;
- B-KC MFA tests; TRACEABILITY AUTH-009 points here.

It needs its own design, its own realm-change approval and its own placement in the plan.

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
| M1 database (as `abhilekh_app`, plus owner for triggers) | Code pattern and immutability; `lower(name)` unique; membership UQ allows several departments and rejects a duplicate pair; ended CHECKs; department role without membership → 23503 (composite FK); platform role with a department → 23514; same role in two departments → allowed; duplicate active grant → 23505; re-grant after revoke → allowed; revoke-once trigger (app and owner); column grants (cannot re-point membership, cannot change `role_code`); no DELETE on any new table; role seed equals 8 rows; primary department must be the user's own membership; **`department_membership_history`** (D-6): INSERT and SELECT work as `abhilekh_app`; UPDATE, DELETE and TRUNCATE rejected for `abhilekh_app` **and** owner; supplied `occurred_at` overridden; history row with a mismatched (user, department) pair → 23503; role event without `role_assignment_id` → 23514; drift and T-DB-04 clean |
| M2 unit | Every `PERMISSION_MATRIX` cell; **`audit:read` is held by `AUDITOR` and by no other role, in particular not `SUPER_ADMIN` or `DEPARTMENT_ADMIN` (Q-15)**; no admin role holds any case or document permission; department roles never hold `ALL`; escalation table (actor role × target roles × requested role); `CASE_ROLE_MATRIX` cells (AZ §7.1); eligibility pairings (Q-02); **D-3 eligibility: a role in an INACTIVE department yields read-only, never write, assignment, upload or version**; `hasInDepartment` never true for a department the actor has no role in, nor for a role held only in an inactive department; **AUD holds no permission except `audit:read` and self-service (D-2b)**; `user:deactivate` and `department.member:add-existing` held by SA only (D-8, D-5) |
| M3 | B-AUTH-01…13 and B-KC-01…10 regression; Actor excludes ended memberships and inactive departments from `departmentRoles`; roles in an inactive department appear only in `readOnlyDepartmentRoles` (D-3); revoked role gone on the next request; startup refuses on role mismatch; T-AUTHZ-15 (forged token roles); **D-12a:** a token without `sid` → 401 `AUTH_TOKEN_INVALID` (existing token-verification tests updated accordingly); **BL-P5-05:** a session owned by another user → 403 `SESSION_ENDED`, audited |
| M4 | T-AUTHZ-20 route coverage; NOROLE → 403 on every admin route; undeclared probe route → denied; no Phase 6 route declares `audit:read` (the audit API is Phase 9) |
| M5 | T-DEPT-01 (create, update, duplicate 409, code immutable); T-DEPT-02 (add, end, roles revoked in **that** department only, other memberships untouched, account status untouched, primary cleared, history rows written); end without reason → 400 (D-8); T-DEPT-04 (deactivation keeps rows, blocks new memberships and grants, removes DA powers there); DA1 → D2 resources = 404; **D-5:** SA adds an existing user → 201; DA1 adds an existing user (even one in D2 that DA12 administers) → 403; DA1 provisions a new user into D1 → 201; **D-5a:** DA1 reinstates an ENDED D1 membership → 403, SA → 200 with a `MEMBERSHIP_REINSTATED` history row and no role restored; AUD → 403 on `GET /departments` and `GET /users` (D-2b); **D-15 at service level (moved from M7):** deactivating a user with memberships and grants ends all memberships and revokes all grants with cause `USER_DEACTIVATED`, clears the primary department, writes history and audit rows and commits under G-2; deactivating the last SA → 409 `LAST_SUPER_ADMIN` with nothing changed; activation writes status only; **R-13 (D-21 deferred):** ending a membership of a `PENDING_PROVISIONING` user → 409 `NOT_ACTIVE`, nothing changed, audited DENIED; **R-11a (rule 15):** SA adds or reinstates a membership for a `PENDING_PROVISIONING` user → 409 `NOT_ACTIVE`, no row and no history written, audited `department.membership_add` DENIED; **R-11a exception:** provisioning a new user into a department still writes that user's membership (and its history row) while the user is PENDING |
| M6 | T-AUTHZ-13 (DA1 grants DA; grants in D2; edits DA2 or SA; changes own roles → 403 each); T-AUTHZ-14 (last SA → 409; self → 403); concurrent mutual SA revoke and mutual SA deactivate → exactly one succeeds; bootstrap refused when an ACTIVE or PENDING SA exists; two concurrent bootstraps → one succeeds; T-USER-02 audit before and after; **R-13 (D-21 deferred):** revoking a role of a `PENDING_PROVISIONING` user → 409 `NOT_ACTIVE`, nothing changed, audited DENIED; **R-11a (rule 15):** granting any role class (platform, DA, operational) to a `PENDING_PROVISIONING` user through `RoleAssignmentService` → 409 `NOT_ACTIVE`, no row written, audited `role.assign` DENIED, also when the caller is an SA; **R-11a exceptions, tested separately:** provisioning TX1 writes the requested roles for the user it inserts; bootstrap writes its one `SUPER_ADMIN` grant for its new PENDING user; a code check that the PENDING refusal in `RoleAssignmentService` and the membership service has no bypass parameter |
| M7 | T-USER-01; T-DEPT-03; primary department (D-14): change to another ACTIVE membership → 200; to an ENDED membership or another user's department → 422 `NOT_A_MEMBER`; changing it changes no authorization decision; MULTI persona: DA1 can't update or reset MULTI (403 `CROSS_DEPARTMENT_USER`), DA12 can; **no DA can deactivate any user (403), SA can (D-8)**; **D-15:** SA deactivates MULTI → both memberships ENDED, all grants revoked with cause `USER_DEACTIVATED`, primary cleared, history and audit rows present, nothing deleted; next request refused; **D-8a:** DA reactivates → 403, SA → 200; **reactivation → ACTIVE with zero ACTIVE memberships, zero active grants and a NULL primary department; every ended and revoked row unchanged; NOROLE-like 403s (§0b.9)**; **D-21 (deferred):** SA deactivates a PENDING user → 409 `NOT_ACTIVE` as in Phase 5; **R-11a and R-13 over HTTP:** `POST …/memberships`, `POST …/role-assignments`, `…/memberships/{id}/end` and `…/role-assignments/{id}/revoke` on a PENDING user → 409 `NOT_ACTIVE` with nothing changed and a DENIED audit row; `POST /users` with a department and roles still creates the PENDING user's membership and grants (exception); a provisioning retry adds no membership or role; **D-20:** user changes own primary via `PATCH /me` → 200; DA12 sets `primaryDepartmentId` for MULTI → 403; SA → 200; value pointing at an ENDED or foreign membership → 422; deactivating the last SA → 409 with nothing changed; DA1 sees only D1 data of MULTI; T-AUTHZ-16 mass assignment; D-10 (platform-only user holds only its platform permissions); **P-14 retry:** DA1 retries a PENDING user whose only ACTIVE membership is in D1 → allowed; a PENDING user also in D2 → 403 `CROSS_DEPARTMENT_USER` (DA12 → allowed); a platform-only PENDING user → DA 403, SA allowed; **D-12b:** retry with a Keycloak account whose username matches but email differs → stays PENDING_PROVISIONING, mismatch audited; BL-P5-01 (identity sync; the internal audit read exposes no audit content and no route declares `audit:read`), 09 (real Keycloak outage), 10, 11, 12 (error without SMTP; `UPDATE_PASSWORD` only), 14 |
| M8 | T-AUTHZ-01 generated persona × endpoint suite for every Phase 6 route; `total` matches visible rows per persona |

**Not in Phase 6** (need cases, documents or the audit API, §1.2): T-AUTHZ-02…07, 08 (case part), 10–12, 17–19, 21 (Phase 9), 22, 24–26. Their scheduling in TS and TRACEABILITY moves to Phases 7–8. MFA tests move to SEC-MFA (D-9).

---

## 14. Decision register

### 14.1 D-1 … D-12

| # | Question | Recommendation | Status |
|---|---|---|---|
| **D-1** | Is the AZ §6.1 admin matrix approved under Q-01? | Approved in accordance with Q-01, with the role boundaries recorded at the top of this document. The amendments were approved separately (D-2b, D-5, D-5a, D-8, D-8a, D-10, D-18, D-20); P-14 approved 2026-12-07 (§0c.6) | **APPROVED (product owner, 2026-12-06)** |
| **D-2** | Q-15: who reads audit records? | Only the platform-level `AUDITOR` role; SA and DA get no automatic audit reading; audit API deferred to Phase 9; Phase 6 defines the role and `audit:read` | **APPROVED (Q-15, product owner, 2026-12-06)** |
| **D-2b** | Besides audit records, may AUD read in Phase 6 **user identity fields** (`user:read`, platform-wide) and **department names and codes** (`department:read`), as AZ §6.1 shows? Q-15 doesn't cover these. They let an auditor resolve names in audit filters | **Revised:** withdraw these Auditor reads, so that `AUDITOR` holds `audit:read` (plus self-service) only, matching D-1's "audit-reading permission only". Phase 9's audit API can show the actor username already stored in each audit row and resolve department names under `audit:read`, so the auditor still sees who and where without a general user or department read | **APPROVED (product owner, 2026-12-06), §0.1:** only `AUDITOR` reads audit records; no general department or user directory access; information inside an authorized audit record may be displayed with it; API in Phase 9 |
| **D-3** | Do existing case members keep **read** access to a deactivated department's cases? AZ §6.3 (eligibility requires an ACTIVE department) conflicts with DB §4.4 and T-AUTHZ-08 (members keep reading) | Reads continue for existing case members; new work, uploads and administration stop. Amend AZ §6.3. **Doesn't block Phase 6**: the Actor carries both statuses; must be decided before Phase 7 | **APPROVED (product owner, 2026-12-06), §0.2:** existing individually authorized case members keep read-only access; nothing new through the inactive department; no department-wide case access |
| **D-4** | Q-17: multiple ACTIVE memberships | Allowed, with the principles in P-8 | **APPROVED (product owner, 2026-12-06)** |
| **D-5** | May a DA add to their department a user who belongs to other departments? | A DA may add only users already within their scope: users with an ACTIVE membership in another department **that the same DA administers**, or users they provision. Adding someone from outside their scope (including users with no membership) needs an SA. Reason: otherwise a DA could browse or pull in any user in the platform | **APPROVED (product owner, 2026-12-06), §0.3, in a stricter form:** only SA creates the first membership connecting a user to another department; DA manages users and memberships within their authorized department under the provisioning and membership rules. Re-join: D-5a |
| **D-6** | Is membership join and leave history in `audit_events` enough? | Yes (IR §7 finding D-03 already lists it as "Accepted"); plus the new `created_at` column for the first join. Now tied to D-13 condition C13-6 ("preserve membership history"): see §14.3 C-3 for the alternative, a separate append-only membership-period table | **APPROVED (product owner, 2026-12-06), §0.4: the separate append-only history table** (§5.5a); final structure in M0b |
| **D-7** | How is the first Super Admin created? | Separate CLI `bootstrap-super-admin` (BE and INFRASTRUCTURE_DESIGN naming), new user only, refused while any ACTIVE or PENDING user holds an active SA grant, advisory lock, `granted_by` NULL, audited. No HTTP route | **APPROVED (product owner, 2026-12-07), §0c.1:** CLI-only, no public HTTP endpoint; **D-7a** new user only (existing username or email refused); **D-7b** refused while an ACTIVE or PENDING_PROVISIONING SA exists; **D-7c** break-glass recovery when no SA exists, under the administrative controls, advisory lock and audit logging. Recorded limitation: password-only sign-in for the initial SA until SEC-MFA (D-9) |
| **D-8** | May a DA deactivate the whole account of a user who also belongs to another department? | No. P-14: account-wide actions (deactivate, activate, profile and email, credential reset, identity sync) need authority over all the target's ACTIVE departments; otherwise an SA. Ending the membership in the DA's own department is always available | **APPROVED (product owner, 2026-12-06), §0.5, in a stricter form:** only SA deactivates a whole account; DA ends memberships in their own department with a mandatory reason; that never deactivates the account or affects other memberships. Reactivation: D-8a; P-14 for the other account-wide actions approved 2026-12-07 (§0c.6) |
| **D-9** | Keep `mfa-required` in sync and add the conditional OTP flow in Phase 6? | Yes, as a Phase 6 milestone (numbered M8 at the time; that number now belongs to the generated suite, §12.0), after a **separate** realm-change approval. Must be verified against Keycloak 26.8.2 first: AZ §2.1 assumes a group-based condition, while Keycloak's conditional authenticators are role-, attribute- or credential-based to my knowledge, so the group may need a role mapping. The realm import runs only on first start, so a realm-apply script (like `apply-user-profile.mjs`) is needed. If declined: DEFERRED to Phase 10 | **APPROVED TO DEFER (product owner, 2026-12-06), §0.6:** not in Phase 6; separate security milestone SEC-MFA (§12.5) |
| **D-10** | May an SA provision platform-only users (AUD, SA) with no department? API §4 requires `departmentId` | Allow, only for SA, only when every requested role is a platform role (`user:provision-platform`) | **APPROVED (product owner, 2026-12-06), §0.7;** access limited to the explicitly assigned platform permissions; amends API §4 |
| **D-11** | What are "case-level authorization foundations" in Phase 6? | Pure code only: `CASE_ROLE_MATRIX` (AZ §7.1, approved) and the eligibility function (AZ §6.3, approved), unit-tested. No case tables or routes. Case-dependent tests move to Phase 7 | **APPROVED (product owner, 2026-12-06), §0.8:** reusable foundations in Phase 6; case tables and functionality in Phase 7 |
| **D-12** | Which Phase 5 backlog items go into Phase 6? | BL-P5-01, 05, 09, 10, 11, 12 (endpoint), 14; **D-12a** BL-P5-02: reject tokens without `sid` (changes Phase 5 behaviour); **D-12b** BL-P5-03: username and email match on retry. 04, 06, 07, 08, 13 stay in Phase 10 | **APPROVED (product owner, 2026-12-07), §0c.2–§0c.4:** D-12, **D-12a** (no `sid` → 401 `AUTH_TOKEN_INVALID`) and **D-12b** (link only on username **and** email match; otherwise stays PENDING_PROVISIONING, mismatch audited) all approved; BL-P5-12 endpoint only with `UPDATE_PASSWORD` only; 04, 06, 07, 08, 13 kept in Phase 10 |

### 14.2 New decisions found while consolidating

| # | Question | Recommendation | Status |
|---|---|---|---|
| **D-13** | Approve the conceptual database model (`departments`, `department_memberships`, `roles`, `user_role_assignments`, `users.primary_department_id`) | Approved with conditions C13-1…C13-12. The [new] column-level details in §5 (`departments.status_reason`; membership `created_at` and end-reason CHECK; revoke CHECK change for SYSTEM revocations; revoke-once trigger; column-level UPDATE grants; role seed in the migration) are submitted in the M0b schema design | **APPROVED WITH CONDITIONS (product owner, 2026-12-06)**; details **approved with M0b (2026-12-07)** |
| **D-14** | Keep `users.primary_department_id`, as a display default only? | Kept, optional; references the user's own membership; never used for authorization; never restricts memberships; cleared when that membership ends; changeable to another ACTIVE membership after validation | **APPROVED (product owner, 2026-12-06)** |
| **D-15** | Does account deactivation revoke the user's role assignments? AZ §3 says deactivation is "status + reason + audit", but also that on reactivation "role assignments are **not** restored, because revoked rows stay revoked", which only makes sense if deactivation revoked them | Yes: revoke all active grants with cause `USER_DEACTIVATED` (memberships kept). Least privilege: a reactivated account comes back with no powers until re-granted | **APPROVED (product owner, 2026-12-06), §0.9, in a wider form:** all active memberships **and** role assignments end; history preserved; reactivation restores nothing |
| **D-16** | Is category management (`category:manage`, DOC-009 mapped "P6, P8") in Phase 6? | DEFER: case categories with Phase 7 (they need `cases`), document categories with Phase 8 (IMPLEMENTATION_PLAN §10). Phase 6 only defines the permission constant | **APPROVED (product owner), §0b.1:** deferred outside Phase 6 unless a documented dependency exists. None found, so not even the constant is added |
| **D-17** | `DEPARTMENT_INACTIVE`: 409 (API §6) or 422 (API §4)? | 409 everywhere: it is a state conflict, not invalid input | **APPROVED (product owner), §0b.2:** HTTP 409 with `DEPARTMENT_INACTIVE` |
| **D-18** | When a DA views a user who is also in other departments, what do they see? | Identity fields plus memberships and roles in the DA's own departments only; other departments are not disclosed | **APPROVED (product owner), §0b.3:** DA visibility limited to authorized departments |
| **D-19** | Record that Phase 5's "user profile management" and "user administration APIs" tasks (IMPLEMENTATION_PLAN §7) were delivered as services and CLI in Phase 5, with the HTTP API moved to Phase 6 | Record in PS and the plan | **APPROVED WITH SCOPE CONDITION (product owner), §0b.4:** include user-administration APIs where required by the official implementation plan, enforcing the approved authorization boundaries |
| **D-20** | Who may change a user's primary department? D-14 makes it a "preference", which suggests the user; API §4 puts it in the administrator `PATCH /users/{id}` | Both: the user for themselves through a new `PATCH /me` `{ primaryDepartmentId }` (not a self-modification of roles, status or memberships, so rule 1 doesn't apply), and administrators through `PATCH /users/{id}` under P-14. In both cases it must be one of the user's own ACTIVE memberships | **APPROVED (product owner), §0b.5:** the user changes their own; SA may manage it administratively; a DA cannot change another user's preference |
| **D-5a** | May a DA **re-join** (reinstate an ENDED membership of) a user in the DA's own department? | (Earlier recommendation: DA if no other ACTIVE membership) | **APPROVED (product owner, 2026-12-06), §0b.6:** **SA only**, consistent with D-5 |
| **D-8a** | Who may **reactivate** a deactivated account? | SA only | **APPROVED (product owner, 2026-12-06), §0b.7:** **SA only** |
| **P-14** | May a DA perform the remaining account-wide actions (profile or email update, credential reset, identity re-sync, provisioning retry) on a user who also belongs to departments the DA doesn't administer? | Only if the target has at least one ACTIVE membership and every ACTIVE membership is in a department where the DA holds DA; otherwise SA, and 403 `CROSS_DEPARTMENT_USER` | **APPROVED (product owner, 2026-12-07), §0c.6;** rule 3 and D-20 remain in force; §9 retry rule tightened, earlier rule withdrawn |
| **Q-15 clarification** | May BL-P5-01 read audit records internally to find users needing identity re-sync? | Yes, as an internal service query with no route and no user-facing audit reading | **APPROVED (product owner, 2026-12-07), §0c.5;** grants no user or DA audit reading; only `AUDITOR` reads audit records; SA and DA get no automatic audit reading |
| **D-21** | May a `PENDING_PROVISIONING` user be deactivated? Phase 5 refuses (`NOT_ACTIVE`), yet such a user can hold memberships and roles from provisioning | (Earlier recommendation: allow, SA only) | **DEFERRED (product owner, 2026-12-06), §0b.8:** pending review of the Phase 5 provisioning workflow; Phase 5 code and behaviour unchanged. **Widened 2026-12-07 (R-13, §0d.2):** ending memberships and revoking roles of a PENDING user are deferred with it; they return 409 `NOT_ACTIVE` |
| **R-1…R-12** | The remaining PROPOSED design rules: scope §1.1; P-12; P-13 and rule 6; P-15 and §10; §3.6 (four rows); §4.3 catalogue; rules 1, 2, 3, 4, 8, 9 | Approve each, as recommended in the rule-by-rule review | **APPROVED (product owner, 2026-12-07), §0d.1**, with the accepted trade-offs recorded there (R-4 audit flooding until Phase 10; R-5 reactivation restores DA powers; R-9 disclosure). The optional R-5 audit addition was not approved |
| **R-13** | May an SA end the memberships or revoke the roles of a `PENDING_PROVISIONING` user? | (Recommendation: approve, or defer with D-21) | **DEFERRED under D-21 (product owner, 2026-12-07), §0d.2:** Phase 5 behaviour unchanged; 409 `NOT_ACTIVE` |
| **R-11a** | Rule 8 refuses grants and memberships only for DEACTIVATED users. Are HTTP additions (outside provisioning and bootstrap) for a `PENDING_PROVISIONING` user also refused with 409 `NOT_ACTIVE`? | No recommendation recorded; product owner's call | **APPROVED (product owner, 2026-12-07), §0d.3, rule 15:** administrative routes refuse with 409 `NOT_ACTIVE`, no state change, audited; narrow exceptions for provisioning TX1 and bootstrap, separately tested, no general bypass. Enforced in the application (the database guards allow PENDING writes); no schema effect |
| **C13-12** | Approve the corrected implementation plan (§12)? | Approve | **APPROVED (product owner, 2026-12-07), §0e,** with the boundaries recorded there; M0 first, review stop after each milestone and at the M1 Part A/B boundary |

### 14.3 Conflicts and open points after the 2026-12-06 approvals

| # | Conflict | Affected | Recommendation |
|---|---|---|---|
| **C-1** | D-1 defines `AUDITOR` as "platform-level audit-reading permission **only**". AZ §6.1 (the matrix D-1 approves) also gives AUD `department:read` (names) and `user:read` (identity fields). The two can't both hold | D-1, D-2b, §7.1 | **RESOLVED** by D-2b (approved): the Auditor reads are removed |
| **C-2** | D-1 approves the matrix "in accordance with Q-01" but doesn't mention the ★ amendments, which narrow DA powers (D-5, D-8, D-18) or widen SA's (D-10) | D-5, D-8, D-10, D-18 | **RESOLVED:** D-5, D-8, D-10, D-18 approved; P-14 approved 2026-12-07 (§0c.6) |
| **C-3** | D-13 requires that membership history be **preserved**. The model keeps one row per (user, department), overwritten on re-join | D-6, D-13 (C13-6), M0b | **RESOLVED** by D-6 (approved): separate append-only history table, §5.5a |
| **C-4** | D-13's condition "prevent duplicate active role assignments within the same membership": the design keys active grants by (user, role, department), not by a membership ID | D-13 (C13-5) | No change needed: there is exactly one membership row per (user, department), so the two are equivalent, and the composite FK ties each department grant to that row. Platform roles have no membership and use the same partial unique key with a NULL department. M0b shows this explicitly |
| **C-5** | D-14 calls the primary department a "preference" and says it must be "changeable"; it doesn't say by whom | D-14, D-20, API §3/§4 | **RESOLVED** by D-20 (approved) |
| **C-6** | D-15 (does deactivation revoke roles?) decides whether `revoke_reason` needs the `USER_DEACTIVATED` code and how reactivation behaves. It shapes the M0b schema and the Phase 5 `deactivate` change | D-15, M0b | **RESOLVED** by D-15 (approved): `USER_DEACTIVATED` code needed; reactivation restores nothing |
| **C-7** | D-3 (case reads in an inactive department) was a conflict between AZ §6.3 and DB §4.4 / T-AUTHZ-08 | Phase 7 | **RESOLVED** by D-3 (approved); AZ §6.3 amended in M0 |
| **C-8** | D-2b allows information *contained within* an authorized audit record. A record holds `department_id`, not the department name. Showing the name would need a department lookup, which D-2b may or may not count as directory access | Phase 9 audit API | Doesn't block Phase 6. Settle in Phase 9 design. Recommendation: allow resolving the IDs found in a record the auditor is reading (no listing, no search) |
| **C-9** | D-3 covers members keeping read access when *their* department is inactive. A Phase 7 case owned by an inactive department may have members from active departments (cross-department pairings, Q-02) | Phase 7 | Doesn't block Phase 6. Recommendation: the whole case becomes read-only for everyone while its owning department is inactive |
| **C-10** | D-5 doesn't say whether re-joining an ENDED membership counts as "creating a membership" | D-5a | **RESOLVED** by D-5a (approved): SA only |
| **C-11** | D-8 is silent on reactivation | D-8a | **RESOLVED** by D-8a (approved): SA only |
| **C-12** | D-15 says "when an account is deactivated", but Phase 5 can't deactivate a PENDING user, who may already hold memberships and roles | D-21 | **DEFERRED** with D-21, together with ending memberships and revoking roles of PENDING users (R-13, §0d.2). Not a security gap in Phase 6: PENDING users are refused by `ActorGuard`, so their rows grant nothing. Doesn't change the M0b schema |
| **C-14** | D-14 requires the primary department to reference "one of the user's actual memberships" and be cleared when it ends. The composite FK enforces the user and department pair, but not that the membership is ACTIVE; an application bug could leave it pointing at an ENDED membership | D-14, D-15, M0b | M0b proposes a deferred constraint trigger enforcing ACTIVE at commit (guard G-1, M0b §7). **RESOLVED:** G-1 approved with M0b (2026-12-07) |
| **C-15** | D-16 approves deferral "unless a documented dependency exists". The earlier proposal still added the `category:manage` constant to Phase 6 | D-16 | **RESOLVED:** no dependency found; the constant is removed from Phase 6 |
| **C-13** | D-15 revokes platform roles too. Deactivating an SA therefore removes that SA grant, and the last-SA rule must count before the cascade | §0.9 step 1, rule 4 | No conflict: handled under the advisory lock. Recorded for completeness |

No conflict was found between the 2026-12-06 approvals and the previously approved Q-01, Q-02, Q-03, Q-04, Q-15, Q-16, Q-27, D-1, D-4, D-13 or D-14. D-5, D-5a, D-8, D-15 and D-20 were approved in **stricter or wider** forms than this proposal recommended; the design follows the approved forms.

### 14.4 Previously approved decisions, unchanged by this proposal

- **Q-01** (matrices, with clarifications);
- **Q-02** (individual cross-department pairings);
- **Q-03** (court grants);
- **Q-04** (case lifecycle);
- **Q-15** (only `AUDITOR` reads audit records; API in Phase 9), approved 2026-12-06;
- **Q-16** (credential setup);
- **Q-27** (self-service);
- **D-4** (multiple memberships), approved 2026-12-06;
- **D-1** (administrative permission matrix, per Q-01), approved 2026-12-06;
- **D-13** (conceptual database model), approved with conditions 2026-12-06;
- **D-14** (primary department as optional default), approved 2026-12-06;
- **D-2b, D-3, D-5, D-6, D-8, D-10, D-11, D-15**, approved 2026-12-06; **D-9** approved to defer (§0);
- **D-16, D-17, D-18, D-20, D-5a, D-8a**, approved; **D-19** approved with scope condition; **D-21** deferred (§0b). Not to be reopened.
- **D-7 (D-7a, D-7b, D-7c), D-12, D-12a, D-12b, P-14** and the **Q-15 clarification** for BL-P5-01, approved 2026-12-07 (§0c).
- **R-1…R-12** (the remaining design rules) and **R-11a**, approved 2026-12-07; **R-13** deferred under D-21 (§0d); **C13-12** approved 2026-12-07 with boundaries (§0e).

No proposal in this document still touches an approved decision: the ★ amendment (P-14) was approved on 2026-12-07, the [new] details that refine D-13 were approved with M0b (2026-12-07), and the remaining design rules were approved on 2026-12-07 (§0d). R-11a (§0d.3) and the implementation plan C13-12 (§0e) were approved on 2026-12-07.

---

## 15. Documents to update after approval

Nothing below has been changed. Each update is made only after approval, in milestone M0.

| Document | Updates |
|---|---|
| AUTHORIZATION_DESIGN | Status line and §12: **Q-15, D-1 and Q-17/D-4 approved** (2026-12-06); §5 roles table with the D-1 role boundaries (`AUDITOR` audit reading only; SA and DA no audit reading and no automatic case or document access); §6.1 header changed from PROPOSED to APPROVED (D-1), `audit:read` row (Q-15), Auditor `department:read`/`user:read` cells removed (D-2b), approved amendments (D-5 SA-only add-existing, D-8 SA-only deactivation and mandatory end reason, D-10) and any later-approved ones (D-18, D-5a, D-8a); `PATCH /me` primary-department rule (D-20); §2.1 MFA row → SEC-MFA (D-9); §2.4 Actor shape, per-department evaluation (P-13) and read-only set (D-3); §3 deactivation ends memberships and revokes roles, reactivation restores nothing (D-15); §6.2 rules 1–14 as approved in §0d (rule 14: PENDING users, D-21 deferred); §6.3 inactive-department read-only rule (D-3); §9 guard mechanics and scope types |
| DATABASE_DESIGN | Status block: §4.4–4.7 and `primary_department_id` **conceptually approved with conditions** (D-13, D-14, 2026-12-06), final column detail as approved at M0b; §4.2 `primary_department_id` row: optional default, never used for authorization, changeable to another ACTIVE membership (D-14); new `department_membership_history` table (D-6), as approved at M0b; `USER_DEACTIVATED` cause (D-15); §4.6 seed note "`AUDITOR` (PLATFORM, Q-15)" updated to approved, seed in migration, SELECT-only grant; §4.2 primary department wording; §4.4 `status_reason`, index; §4.5 `created_at`, CHECK, column grants, multi-membership note (Q-17 resolved); §4.7 revoke CHECK change, revoke-once trigger, column grants; §5 integrity rules |
| API_DESIGN | §3 `/me`, and `PATCH /me` for the primary department (D-20); §4 `POST /users` (D-10), `PATCH /users/{id}` `primaryDepartmentId` SA-only (D-20), deactivate SA-only with cascade (D-8, D-15), activate SA-only (D-8a), PENDING deactivation unchanged (D-21), and membership end and role revoke on a PENDING user → 409 `NOT_ACTIVE` (R-13, D-21), `DEPARTMENT_INACTIVE` 409 (D-17), `identity-sync`, new error codes; §6 `department.member:read`, SA-only add of existing users and reinstatement (D-5, D-5a), mandatory end reason (D-8); **§0c:** `CROSS_DEPARTMENT_USER` and the P-14 rule on profile, email, credential-reset, identity-sync and retry routes; retry rule tightened; 401 `AUTH_TOKEN_INVALID` for tokens without `sid` (D-12a); D-12b retry matching |
| BACKEND_DESIGN | §2/§4 module layout (`security/authorization`, `modules/departments`); §9 advisory lock for SA-reducing operations; bootstrap CLI as approved (D-7, D-7a/b/c); §4 `jest.config.ts` replaced by the B-06 accepted deviation (§12.2); token verification rejects tokens without `sid` (D-12a); D-12b retry linking |
| AUDIT_AND_SECURITY_DESIGN | Audit-read rule: reader is `AUDITOR` only, SA and DA excluded (Q-15); no directory access for auditors, record contents displayable (D-2b); membership history table alongside the audit trail (D-6); §2.2 add `user.idp_sync`; metadata allow-lists (§10); **§0c.5:** BL-P5-01 internal audit read for identity re-sync, granting no audit reading to any user; D-12b mismatch audit; initial SA password-only until SEC-MFA (D-7) |
| TESTING_STRATEGY | **B-06 accepted deviation:** `node:test` stays the runner for Phase 6, Supertest allowed for HTTP tests under it, no Jest migration (§12.2); Phase 6 tests in §13; move case-dependent T-AUTHZ tests to Phases 7–8; T-AUTHZ-08 read-only rule (D-3); MFA tests to SEC-MFA; personas |
| TRACEABILITY_MATRIX | DEPT-005 tests split P6 and P7; DOC-009 (D-16); AUTH-009 → SEC-MFA (D-9); DEPT-003 and RBAC-008 → history table (D-6); RBAC rows' tests; AUD-008 row: `AUDITOR`-only reading (Q-15), role and permission defined in P6, API in P9 |
| IMPLEMENTATION_READINESS | §8: move **Q-15** and Q-17 from Open (§8.2) to Resolved, with the 2026-12-06 decisions; testing row: B-06 accepted deviation (`node:test` runner, Supertest under it, §12.2) |
| IMPLEMENTATION_PLAN | §8 Phase 6: "define the `AUDITOR` platform role and the audit-reading permission" (Q-15), and the schema-design review gate before migrations (D-13, C13-11/12); §11 Phase 9: audit-reading API restricted to `AUDITOR`; §7/§8 note on the user-admin API move (D-19); SEC-MFA as a separate security milestone (D-9); case foundations scope (D-11) |
| SYSTEM_ARCHITECTURE | No change expected |
| INFRASTRUCTURE_DESIGN, `infra/README.md` | Bootstrap command as approved (D-7, CLI-only, no HTTP route); no realm change in Phase 6 (D-9) |
| `docs/PROJECT_STATUS.md` | Phase 6 status; backlog targets as approved in D-12 (§0c.2); D-19 note |
| `backend/README.md` | Users CLI (department and role options, bootstrap, sync) |

---

## 16. Readiness

- **Approved (2026-12-06):**
  - D-4 (multiple memberships);
  - D-2 / **Q-15** (only `AUDITOR` reads audit records; API in Phase 9);
  - **D-1** (administrative matrix per Q-01);
  - **D-13** (conceptual database model, with conditions C13-1…C13-12);
  - **D-14** (primary department as optional default);
  - **D-2b, D-3, D-5, D-6, D-8, D-10, D-11, D-15** (§0);
  - **D-9 approved to defer** (SEC-MFA, §12.5);
  - **D-16, D-17, D-18, D-20, D-5a, D-8a** (§0b); **D-19** approved with scope condition (§0b.4);
  - **D-21 deferred** (§0b.8);
  - **M0b schema and migration design, revision 2 (2026-12-07):** satisfies D-13 condition C13-11. It includes guards G-1, G-2 and G-3, which resolves C-14 in favour of the database trigger; the history table; the Super Admin locking protocol; and refinements R-1…R-9.
  - **Phase 6 test isolation design, revision 2 (2026-12-07):** Option B (separate PostgreSQL test server and Keycloak test realm; resource-checked launcher; stubs for the object-store and ClamAV readiness checks). Design only; it creates nothing and authorizes no start, reset or stop of the test stack.

  Unchanged and preserved: Q-01, Q-02, Q-03, Q-04, Q-16, Q-27.
- **Approved (2026-12-07, §0c):**
  - **D-7** (CLI-only Super Admin bootstrap, no public HTTP endpoint) with **D-7a, D-7b, D-7c**; limitation recorded: password-only sign-in for the initial SA until SEC-MFA;
  - **D-12** (BL-P5-01, 05, 09, 10, 11, 12 endpoint only with `UPDATE_PASSWORD` only, 14; 04, 06, 07, 08, 13 kept in Phase 10);
  - **D-12a** (no `sid` → 401 `AUTH_TOKEN_INVALID`) and **D-12b** (retry links only on username and email match);
  - **Q-15 clarification** (BL-P5-01 internal audit read; no audit reading for SA or DA);
  - **P-14** (DA account-wide actions, including provisioning retry; §9 retry rule tightened).
- **Approved (2026-12-07, §0d):** the remaining design rules **R-1…R-12** (scope §1.1; P-12; P-13 and rule 6; P-15 and §10; §3.6; §4.3; rules 1, 2, 3, 4, 8, 9). **R-13 deferred under D-21** (ending memberships and revoking roles of PENDING users → 409 `NOT_ACTIVE`). Approval of design rules only; no implementation, migration, database, Docker or Git action is authorized by it.
- **Approved (2026-12-07, §0d.3, §0e):**
  - **R-11a** (rule 15: administrative routes refuse memberships and grants for `PENDING_PROVISIONING` users with 409 `NOT_ACTIVE`, audited; narrow, separately tested exceptions for provisioning TX1 and bootstrap);
  - **C13-12, the corrected implementation plan (§12)**, subject to the boundaries in §0e. Its corrections: M0 before M1; migration boundary (§12.1); B-06 `node:test` deviation (§12.2); review stop and Git policy (§12.3); one Super Admin lock helper in M5, reused in M6 (§12.4); M9 renumbered M8; Option B isolated test stack (§12.1; PHASE_6_TEST_ISOLATION_DESIGN.md revision 2).
- **Still open:**
  - **Later phases, not blocking:** C-8 (Phase 9), C-9 (Phase 7); **D-21 deferred** (provisioning-workflow review, now including R-13); D-9 (SEC-MFA).
- **Ready for implementation:** **yes, one milestone at a time** (C13-12 approved). Nothing is implemented yet and no migration exists or has run.

  Work starts with **M0** (documents), then M1 Part A (isolated test stack, first start separately authorized, Phase 5 baseline) and Part B with the gates in §12.1: regenerate the Prisma Client and typecheck the backend before writing the migration; prove atomicity on `abhilekh_phase6_migration_test`; migrate the development database only with a further explicit approval. Every milestone ends with a report and a stop for review (§12.3).
