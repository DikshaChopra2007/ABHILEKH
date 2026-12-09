# Phase 7 M2: case creation, retrieval, listing and categories

**Date:** 2026-12-08
**Status:** implemented and verified on the isolated test stack. Not committed.
**Scope:** M2 as planned in the M0 readiness report §3:
- CASE-001…007, 012, 013 and 017;
- D-16 case categories;
- the Phase 7 audit catalogue.

**Out of scope here:**
- membership routes (M3);
- the full persona × route × state matrix (M4);
- status, archive and reopen (M5);
- documents (Phase 8).

## 1. What was implemented

### 1.1 Routes

| Route | Permission (audit action on refusal) | Notes |
|---|---|---|
| `POST /cases` | `case:create` (`case.create`) | Only an IO of the named ACTIVE department. The creator becomes the only LEAD row in the same transaction (Q-01) |
| `GET /cases` | `case:read` (`case.read`) | Visibility filtered in SQL before count and paging (CASE-012). Supports `q`, filters, sort and paging (CASE-013) |
| `GET /cases/{id}` | `case:read` (`case.read`) | 404 `CASE_NOT_FOUND`, identical to a random id, for anyone who may not see the case |
| `PATCH /cases/{id}` | `case:update` (`case.update`) | LEAD or INVESTIGATOR; `If-Match` required |
| `GET /case-categories` | `reference:read` | Any ACTIVE user; `includeInactive` only for SA |
| `POST /case-categories` | `category:manage` (`category.create`) | SA |
| `PATCH /case-categories/{id}` | `category:manage` (`category.update`) | SA; `OTHER` can't be deactivated |

### 1.2 Authorization (`backend/src/modules/cases/case-policy.ts`)

**Visibility.** A case is visible only through one of two sources:
- the caller's **own open `case_members` row**, with eligibility re-checked on every request through the stored via-department (Phase 6 `caseMembershipEligibility`);
- the **DA of the ACTIVE owning department** (§7.1 metadata column).

Department membership alone never shows a case. SA and AUDITOR see nothing.

**One rule, two forms.** The same rule exists as a Prisma SQL predicate for listings. A unit test checks the predicate against the policy for all 19,200 generated combinations, and an e2e test checks that listing = what `GET` allows for 8 personas.

**Decisions:**
- **Not visible:** 404.
- **Visible, but the role lacks the permission:** 403 `CASE_ROLE_FORBIDDEN`.
- **The member's only via-department is INACTIVE** (D-3 read-only) and the role would otherwise allow the action: 409 `DEPARTMENT_INACTIVE` (U-1).

**RESTRICTED_VIEWER** receives summary fields + `myCaseRole` + `documentCount` only. No `description`, `createdBy`, `archiveReason` or `rowVersion`.

### 1.3 Transactions

**Create** runs in one transaction:
1. Lock the department `FOR SHARE`, then the category, then the creator's user, membership and IO role rows (re-checked under lock, so G-4 never has to refuse).
2. Insert the case; the database trigger assigns the reference.
3. Insert the LEAD row.
4. Write the `CASE_CREATED` history row.
5. Write the `case.create` audit row.

**Update** locks the case row `FOR UPDATE` first (F-1), then the department and the category. It writes:
- `CASE_UPDATED` with the **complete** before and after values;
- `case.update` with flat keys, where descriptions are cut to 500 code points in the audit copy only (Δ4).

A PATCH that changes nothing writes nothing.

**Refusals** roll back the transaction and leave exactly one DENIED audit row.

### 1.4 Supporting changes (all additive)

- **Permissions:**
  - `category:manage` (PLATFORM), held by SUPER_ADMIN only (D-16, Q-13);
  - unit test `EXPECTED_ADMIN` and T-AUTHZ-U07 updated.
- **Audit:**
  - the 12 Phase 7 actions with exactly the M1 §7.1 keys;
  - `case.read` added to `DENIED_ONLY_ACTIONS`;
  - `AuditEventInput.caseId`, which fills the existing `audit_events.case_id` column.
- **Permission guard:** a new `caseParam` option for routes naming one case.
  - A caller whose roles can carry **neither** the permission nor `case:read` (SA, AUDITOR, no role) gets 404 `CASE_NOT_FOUND`, the same as a random id (T-AUTHZ-11, 12, 23).
  - Everyone else reaches the CasePolicy.
  - The guard still rejects a malformed id with 400 for every caller.
- **`AuditedDenial`:** an optional audit reason code, so one client-facing 404 can record why (`NOT_CASE_MEMBER`, `CASE_NOT_FOUND`, `PERMISSION_DENIED`). Existing callers behave exactly as before.
- **Database package:** exports the case models and enums to the backend.
- **Test launcher:**
  - a new suite, `backend-e2e-phase7` (test PostgreSQL only);
  - `backend-e2e-db` now includes `phase7-*`.

## 2. Files

**New:**
- `backend/src/modules/cases/`:
  - `case-policy.ts`, `cases.dto.ts`;
  - `cases.service.ts`, `case-categories.service.ts`;
  - `cases.controller.ts`, `cases.module.ts`;
- `backend/test/unit/case-policy.test.ts`;
- `backend/test/e2e/phase7-cases.e2e.test.ts`;
- this report.

**Modified:**
- `backend/src/app.module.ts`;
- `backend/src/security/audit/audit.service.ts`;
- `backend/src/security/authorization/`: `permissions.ts`, `permission-matrix.ts`, `permission.guard.ts`, `require-permission.decorator.ts`, `denial.ts`, `decision.ts`;
- `backend/test/unit/authorization.test.ts`;
- `database/src/index.ts`;
- `tools/test-stack/test-stack.mjs`;
- `docs/versions/V1/design/API_DESIGN.md` (dated M2 notes, §5 and §7);
- `docs/PROJECT_STATUS.md`.

**Deleted:** none. **Schema and migrations:** unchanged in M2.

## 3. Tests

**Run on:** the isolated test stack (test PostgreSQL `abhilekh_phase6_migration_test`; real test Keycloak for `backend-e2e`). One suite at a time.

| Suite | Result | Notes |
|---|---|---|
| `backend-typecheck`, `database-typecheck` | PASSED | exit 0 |
| `backend-unit` | PASSED, 58/58 | 50 existing + 8 new (T-CASE-U01…U08) |
| `backend-e2e-phase7` | PASSED, 16/16 | New: T-CASE-01, 01b, 02, 03, 04, 04b, 05, 05b, 10, 13, E06; T-AUTHZ-02/03/11/12/16/20/23; T-CAT-E01, E02 |
| `backend-e2e-phase6` | PASSED, 57/57 | Phase 6 unchanged |
| `backend-e2e` (full, real test Keycloak) | PASSED, 128/128 | 112 earlier + 16 Phase 7 |
| `backend-e2e-sa-isolation` | PASSED, 9/9 | |
| `database`, `database-drift`, migrate status (both databases) | PASSED (one transient connection failure first; see §3.1) | |
| `tools/infra-check` T-INT-11 | PENDING | Development-database migration; not run |

**What the new e2e tests prove against database rows:**
- **Creation:**
  - reference format and consecutive numbers;
  - the creator is the only LEAD row;
  - history and audit rows carry the request id;
  - 6 parallel creations in a new department get 1…6;
  - an injected audit failure after the lead insert leaves no case, history, audit row or counter gap.
- **Unicode:** 300 / 10,000 emoji accepted and stored whole; one more → 400; U+0000 → 400.
- **Mass assignment:** server fields in the body → 400.
- **Refusals:** 404 bodies identical to a random id for non-members, SA, AUDITOR and other departments' DAs; each refusal leaves exactly one DENIED row with the right reason.
- **Updates:**
  - 428 / 412;
  - two concurrent PATCHes: one 200, one 412;
  - CLOSED and archived → 409 even without `If-Match`;
  - owning department INACTIVE → the lead and a cross-department member still read, the DA's view becomes 404, and PATCH → 409 `DEPARTMENT_INACTIVE`;
  - after reactivation, updates work again.
- **Search:** each filter, sort and paging; `%` and `_` matched literally.

### 3.1 Database suites

| Suite | Result |
|---|---|
| `database` (first run) | **FAILED, 1 test, infrastructure**: 46 passed, 2 skipped, 1 failed. T-DB-12a's Prisma diff step could not reach the test PostgreSQL (`P1001 Can't reach database server at 127.0.0.1:5433`). The run took 48 minutes instead of about 1.5, while host memory was low (1.66 GiB free) |
| `database` (re-run, nothing changed) | **PASSED**: 49 tests, 47 passed, 2 skipped (GATE-3, M-3: runnable only before their migrations), 83 s |
| `database-drift` | PASSED: "No difference detected" |
| `database-migrate-status`, `sa-isolation-migrate-status` | PASSED: up to date (6 migrations each) |

- M2 changed no schema, migration or database test.
- The failure was a connection failure, not an assertion about the database. The same test passed on the re-run, and so did the drift check run right after the failed run.
- Recorded as a transient environment failure under memory pressure.

## 4. Infrastructure and database

- **Containers:** nothing started or stopped. The test PostgreSQL and test Keycloak were already running (healthy, 24–28 h).
  - `check full` reports host memory below the threshold for **starting** the full stack (1.66 < 2.25 GiB). Nothing was started, so the threshold didn't apply.
- **Development database:** not touched. It is still on Phase 6, so on it the new routes fail until the Phase 7 migrations are approved and applied.
- **Migrations:** none created or applied in M2. Drift checked (§3.1).
- **Test data:** the test databases gained synthetic rows (cases, members, history, audit, categories). The runtime role cannot delete, as in every earlier run.

## 5. Deviations and decisions to note

| # | Item | Handling |
|---|---|---|
| M2-1 | API_DESIGN said `POST /cases` → 422 `DEPARTMENT_INACTIVE` | Implemented **409**, per approved D-17 and your M1 note. API_DESIGN annotated |
| M2-2 | ~~An IO whose **only** IO role is in an INACTIVE department got 403 from the coarse guard~~ | **Superseded by D-M2-1 (approved 2026-12-08):** always 409 `DEPARTMENT_INACTIVE` for an IO of the named INACTIVE department (§8) |
| M2-3 | Unknown `categoryId` → 422 **`CATEGORY_NOT_FOUND`** (new code name; API_DESIGN only had `CATEGORY_INACTIVE`) | Same 422 class (§1.5 "semantically invalid reference"). Documented |
| M2-4 | `includeInactive=true` by a non-SA is **ignored** (active list returned), not refused | Inactive category names are harmless reference data, and `reference:read` has no audit action. Documented |
| M2-5 | RESTRICTED_VIEWER view = summary + `myCaseRole` + `documentCount`; **lead = name only** (D-M2-2, approved 2026-12-08) | Applies "summary fields only" (M0 / M1 §6) strictly. API_DESIGN annotated |
| M2-6 | `GET /cases` by SA or AUDITOR → 403 (they hold no `case:read`), while `GET /cases/{id}` → 404 | The list route names no case, so a 403 reveals nothing |
| M2-7 | Category PATCH has no `If-Match` | The M1 table has no `row_version` (approved schema) |
| M2-8 | `GET /cases` uses two pool queries instead of a batch transaction | The batch gave no common snapshot under READ COMMITTED, and it triggered a pg deprecation warning (concurrent relation loads on one connection). Total and page may differ by a concurrent insert |

**No approved behaviour was weakened.** Every Phase 5 and Phase 6 suite is unchanged and green.

## 6. Git

- **Branch:** `main` at `96933d1`.
- **Staged / committed / pushed:** none.
- **Preserved:** all earlier uncommitted work (M0/M1 files, both migrations, the Phase 6 migration record, `CLAUDE.md`).
- `git diff --check`: clean.

## 7. Next

**M3: case membership.** It covers:
- members list, add, change role and remove;
- `/eligible-members`;
- the lead swap;
- history (`GET /cases/{id}/history`).

Not started; it waits for your approval.

## 8. Acceptance review corrections (2026-12-08)

The acceptance review is in `PHASE_7_M2_ACCEPTANCE_REVIEW.md`. Its four decisions were approved ("Approve all four") and applied (review §11):
- **D-M2-1:** consistent 409 `DEPARTMENT_INACTIVE` for an IO of an INACTIVE department (`couldHold('case:create')` counts read-only IO roles).
- **D-M2-2:** RESTRICTED_VIEWER sees the lead's name only; `leadUserId` can't probe it.
- **D-M2-3:** `includeInactive` stays ignored for non-SA.
- **D-M2-4:** any UUID version on case and category routes, plus two new test areas (T-CASE-02b stale Actor; summary shapes per persona).

**Files changed by the corrections:**
- `permission-matrix.ts`;
- `modules/cases/`: `case-policy.ts`, `cases.service.ts`, `cases.controller.ts`;
- the two Phase 7 test files;
- API_DESIGN §7 notes.

**Re-verification (isolated test stack, one suite at a time):**

| Suite | Result |
|---|---|
| `backend-typecheck` | PASSED |
| `backend-unit` | PASSED, 60/60 (T-CASE-U09, U10 new) |
| `backend-e2e-phase7` | PASSED, 17/17 (T-CASE-02b new) |
| `backend-e2e-phase6` | PASSED, 57/57 |
| `backend-e2e` (full, real test Keycloak) | PASSED, 129/129 |
| `backend-e2e-sa-isolation` | PASSED, 9/9 |

- The database suites were not re-run: the corrections touched no schema, migration or database test. Their last results: §3.1.
- Development database untouched. Nothing staged, committed or pushed.
