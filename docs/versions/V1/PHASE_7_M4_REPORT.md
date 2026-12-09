# Phase 7 M4 — Case authorization matrix: report

**Date:** 2026-12-09
**Status:** **ACCEPTED by the user on 2026-12-09** (implemented and verified on the isolated test stack). The test results below are those of the accepted run. One follow-up is carried to M6 (§7 item 1, **open**).
**Scope source:** `PHASE_7_M0_READINESS.md` §3 and §8 (M4: RBAC-004/007, Q-02, Q-04, D-3, "the persona × route × case-state matrix", T-AUTHZ-02/03/08/11/12/16/22/24, T-MATRIX extended), plus the items `PHASE_7_M2_ACCEPTANCE_REVIEW.md` §4–§5 deferred to M4.

## 1. In short

M4 checks that M2 and M3 enforce the approved case authorization rules for every kind of user, every case route and every case state. It is a verification milestone. The new tests found **no policy defect**, so **no application code, schema, permission or audit action changed**. M4 added tests and updated documents only.

## 2. What was added

### 2.1 T-MATRIX-C: persona × route × case state (`backend/test/e2e/phase7-matrix.e2e.test.ts`)

These tests run over real HTTP against the isolated test PostgreSQL, with the fake OIDC issuer.

**12 personas:**

| Persona | Role | Relation to the case |
|---|---|---|
| SA | Super Admin | none |
| AUD | Auditor | none |
| DA | Department Admin of the owning department | not a member |
| DA2 | Department Admin of the other department | not a member |
| LEAD | Investigating Officer | lead (created the case) |
| INV | Police Officer | INVESTIGATOR |
| CON | Forensic Expert, cross-department | CONTRIBUTOR |
| REV | Prosecutor, cross-department | REVIEWER |
| RV | Court Authority, cross-department | RESTRICTED_VIEWER |
| GONE | (role revoked) | still has an open member row, but it no longer counts |
| IO2 | Investigating Officer of the owning department | not a member |
| PO2 | Police Officer of the owning department | not a member |

**Routes:** all 11 case routes, plus the 3 category routes (OPEN state only).

**4 case states:**
- OPEN (NEW)
- CLOSED
- ARCHIVED
- INACTIVE: the owning department is inactive (C-9, D-3)

**What each cell checks:**
- The answer has the exact HTTP status **and** error code.
- Every refusal (403, 404 `CASE_NOT_FOUND`, 409, 422 `USER_NOT_ELIGIBLE`) wrote exactly **one DENIED audit row** naming the route's audit action.
- Allowed probes, 400, 428 and the unaudited 404 `CASE_MEMBER_NOT_FOUND` wrote **no** audit row.
- Nothing was written. Request bodies are valid, but an allowed call stops just before writing:
  - PATCH without If-Match → 428;
  - a target user who holds no role → 422;
  - an unknown member id → 404;
  - an unchanged role → 200 with no write;
  - an unknown category → 422.

  After all requests, the test compares the case row version, member rows, history count and total case count with their values before.
- **Response shape** (CASE-006, D-M2-2):
  - RESTRICTED_VIEWER gets the summary view only, and the lead's user id is never disclosed to them;
  - members and the DA get the full view;
  - the DA has `myCaseRole: null`.
- **Listing** (CASE-012, T-AUTHZ-03, M2 review §4 item 2):
  - the case appears for exactly the personas whose `GET /cases/{id}` is 200;
  - the listing uses the summary key set for everyone (no description), and RESTRICTED_VIEWER sees no lead user id.

**What the matrix confirms:**
- SA, AUD and a user without roles get the same 404 as for a missing case (T-AUTHZ-11, 12).
- Department membership alone never shows a case (IO2, PO2, DA2).
- A revoked role makes an open member row worthless (GONE: T-AUTHZ-24).
- RESTRICTED_VIEWER may read the summary only: members and history return 403.
- `case.lead:assign` belongs to the DA alone.
- CLOSED and archived cases:
  - refuse changes with 409 `CASE_READ_ONLY`;
  - still allow member removal (Q-32);
  - still allow reads.
- When the owning department is inactive (C-9):
  - the DA loses sight of the case (404);
  - members keep read access;
  - every change is refused with 409 `DEPARTMENT_INACTIVE` (U-1, T-AUTHZ-08 case part).

### 2.2 T-AUTHZ-07 (case part) and P-11

These tests are in the same file:
- **Same-department member whose role is revoked:** the next request, whether read, history or update with a correct If-Match, is refused with 404 `CASE_NOT_FOUND`. The lead's member list shows that member's row as ineffective.
- **Cross-department member whose account is deactivated:** the next request is refused with 403 `USER_NOT_ACTIVE`, and the case is unchanged.

### 2.3 T-GUARD-U1…U5: unit tests for the guard's `caseParam` branch

These are in `backend/test/unit/permission-guard.test.ts`; until now this branch was covered only by e2e tests (M2 review §5). With no HTTP and no database:
- **U1:** SA, AUD and a user without roles get 404 `CASE_NOT_FOUND` on every case route. Each refusal is audited DENIED `PERMISSION_DENIED`, with the case id in canonical (lowercase) form.
- **U2:** a malformed or missing id returns 400 for every caller, and nothing is audited.
- **U3:** anyone who could read some case reaches the CasePolicy, even without the route's permission. This includes a D-3 read-only member. The guard never *grants* a case action.
- **U4:** a declaration error (`caseParam` on a non-case permission, or together with `departmentParam`) is refused with 403.
- **U5:** the plain branch is unchanged: SA listing cases → 403, audited; a handler without a declaration → 403.

## 3. Files

| File | Change |
|---|---|
| `backend/test/e2e/phase7-matrix.e2e.test.ts` | **new** (untracked): T-MATRIX-C × 4 states, T-AUTHZ-07 (case part) |
| `backend/test/unit/permission-guard.test.ts` | **new** (untracked): T-GUARD-U1…U5 |
| `docs/versions/V1/PHASE_7_M4_REPORT.md` | **new** (untracked): this report |
| `docs/versions/V1/design/TRACEABILITY_MATRIX.md` | modified: M4 tests added to RBAC-004, RBAC-007, CASE-006, CASE-012 |
| `docs/PROJECT_STATUS.md` | modified: M4 status |
| `docs/versions/V1/CLAUDE.md` | modified: Phase 7 note (M4 awaiting review; M5 not before acceptance) |

No application source, Prisma schema, migration, test-stack configuration, Docker or Keycloak file changed. The new tests are picked up by the existing suites (`backend-unit`, `backend-e2e-phase7`, `backend-e2e`), so no suite definition changed.

## 4. APIs and database

- **APIs:** none added or changed. The case status, archive and reopen routes belong to M5.
- **Database:**
  - no schema change, no migration;
  - the development database was **not touched**;
  - all tests ran on the isolated test databases (`abhilekh_phase6_migration_test`, and `abhilekh_phase6_sa_isolation_test` for the SA suite).

## 5. Test results (all on the isolated test stack, one suite at a time, launcher memory preflight passed)

| Suite (command `node tools/test-stack/test-stack.mjs run <suite>`) | Result |
|---|---|
| `database` (prerequisite) | PASSED, exit 0: 49 tests, 47 passed, 0 failed, 2 skipped (GATE-3, M-3: runnable only before their migration) |
| `database-migrate-status` (prerequisite) | PASSED: 6 migrations, schema up to date |
| `database-drift` (prerequisite) | PASSED: no difference detected |
| `sa-isolation-migrate-status` (prerequisite) | PASSED: 6 migrations, schema up to date |
| `backend-typecheck` | PASSED, exit 0 |
| `backend-unit` | PASSED, exit 0: 74 tests, 74 passed (69 before + 5 T-GUARD-U) |
| `backend-e2e-phase7` | PASSED, exit 0: 47 tests, 47 passed (42 before + 4 T-MATRIX-C + T-AUTHZ-07) |
| `backend-e2e-phase6` (regression) | PASSED, exit 0: 60 tests, 60 passed |
| `backend-e2e` (full, real test Keycloak) | PASSED, exit 0: 162 tests, 162 passed, 0 skipped |
| `backend-e2e-sa-isolation` | PASSED, exit 0: 9 tests, 9 passed |
| `git diff --check` | clean |

## 6. Security review

- **Deny by default:** every refusal path in the matrix is exercised for every persona and state. No persona reached a 2xx on a route the design does not grant.
- **IDOR and existence disclosure:** non-members, platform roles and revoked members get the same 404 as for a missing case. In the listing, the case is absent for them too.
- **Privilege escalation:**
  - no case role can assign a lead;
  - RESTRICTED_VIEWER cannot read members or history;
  - department membership grants no case access;
  - a DA has no access to a case of another department.
- **Department isolation (D-3, C-9):** an inactive owning department makes the case read-only for its members and invisible to its DA.
- **Audit:** every refusal leaves exactly one DENIED row with the right action. Successful reads and the non-audited answers leave none.
- **Data minimization:** the response shape and the lead user id are checked per persona, both in the item and in the listing.

## 7. Outstanding items and deviations

1. **Concurrent deactivation *during* a request (M2 review §5, "M4/M6").** M4 covers the HTTP-level part that can be tested reliably: a revocation or deactivation is enforced on the very next request (P-11). A true mid-request race over HTTP can't be set up reliably, because the Actor is rebuilt per request. The create path already has the service-level stale-Actor test T-CASE-02b. **Not done:** an equivalent stale-Actor test for `PATCH /cases/{id}`. **Recorded as an explicit M6 follow-up on acceptance (2026-12-09): FU-M4-1.**
   **Update 2026-12-09: FU-M4-1 is DONE (test only).** You chose Option A (keep the approved P-11) after the Phase 7 audit (`PHASE_7_AUDIT_REPORT.md` §6.2). The test `FU-M4-1 / P-11` in `phase7-cases.e2e.test.ts` runs over real HTTP:
   - it wraps `CasesService.update` in the running app, so the account is deactivated (D-15 effects) after authentication, the guard and the Actor were built while ACTIVE, and before the update transaction starts;
   - it verifies that the in-flight `PATCH` completes (200, `rowVersion` 2), with one `CASE_UPDATED` event and one `case.update` SUCCESS audit row, both attributed to the user and the request, and no DENIED row;
   - it verifies that the next request is refused (403 `USER_NOT_ACTIVE`, one `auth.access_denied` row) and changes nothing.
   No application code or authorization behaviour changed. Result: Phase 7 e2e 60/60 PASSED.
2. The status, archive and reopen cells of the matrix will be added with those routes in M5, as the test's header says.
3. No deviation from approved requirements; no defects found.

## 8. Git

- **Before M4:** working tree clean at `a14debc` (the earlier documentation and T-INT-11 changes were committed by you).
- **After M4:**
  - modified: `docs/PROJECT_STATUS.md`, `docs/versions/V1/CLAUDE.md`, `docs/versions/V1/design/TRACEABILITY_MATRIX.md`;
  - untracked: the two new test files and this report.
- Nothing staged, committed or pushed.

## 9. Acceptance criteria (M0 readiness §8, M4)

| Criterion | Status |
|---|---|
| CasePolicy uses the Phase 6 functions; persona × route × case-state matrix (T-MATRIX extended) with exact codes | MET (T-MATRIX-C) |
| T-AUTHZ-02, 03 (incl. listing key sets for RESTRICTED_VIEWER and DA) | MET (existing + T-MATRIX-C) |
| T-AUTHZ-07 (case part) | MET (new) |
| T-AUTHZ-08 (case part, D-3 read-only) | MET (existing M3 tests + T-MATRIX-C INACTIVE) |
| T-AUTHZ-11, 12 | MET (existing + T-MATRIX-C + T-GUARD-U1) |
| T-AUTHZ-16 (mass assignment) | MET (existing, `phase7-cases.e2e.test.ts`) |
| T-AUTHZ-22, 24 | MET (existing M3 tests + T-MATRIX-C GONE persona) |
| Guard `caseParam` unit test (M2 review §5) | MET (T-GUARD-U1…U5) |
| Concurrent deactivation at HTTP level (M2 review §5, M4/M6) | MET: next-request part (T-AUTHZ-07); the in-flight update case by FU-M4-1, done 2026-12-09 under P-11 (§7 item 1) |
| M1–M3 preserved | MET (Phase 7, Phase 6, full e2e all green) |
