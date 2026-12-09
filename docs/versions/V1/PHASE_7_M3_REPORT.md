# Phase 7 — M3 report: case membership and case history

**Date:** 2026-12-08
**Milestone:** M3 — case membership (members list, eligible members, add, change role or responsibility, remove, lead swap) and case history.
**Status:** **ACCEPTED WITH FOLLOW-UPS** by the product owner on 2026-12-09 (`PHASE_7_M3_FINAL_ACCEPTANCE_REPORT.md` §0). **Not committed. The development database is not migrated.** M4 is not started.

---

## 1. What was built

| Route | Permission | Result |
|---|---|---|
| `GET /cases/{id}/members` | `case.member:read` | Open rows (`?includeRemoved=true`: closed rows too), each with `effective` |
| `GET /cases/{id}/eligible-members` | `case.member:manage` | Users who could take `caseRole` now, with the department they qualify through |
| `POST /cases/{id}/members` | `case.member:manage` | 201, the new row (never `LEAD_INVESTIGATOR`) |
| `PATCH /cases/{id}/members/{memberId}` | `case.member:manage` | 200, the new row (old row closed `ROLE_CHANGED`) |
| `POST /cases/{id}/members/{memberId}/remove` | `case.member:manage` | 204 (row closed `REMOVED`, reason kept) |
| `POST /cases/{id}/lead` | `case.lead:assign` | 200 `{ lead, previousLead }` |
| `GET /cases/{id}/history` | `case.history:read` | Newest first, signed cursor |

In plain words:
- **Members** of a case are rows in `case_members`. A change never edits a row's meaning: changing a role closes the old row and inserts a new one, so the full assignment history stays.
- **Eligibility** (who may hold which case role, AUTHORIZATION_DESIGN §6.3) is checked for the person being assigned, under database locks, with the same rule the database guard G-6 uses. So the guard never has to refuse, and a refusal comes back as a clear 422 with a reason.
- **Lead swap** changes the Lead Investigator in one transaction. There is always exactly one open lead row (partial unique index + G-7 at commit).
- **History** is the case timeline from `case_events`. Pages are linked by a cursor that is signed (HMAC-SHA256), so a client cannot edit it to jump elsewhere.

### 1.1 Business rules implemented

- **Approved pairings only (Q-02):** LEAD ← IO (same department); INVESTIGATOR ← IO or PO (same department); CONTRIBUTOR ← PO (same department) or FE (any department); REVIEWER ← PR (any); RESTRICTED_VIEWER ← CA (any).
- **422 `USER_NOT_ELIGIBLE`** with the reason in `errors[0].code`: `INACTIVE_USER`, `ROLE_NOT_HELD`, `CROSS_DEPARTMENT_NOT_ALLOWED`.
- **State (Q-04, Q-32):** on a CLOSED or archived case, add, change and lead swap → 409 `CASE_READ_ONLY`; remove is allowed.
- **C-9:** owning department INACTIVE → 409 `DEPARTMENT_INACTIVE` for every member change. The lead keeps reads (D-3); the DA's view stops (404).
- **Never the lead:** remove → 409 `CANNOT_REMOVE_LEAD`; the lead changes only through `POST /lead`.
- **Rule 1 (AUTHORIZATION_DESIGN §6.2):** nobody changes their own membership → 403 `SELF_MODIFICATION_FORBIDDEN`.
- **Lead swap (M1 §4.2):** close the old lead row (`LEAD_CHANGED`, reason); close the new lead's open row if any; insert the new LEAD row (via = owning department); optionally an INVESTIGATOR row for the old lead (422 if they are no longer eligible, so the DA can choose `REMOVE`).
- **Effective flag:** an open row whose user no longer qualifies (role revoked, membership ended, user deactivated) shows `effective: false` and grants nothing (T-AUTHZ-24).

### 1.2 Security controls

- Check order kept (M1 §5): 401 → 403 guard → 404 `CASE_NOT_FOUND` → 403 `CASE_ROLE_FORBIDDEN` → 404 `CASE_MEMBER_NOT_FOUND` → 403 `SELF_MODIFICATION_FORBIDDEN` → 409 `DEPARTMENT_INACTIVE` → 409 state → 422.
- Every route names one case (`caseParam`), so SA, AUDITOR, non-members and random ids all get the same 404.
- One transaction per change. The case row is locked first (`FOR UPDATE`), then departments, user, membership and role rows (`FOR SHARE`). This serializes changes to one case: two simultaneous adds of the same person give one 201 and one 409.
- Every change writes one `case_events` row and one SUCCESS audit row with exactly the approved metadata keys. Every refusal writes one DENIED row and nothing else. Refused reads are audited as `case.read` DENIED with the permission that was missing.
- No e-mail addresses are returned. An unknown user or department id answers `ROLE_NOT_HELD`, so ids cannot be probed through the error.
- Cursors are signed and bound to their case; tampered, foreign or unreadable cursors → 400 `INVALID_CURSOR`.

### 1.3 Database changes

**None.** M3 uses the M1 tables, guards and the `case_role_eligible` function (already granted to `abhilekh_app`). No migration was created or run.

---

## 2. Files

**Created**
- `backend/src/modules/cases/case-members.service.ts`: membership and history service.
- `backend/src/modules/cases/case-members.dto.ts`: request DTOs.
- `backend/src/platform/common/http/cursor.ts`: signed cursor helper (`INVALID_CURSOR`).
- `backend/test/e2e/phase7-members.e2e.test.ts`: 15 e2e tests.
- `backend/test/unit/case-members.test.ts`: 4 unit tests (T-CASE-U11…U14).
- `docs/versions/V1/PHASE_7_M3_REPORT.md`: this report.

**Modified**
- `backend/src/modules/cases/cases.controller.ts`: 7 routes.
- `backend/src/modules/cases/cases.module.ts`: the new service.
- `backend/src/modules/cases/cases.dto.ts`: exports `multi`, `NOT_BLANK`, `NO_NUL` for reuse (no behaviour change).
- `backend/src/platform/config/app-config.ts`: `CURSOR_SIGNING_KEY` (see §5, item 5).
- `backend/test/unit/config.test.ts`: production requires the key.
- `.env.example`: the new key, empty.
- `backend/test/e2e/phase7-cases.e2e.test.ts`: the route inventory (T-AUTHZ-20) lists the 7 new routes.
- `docs/versions/V1/design/API_DESIGN.md`: dated M3 notes in §7 (history) and §8.
- `docs/PROJECT_STATUS.md`: Phase 7 line.

**Deleted:** none. All earlier uncommitted work (M1, M2, and your `CLAUDE.md` change) is preserved.

---

## 3. Tests

All runs used the isolated test stack (`postgres-test` on 127.0.0.1:5433, `keycloak-test` on 8081), one suite at a time, through `node tools/test-stack/test-stack.mjs run <suite>`.

| Test category | Suite | Result | Notes |
|---|---|---|---|
| Build/typecheck | `backend-typecheck` | **PASSED** | `tsc --noEmit` exit 0 |
| Unit | `backend-unit` | **PASSED** | 64/64 (60 before + 4 new) |
| Integration + security (Phase 7) | `backend-e2e-phase7` | **PASSED** | 32/32 (17 M2 + 15 M3) |
| Regression (Phase 6) | `backend-e2e-phase6` | **PASSED** | 57/57 |
| Regression (full, real test Keycloak) | `backend-e2e` | **PASSED** | 144/144 (129 before + 15 new), about 4 minutes |
| Regression (SA isolation) | `backend-e2e-sa-isolation` | **PASSED** | 9/9 |
| Schema drift / migration status | `database-drift`, `database-migrate-status`, `sa-isolation-migrate-status` | **PASSED** | "No difference detected"; 6 migrations, both test databases up to date |
| Database suite | `database` | **NOT RUN** | M3 changes no SQL, guard, grant or migration. The last run (M2) passed 47, skipped 2. It takes about 48 minutes on this machine under memory pressure |
| Whitespace | `git diff --check` | **PASSED** | Clean; new files checked separately |

First Phase 7 run: 31/32. The one failure was the M2 route inventory test, which correctly noticed the 7 new routes. The inventory was updated, and the next run passed 32/32. No warnings in the logs.

### 3.1 What the new tests cover

| Test | Covers |
|---|---|
| T-CASE-M00 | Every M3 route declares its permission, `caseParam` and audit action |
| T-CASE-07a / T-AUTHZ-22 | Lead adds INVESTIGATOR, cross-department CONTRIBUTOR, REVIEWER and RESTRICTED_VIEWER; rows, history and exact audit keys; list with `effective`; RESTRICTED_VIEWER 403 on members (audited); CONTRIBUTOR may not manage; DA adds |
| T-AUTHZ-22 (refusals) | IO of D2 as INVESTIGATOR → `CROSS_DEPARTMENT_NOT_ALLOWED`; FE as REVIEWER, PR or CA as CONTRIBUTOR, no membership in the via-department, unknown user or department → `ROLE_NOT_HELD`; deactivated user → `INACTIVE_USER`; each audited, nothing written; LEAD role and mass assignment → 400 |
| T-CASE-08 / rule 1 | Concurrent add of the same user: one 201, one 409 (unaudited); self-add 403 audited |
| T-CASE-07b | Role change closes `ROLE_CHANGED` and inserts; responsibility only; no-op writes nothing; closed row, another case's row → 404; ineligible role 422; own row 403; lead row 409; LEAD 400; empty body 400; non-manager 403; bad id 400 |
| T-CASE-07c | Remove 204, reason kept, access ends; repeat 404; lead 409 audited; blank reason 400; `includeRemoved` |
| T-CASE-07d | Lead swap with INVESTIGATOR, then to an existing member with REMOVE; exactly one open lead; events and audit |
| T-CASE-07e | Lead (not DA) 403; PO 422; cross-department IO 422; same lead 409; no reason 400; self 403; old lead no longer eligible → 422, nothing changed, then REMOVE works |
| T-CASE-13 (members) | CLOSED and archived: add, change, swap 409 audited; remove 204; members and history still readable |
| C-9 / T-AUTHZ-08 | INACTIVE via-department → 409; owning department INACTIVE: lead reads, changes 409, DA 404, nothing changed |
| T-AUTHZ-24 | Revoked cross-department member → 404 on case, members and history; the lead sees `effective: false` |
| T-AUTHZ-11/12/23 (M3) | SA, AUDITOR, non-member on all 7 routes → same 404, each audited; random case 404 |
| eligible-members | Pairings, current role, caller excluded, `q`, `caseRole` required, member 403 audited, DA 200 |
| history | Order, filters, `INVALID_FILTER`, cursor walk returns every row once, 4 tamper forms and a foreign case's cursor → 400, RESTRICTED_VIEWER 403 audited, CONTRIBUTOR and DA 200, reads not audited |
| T-CASE-09 | Audit failure on add and on lead swap → 500, no rows, no events |

### 3.2 Summary

Every suite that ran **PASSED**. Nothing **FAILED**, was **SKIPPED** or was **BLOCKED**. One suite was **NOT RUN** (the database suite), for the reason given in the table: M3 changes nothing in the database.

---

## 4. Infrastructure and database

- No containers were started or stopped. The test containers were already running and healthy.
- The **development database was not touched.** No migration was applied anywhere. The Phase 7 routes will still not work against the development database until its Phase 7 migration is approved (T-INT-11 is still pending).
- Test database: the isolated `postgres-test`. The isolated database `abhilekh_phase6_sa_isolation_test` was kept.

---

## 5. Decisions for your review (Requires product-owner decision)

**Product-owner decision 2026-12-09:**
- All eight decisions below are **APPROVED exactly as implemented**.
- Also approved: F-3 (409 `CASE_MEMBER_ALREADY_ACTIVE` for naming the current lead) and F-5 (eligible-members: search term required, at most 20 rows).
- F-7, F-9 and F-10: accepted. F-8: deferred to Phase 10.

These are places where the design left a gap. I chose the option closest to existing approved rules. None changes an approved decision; each is easy to change.

| # | Gap | What M3 does | Why |
|---|---|---|---|
| 1 | Error for `PATCH` on the lead's row (the design says "refused" without a code) | 409 `CANNOT_REMOVE_LEAD`, audited | Changing the lead's row would remove the lead; it reuses an approved code instead of inventing one |
| 2 | Scope of `SELF_MODIFICATION_FORBIDDEN` (API §8 names only "a lead changing their own role") | Every member route: add self, change or remove own row, a lead swap naming the caller as new or previous lead | AUTHORIZATION_DESIGN §6.2 rule 1: "Nobody may change their own roles, status or memberships" |
| 3 | Adding through an INACTIVE via-department | 409 `DEPARTMENT_INACTIVE` (not 422) | D-3 ("new assignments require X to be ACTIVE") and D-17 (409 everywhere for inactive departments) |
| 4 | Unknown `userId` or `viaDepartmentId` | 422 `ROLE_NOT_HELD` | Ids cannot be probed through a different error |
| 5 | Key for signed cursors (API §1.3 says HMAC-signed, but no key existed) | New setting `CURSOR_SIGNING_KEY` (32–512 characters). Required in production; elsewhere a random key per process start (cursors then stop working after a restart, which only means reloading the first page) | Needed by the approved cursor design; production fails closed |
| 6 | Shapes the design left open | `POST /lead` returns `{ lead, previousLead }`; members carry `endCause`; eligible-members returns `{ user, viaDepartment, currentCaseRole }` with offset paging | Gives the client what it needs without another request |
| 7 | Auditing of 422 `USER_NOT_ELIGIBLE` | Audited DENIED, with the reason code as `reason_code` | AUDIT_AND_SECURITY_DESIGN §2 lists `ROLE_NOT_HELD` as a denial reason; assigning an ineligible person is a security-relevant attempt |
| 8 | Member id that is unknown, belongs to another case, or is closed | 404 `CASE_MEMBER_NOT_FOUND`, not audited | Same as an unknown id elsewhere (Phase 6). The case itself was already authorized |

## 6. Deferred (to a later milestone)

- **Grant revocation on removal of a RESTRICTED_VIEWER** (API §8): Phase 8. No grants table exists yet.
- **`relatedDocumentId` in history:** always null until Phase 8.
- **Development database migration to Phase 7** and **T-INT-11**: needs your separate approval with the exact SQL.
- **Request rate limiting** (accepted risk R-4): Phase 10.

## 7. Defects found during M3

**Update 2026-12-08 (after the final acceptance audit):** the audit (`PHASE_7_M3_FINAL_ACCEPTANCE_AUDIT.md`) found a High-severity defect that this report had missed. The self-modification check could be bypassed with an upper-case user id (F-1). The same weakness existed in Phase 5/6 (F-2). An upper-case "same lead" swap gave a 500 (F-3). All three are fixed; see `PHASE_7_M3_SECURITY_REMEDIATION_REPORT.md`. The test counts in §3 are from before that fix; the current counts are in the remediation report.

**Update 2026-12-08 (F-4 and F-6, after the remaining-findings review):** five permanent tests were added: T-CASE-F4a–F4d, covering audit probes P6, P7, P9 and P10, and T-CASE-F6. Refused member additions and lead swaps now record the intended target on their DENIED audit row (`userId` / `newLeadUserId` and `viaDepartmentId`, canonical form), as Phase 6 does. See `PHASE_7_M3_REMAINING_FINDINGS_REVIEW.md` §7 for the results. Current counts: unit 69, Phase 7 e2e 39, full e2e 154, all passing.

**Update 2026-12-08 (F-5):** `GET /eligible-members` now requires a trimmed search term and returns at most 20 rows per page (T-CASE-F5a–F5c). See `PHASE_7_M3_FINAL_ACCEPTANCE_REPORT.md`. Current counts: Phase 7 e2e 42, full e2e 157, all passing.

Original text:

None outstanding. The only failing test (the M2 route inventory) was an expected inventory update, not a defect.

## 8. Git

Files are modified and untracked only. **Nothing staged, nothing committed, nothing pushed.**

## 9. Next milestone

**M4: the case authorization matrix** (persona × endpoint coverage). Not started; waiting for your approval.
