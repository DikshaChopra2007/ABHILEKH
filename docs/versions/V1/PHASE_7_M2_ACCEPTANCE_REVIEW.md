# Phase 7 M2: final acceptance review

**Date:** 2026-12-08
**Type:** review only. No code, test, database, migration or Git state was changed by this review; the only change is this file.
**Inputs:**
- `PHASE_7_M2_REPORT.md`, `design/PHASE_7_M1_SCHEMA_DESIGN.md` (approved rev. 2);
- AUTHORIZATION_DESIGN §6.3 (Q-02), §6.5 (D-17, R-5), §7.1 (Q-01, Q-03);
- PHASE_6_FINAL_DESIGN_PROPOSAL §0b.2 (D-17), `PHASE_7_M0_READINESS.md` (Q-12, Q-13, Q-32, C-9);
- API_DESIGN §1, §5, §7 (status **PROPOSED**);
- the M2 code (`backend/src/modules/cases/`) and the shared files it changed.

**Classification used:** ✅ Confirmed correct · ❓ Requires product-owner decision · 🐞 Defect requiring correction · ⏭ Deferred to a later milestone.

## 1. Summary

| # | Finding | Class |
|---|---|---|
| F-1 | D-17: case creation in an INACTIVE department returns 403 or 409 depending on whether the caller is an IO in **another, unrelated** department | ❓ (inconsistency; recommendation: 409) |
| F-2 | Unknown `categoryId` → 422 `CATEGORY_NOT_FOUND` | ✅ |
| F-3 | `includeInactive=true` by a non-SA is ignored | ❓ (minor; recommendation: keep) |
| F-4 | RESTRICTED_VIEWER projection = summary fields | ✅ for Q-03. ❓ one sub-point: the summary includes the **lead's name and user id**, while RESTRICTED_VIEWER has no `case.member:read` |
| F-5 | DA of the owning department receives `description` ("metadata only") | ✅ (interpretation stated) |
| F-6 | Category management: `category:manage` is SA only; inactive categories are refused on new or changed cases and kept on existing ones | ✅ |
| F-7 | A non-v4 UUID in `/cases/{id}`: SA/AUDITOR get 404 (guard) but members get 400 (pipe). The "same 400 for every caller" rule fails for non-v4 ids. The same pattern already exists in Phase 6 department routes | 🐞 (low) |
| F-8 | E2E count 15 vs 16 | ✅ (reconciled, §8) |
| F-9 | Creation, retrieval, listing, filters, paging, search, `If-Match`, audit, transactions, IDOR | ✅ with notes (§9) |
| F-10 | Missing tests | 🐞 (two small additions) / ⏭ (the rest) |
| F-11 | Phase 5 and 6 behaviour unchanged | ✅, with one visible additive change: SA's `/me` capabilities now list `category:manage` (approved D-16) |
| F-12 | API_DESIGN §5/§7 is still a PROPOSED document; M2 notes were added to it | ⏭ Approval of the API document as a whole (M7 report) |

**No contradiction with an approved decision was found in the implemented behaviour, except F-1.** F-1 partly matches D-17 and partly falls back on the guard's check order, and the result depends on unrelated data. That needs your decision.

## 2. The four §5 choices (items 1–3)

### 2.1 M2-2 / F-1: D-17 and the 403 for an IO whose only department is INACTIVE (item 4)

**What the approved sources say:**
- **D-17** (PHASE_6_FINAL §0b.2): "HTTP 409 Conflict with `DEPARTMENT_INACTIVE` … 409 everywhere".
- **AUTHORIZATION_DESIGN §6.5** (approved R-5) names Phase 7 cases explicitly: *"New memberships, role grants and (Phase 7) cases in it: Refused: 409 `DEPARTMENT_INACTIVE` (D-17)."* The same table says that operational roles held in an inactive department "grant no Phase 6 permission; from Phase 7, read-only case eligibility only (D-3)".
- **M1 design §5**: "New cases in an INACTIVE department → 409 `DEPARTMENT_INACTIVE` (D-17)". Its check order puts the coarse 403 guard (step 2) before the 409 (step 5).

**What M2 does:**

| Caller | Request | Result |
|---|---|---|
| IO of D3 (INACTIVE), with an ACTIVE IO role in another department | `POST /cases` in D3 | **409** `DEPARTMENT_INACTIVE`, audited |
| IO of D3 (INACTIVE) **only** | `POST /cases` in D3 | **403** `PERMISSION_DENIED` (guard), audited |
| PO, FE, PR, CA, DA, SA, AUDITOR | `POST /cases` anywhere | 403 |

**Why the 403 happens:**
- The PermissionGuard's coarse check `couldHold('case:create')` counts only roles in ACTIVE departments: `departmentsWith` reads `departmentRoles` and never `readOnlyDepartmentRoles`.
- That is correct for administration (§6.5: powers "stop immediately"), and Phase 6 behaves the same way. A DA of an inactive department gets 403 `ROLE_NOT_GRANTABLE` or 404 there, never 409.
- Phase 6 returns 409 `DEPARTMENT_INACTIVE` only to callers who still hold the authority, such as an SA.

**Is the current 403 correct?**
- **Partly.** It follows the approved check order and the Phase 6 precedent for powers that stopped.
- **But** the same request about the **same** department gets 409 or 403 depending on whether the caller is an IO in some **other** department. An answer about D3 shouldn't depend on unrelated departments.
- §6.5 also lists Phase 7 case creation explicitly as a 409 case. Read literally, an IO of the inactive department trying to create a case there should get 409.
- No information leaks either way: the caller is a member of that department and already knows its state.

**Options (your decision):**

| Option | Effect | Change needed |
|---|---|---|
| **A (recommended)** | Always **409 `DEPARTMENT_INACTIVE`** when the caller holds IO in the named department, whatever its status. 403 for anyone without IO there | **Small and contained.** The guard's coarse check for `case:create` also counts IO roles in `readOnlyDepartmentRoles`, as it already does for read permissions. The service decision doesn't change (it already answers 409). Two e2e assertions change. No other permission is affected |
| B | Always **403** for an IO whose department is inactive: §6.5 "operational roles grant no permission" wins | The service returns 403 instead of 409 in that branch. API_DESIGN, M1 §5 and §6.5's "cases … 409" wording would need amending, which re-opens an approved text |
| C | Keep as is | Accept the inconsistency and document it |

Option A matches D-17, §6.5 and M1 §5 literally and keeps the check order: the guard still refuses people who never held IO there. It also makes the result independent of unrelated departments.

**Other D-17 / C-9 paths in M2 (all consistent, tested):**

| Path | Result | Test |
|---|---|---|
| PATCH by the lead when the owning department is INACTIVE | 409 `DEPARTMENT_INACTIVE` (U-1, the lead's only via-department is inactive), audited | T-CASE-13 |
| Owning department INACTIVE, cross-department member | Reads continue; no cross-department role carries `case:update`, so 403 | T-CASE-13, U02 |
| DA of the INACTIVE owning department | 404 (the metadata view stops, C-9 / R-5) | T-CASE-13, U05 |
| Department deactivated **during** a creation | The service locks the department `FOR SHARE` and re-checks it, so the deactivation waits or the creation gets 409 (G-4 backs this up) | T-DB-43 (database level) |

### 2.2 M2-3 / F-2: unknown category → 422 `CATEGORY_NOT_FOUND`

- **API_DESIGN §1.5** lists 422 for "semantically invalid reference (inactive category, ineligible user, not a member)", and §7 lists only `CATEGORY_INACTIVE`. No approved decision names the unknown-category code.
- Using the same 422 class with a distinct code follows the API's own convention (Phase 6 uses `NOT_A_MEMBER` the same way) and reveals nothing: categories are public reference data.
- **✅ Confirmed correct.** Recorded in API_DESIGN §7 (M2 note).

### 2.3 M2-4 / F-3: `includeInactive=true` from a non-SA is ignored

- **API_DESIGN §5:** "List (`?includeInactive=true` for SA)". It doesn't say what a non-SA gets.
- **Q-13 / D-16:** SA manages categories. Reading the list is `reference:read` (every ACTIVE user, SELF scope, no audit action).
- Ignoring the flag is harmless: inactive category names are reference data, and existing cases already show their (possibly inactive) category.
- A 403 would need a new audit action, or an unaudited refusal, which the guard's design avoids for SELF permissions.
- **❓ Minor product-owner decision.** **Recommendation: keep "ignored"**; a 400 or 403 is the alternative. No approved decision is contradicted.

### 2.4 M2-5 / F-4: Court Authority (RESTRICTED_VIEWER) fields (item 5)

**Approved:**
- **Q-03 / §7.1:** `case:read` gives "✅ (summary fields)"; `case.member:read` ❌; `case.history:read` ❌; documents granted only.
- **Q-02 / §6.3:** COURT_AUTHORITY → RESTRICTED_VIEWER only, cross-department allowed, assigned individually.
- **K-1 (M0):** no case-membership expiry; expiring grants are per document, in Phase 8.

**M2:**
- A RESTRICTED_VIEWER with no other access gets `CaseSummaryDto` + `myCaseRole` + `documentCount` (0).
- No `description`, `createdBy`, `statusChangedAt`, `closedAt`, `archivedAt`, `archiveReason` or `rowVersion`.
- No ETag for update. RESTRICTED_VIEWER can't PATCH (403, tested).
- Members and history routes don't exist yet (M3). The policy already refuses both (403), as tested in unit test T-CASE-U06.
- Eligibility: only COURT_AUTHORITY qualifies, in any department (unit T-CASE-U02/U07; database T-DB-36).
- **✅ Confirmed** against Q-03 and Q-02.

**❓ Sub-point needing your decision:**
- The **summary** includes `lead: { userId, fullName }` (API_DESIGN `CaseSummaryDto`, a PROPOSED document), and `GET /cases?leadUserId=` filters on it.
- RESTRICTED_VIEWER has **no** `case.member:read`, so it can't list members, but it does learn who the lead is.
- **Recommendation:** keep the lead's **name** and drop the lead's **userId** for RESTRICTED_VIEWER. A court officer reasonably needs to know who leads the investigation; the internal user id isn't needed. Two alternatives:
  - keep both, as now, treating the lead as a summary field;
  - remove `lead` entirely for RESTRICTED_VIEWER.
- `documentCount` must count only granted documents for RESTRICTED_VIEWER when documents exist (⏭ Phase 8; it is always 0 now).

### 2.5 F-5: the DA's view includes `description`

- **§7.1:** the DA (non-member) has `case:read` "✅ metadata only"; the clarification says "views metadata of cases owned by their department … **No document preview or download**".
- "Metadata only" contrasts the case's own fields (title, description, category, priority, status) with document **content**. API_DESIGN defines no separate DA projection.
- **✅ Confirmed** under that interpretation: the DA gets `CaseDto` with `myCaseRole: null`, and nothing document-related exists yet.
- If you meant "metadata" to exclude the case description, that would be a ❓ change. Nothing in the approved texts says so.

### 2.6 F-6: category management and inactive categories (item 6)

| Rule (Q-13, D-16, M1 §2.1) | M2 | Evidence |
|---|---|---|
| `category:manage` is held by SA only; no other role | `PERMISSION_MATRIX` SA `YES`; IO, AUDITOR and DA → 403 audited | T-AUTHZ-U01/U07 (unit), T-CAT-E01 |
| Every ACTIVE user lists active categories | `reference:read` | T-CAT-E01 |
| `OTHER` is the only seed and can never be deactivated | 409 `SYSTEM_CATEGORY_PROTECTED`, audited DENIED, row unchanged; database CHECK as backstop | T-CAT-E02, T-DB-41 |
| `code` and `is_system` are immutable | Not in the DTOs → 400; database grant and trigger as backstop | T-CAT-E01, T-DB-41 |
| Names unique case-insensitively | 409 `CATEGORY_NAME_TAKEN`; duplicate code → `CATEGORY_CODE_TAKEN` | T-CAT-E01 |
| An inactive category can't be put on a new or changed case | 422 `CATEGORY_INACTIVE` (create, and PATCH that changes the category) | T-CASE-03 |
| Cases already using it keep it | Shown on the case; other fields still editable | T-CAT-E01 |

**✅ Confirmed correct.**

## 3. M2-6 to M2-8 (the other §5 notes)

- **M2-6:** `GET /cases` by SA or AUDITOR → 403; `GET /cases/{id}` → 404. T-AUTHZ-11/12 require 404 only for a named case. A 403 on the list route reveals nothing. ✅
- **M2-7:** category PATCH without `If-Match`. The approved M1 table has no `row_version`. ✅ (adding a version column would be a schema change; not proposed)
- **M2-8:** list and count are two pool queries. They are as consistent as before (READ COMMITTED gives no common snapshot either way), and this removed a pg deprecation warning. ✅

## 4. Defects requiring correction

### 4.1 F-7: non-v4 UUIDs get 404 or 400 depending on the caller (low)

- The guard's UUID check accepts any version. The route pipe (`ParseUUIDPipe({ version: '4' })`) accepts only v4.
- So for `GET /cases/<valid v7 UUID>`:
  - SA or AUDITOR: the guard answers 404 (audited);
  - a member: the pipe answers 400.
- This breaks the guard's own rule ("the same 400 for every caller, before any authorization answer").
- **Impact:** minimal. Real ids are v4 (`gen_random_uuid`), and the difference shows only that the caller's role class differs, which the caller already knows.
- The same pattern exists in the Phase 6 department routes (`departmentParam`, `ParseUUIDPipe` v4).
- **Correction proposed:** accept any UUID version in the Phase 7 case routes' pipe (`version: 'all'`, matching the guard and the body DTOs' `IsUUID('all')`). Add an e2e assertion. Phase 6 routes: leave them unchanged unless you want the same alignment there (a separate, explicit approval).

### 4.2 F-10 (part): two small missing tests

1. **The create-time re-check under lock.** The service re-reads the creator's IO role and membership `FOR SHARE` so a concurrent revocation is refused as 403 rather than reaching G-4 (a 500). This is untested: over HTTP the Actor is rebuilt on each request, so the race can't be set up without a test hook. Proposed: a service-level test that calls `CasesService.create` with a stale Actor (built while the IO grant was active) after the grant row has been revoked, and expects 403 with a DENIED audit row and no case.
2. **The listing for RESTRICTED_VIEWER and DA shape.** The list returns `CaseSummaryDto` for every persona (no description). This is asserted only for an IO. Proposed: assert the same key set for RESTRICTED_VIEWER and DA in T-AUTHZ-03.

## 5. Deferred to later milestones (⏭)

| Item | Milestone |
|---|---|
| Members list, add, change role, remove; eligible members; lead swap; `GET /cases/{id}/history`; RESTRICTED_VIEWER 403 on these over HTTP | M3 |
| The full persona × route × case-state matrix (T-MATRIX extended), including every refused cell with exact codes | M4 |
| Status change, archive, reopen (`expectedStatus`, reasons, Q-04) | M5 |
| A unit test for the guard's `caseParam` branch (now covered by e2e only) | M4 |
| A concurrent user deactivation during case creation or update (HTTP level) | M4/M6 |
| `documentCount` for RESTRICTED_VIEWER = granted documents only | Phase 8 |
| Approval of API_DESIGN as a document (it is still PROPOSED); M2 added dated notes only | M7 report |
| T-INT-11 and the development-database Phase 7 migration | Separate approval |

## 6. Item 8: cross-cutting review

| Area | Finding | Class |
|---|---|---|
| **Creation** | IO only, in the named ACTIVE department; creator = the only LEAD row; reference from the database trigger; server-controlled fields refused; one transaction; the audit failure test shows a full rollback and no counter gap; 6 parallel creations → 1…6 | ✅ |
| **Retrieval** | One query for the case and one for the caller's membership; eligibility re-checked from the database-built Actor on every request | ✅ |
| **IDOR** | Every case route loads by id and runs the CasePolicy. Not visible = 404 with a body identical to a random id (T-AUTHZ-23 compares bodies). Listing filters in SQL before count and paging. 19,200 generated combinations prove listing = policy (T-CASE-U07). E2e checks that listing = GET for 8 personas | ✅ |
| **Timing** | A missing case runs 1 query; an existing but invisible case runs 2. The "timing class" difference is a few milliseconds, within normal jitter | ✅ (noted) |
| **Locking a case you can't see** | PATCH locks the case row `FOR UPDATE` before the policy decides (M1 §7.3, F-1). An authenticated caller who guesses a case UUID can hold that row lock for the length of one short refused transaction. UUIDs aren't guessable, and the lock is released at once | ✅ (accepted; noted) |
| **Listing, filters, search, paging** | Allow-listed sort with an `id` tiebreaker; limit 1–100; offset ≤ 10,000; `q` 2–100, matching LIKE wildcards literally (tested with `50%_`); multi-value status and priority; date range inclusive, with 400 `INVALID_FILTER` | ✅ |
| **Optimistic concurrency** | 428 missing, 412 stale, ETag = `rowVersion`. Two concurrent PATCHes: one 200, one 412 (case row lock). The §5 order means CLOSED gives 409 even without `If-Match` | ✅ |
| **Audit** | SUCCESS rows in the business transaction, with exactly the M1 §7.1 keys. `case_id` is now filled. Refusals write one DENIED row (reasons `PERMISSION_DENIED`, `NOT_CASE_MEMBER`, `CASE_NOT_FOUND`, `CASE_ROLE_FORBIDDEN`, `DEPARTMENT_INACTIVE`, `CASE_READ_ONLY`). `case.read` is DENIED-only. No-op PATCHes write nothing. 422 category errors are not audited (input errors, not authorization refusals) | ✅ |
| **History** | `CASE_CREATED` and `CASE_UPDATED` carry the complete text (10,000 emoji verified); the audit copy is cut at 500 code points | ✅ |
| **Transactions and lock order** | Create: department → category → user → membership/role. Update: case `FOR UPDATE` → department → category. Matches M1 §7.3 | ✅ |
| **Response after a successful create** | The view is re-read with the request's Actor. If the creator's role were revoked in the milliseconds after commit, the create would succeed but the response would be 404 | ✅ (acceptable edge; noted) |

## 7. Item 9: Phase 5 and Phase 6 unchanged

**Shared files changed in M2:** `git diff --stat`: 11 files, +69 / −13. Each change is additive:

| File | Change | Effect on Phase 5/6 |
|---|---|---|
| `permission.guard.ts`, `require-permission.decorator.ts` | A new `caseParam` branch | Runs only for routes that declare `caseParam`; no Phase 5/6 route does |
| `denial.ts` | An optional `reasonCode` | `requireAllowed` passes `d.reason`, which always equals the error's code (`errorFor` builds the error from `d.reason`), so Phase 6 audit reasons are identical |
| `decision.ts` | Two detail texts | Additive |
| `audit.service.ts` | 12 allow-list entries, `case.read` DENIED-only, an optional `caseId` | Existing actions unchanged; `LONG_STRING_LIMITS` unchanged (unit test asserts it) |
| `permissions.ts`, `permission-matrix.ts` | `category:manage` (SA) | **Visible:** an SA's `GET /me` capabilities now include `category:manage` (approved D-16 "arrives with Phase 7"). No other role's cell changed (T-AUTHZ-U01/U02/U05/U06/U07) |
| `authorization.test.ts` | Two cells added to expectations | Phase 6 assertions unchanged |
| `database/src/index.ts` | Exports case types | Additive |
| `test-stack.mjs` | A new `backend-e2e-phase7` suite; `backend-e2e-db` includes `phase7-*` | Existing suites' commands unchanged |

**Regression (M2 run, isolated test stack):**

| Suite | Result |
|---|---|
| `backend-unit` | 58/58 |
| `backend-e2e-phase6` | 57/57 |
| `backend-e2e` (full, real test Keycloak) | 128/128 |
| `backend-e2e-sa-isolation` | 9/9 |
| `database` | 47 passed, 2 skipped (after one infrastructure-only connection failure, recorded) |
| Drift and migrate status (both databases) | Clean |

Every Phase 5 and Phase 6 test file is unchanged, except the M1-era scoping of T-DB-18 (reviewed in M1).

**✅ Confirmed.**

## 8. Item 7: test count, 15 vs 16, and the final inventory

**Reconciliation:**
- The first M2 run of `backend-e2e-phase7` had **15** tests. 3 failed, and the failures were fixed (guard `caseParam`, a test's ETag assertion; see the M2 report).
- After that, one test was **added**: *T-AUTHZ-20 (Phase 7)*, the route-declaration check. The final file therefore has **16** tests.
- All 16 passed in the final `backend-e2e-phase7` run. They are also part of `backend-e2e`: 112 earlier + 16 = **128**, all passed.
- My earlier chat summary said "16 new e2e tests", which is correct for the final file. The 15 seen during development was the earlier state.

**Final inventory: `backend/test/e2e/phase7-cases.e2e.test.ts` (16)**
1. T-CASE-01: IO creates; reference; the only LEAD row; history; audit; next number consecutive
2. T-CASE-01b / T-AUTHZ-16: `leadUserId` and server fields → 400; nothing created
3. T-CASE-02: only an IO of the named ACTIVE department; 403 for others; 403 / 409 for an inactive department (F-1)
4. T-CASE-03: validation in code points; U+0000; 422 inactive or unknown category
5. T-CASE-04: audit failure after the lead insert → full rollback, no gap
6. T-CASE-04b: 6 parallel creations → 1…6
7. T-AUTHZ-02/11/12/23: identical 404s for non-members, SA, AUDITOR, other DA and random ids; audited; PATCH too
8. T-CASE-E06: DA metadata view; RESTRICTED_VIEWER projection; cross-department members; removed member → 404
9. T-AUTHZ-03 / CASE-012: listing = GET for 8 personas; `total`; SA and AUDITOR list → 403
10. T-CASE-05: 428 / 412 / 200; full text in history, cut in audit; no-op; `null` clears the description
11. T-CASE-05b: only LEAD and INVESTIGATOR update; others 403 audited; concurrent PATCH → 200 + 412
12. T-CASE-13: CLOSED or archived → 409 `CASE_READ_ONLY`; C-9 behaviour; reactivation restores updates
13. T-CASE-10: search, filters, sort, paging, refusals, summary shape
14. T-CAT-E01: category management, duplicates, refusals, inactive handling
15. T-CAT-E02: `OTHER` protected
16. T-AUTHZ-20 (Phase 7): route declarations (permission, audit action, `caseParam`)

**`backend/test/unit/case-policy.test.ts` (8):** T-CASE-U01 to U08 (visibility, role permissions, revoked or ineligible rows, D-3 / U-1, the DA column, RESTRICTED_VIEWER, listing predicate = policy over 19,200 combinations, audit catalogue).

**Modified unit file:** `authorization.test.ts`. `category:manage` was added to T-AUTHZ-U01 and U07; the total stays 50 existing tests.

## 9. Security concerns

None open beyond F-1 (a consistency issue, not a leak), F-4's lead identifier and F-7 (low).

Specifically checked:
- no department-wide case access;
- SA and AUDITOR have no case visibility;
- refusals can't be told apart from missing cases;
- no mass assignment;
- no ETag or `rowVersion` for RESTRICTED_VIEWER;
- U+0000 and oversize input refused before the database;
- the reference counter is unreachable for the runtime role (M1);
- every refusal is audited, with no business rows.

## 10. Requested decisions

| ID | Question | Recommendation |
|---|---|---|
| **D-M2-1** (F-1) | IO of an INACTIVE department creating a case there: consistent 409, consistent 403, or keep as is? | **A: consistent 409**: the guard's coarse check for `case:create` also counts IO roles in inactive departments; the service already answers 409 |
| **D-M2-2** (F-4) | RESTRICTED_VIEWER and the lead: keep name and id, name only, or nothing? | **Name only** for RESTRICTED_VIEWER |
| **D-M2-3** (F-3) | `includeInactive=true` by a non-SA: ignore, 400 or 403? | **Ignore** (as now) |
| **D-M2-4** (F-7, §4.2) | Approve the low-severity correction (any UUID version in the case routes) and the two small test additions before M3? | **Yes** (Phase 7 files only; Phase 6 routes unchanged) |

Once you decide, the corrections are small and stay inside Phase 7 files, apart from the guard's coarse check if D-M2-1 = A. They would be verified with `backend-unit`, `backend-e2e-phase7`, `backend-e2e-phase6` and `backend-e2e`.

**M3 is not started.**

## 11. Decisions and corrections applied (2026-12-08)

The product owner approved all four recommendations ("Approve all four"). They were applied the same day.

| ID | Decision | Change |
|---|---|---|
| D-M2-1 | Consistent **409 `DEPARTMENT_INACTIVE`** for an IO of an INACTIVE department creating a case there | `couldHold('case:create')` also counts IO roles in `readOnlyDepartmentRoles`. The service already answered 409. Nobody else gains `case:create`, and no other permission changes (unit T-CASE-U10). An IO with no IO role in the named department still gets 403 |
| D-M2-2 | A RESTRICTED_VIEWER sees the lead's **name only** | `lead = { fullName }` in `GET /cases/{id}` and in that caller's `GET /cases` rows. `leadUserId` never matches cases where the caller is restricted, so the id can't be probed. SQL predicate `restrictedCasesWhere` = policy (unit T-CASE-U09) |
| D-M2-3 | `includeInactive=true` by a non-SA is **ignored** | No change (as implemented) |
| D-M2-4 | Any UUID version on case routes; the two missing tests | `ParseUUIDPipe()` (any version) on `/cases/{id}` and `/case-categories/{id}`; a v7 id → 404 for member, non-member and SA alike. Added T-CASE-02b (a stale Actor whose IO grant was revoked is refused under lock: 403, audited, nothing created) and the summary-shape assertions for RESTRICTED_VIEWER, DA and CONTRIBUTOR in T-AUTHZ-03. Phase 6 routes unchanged |

**Updated test inventory:**
- `phase7-cases.e2e.test.ts`: **17** tests (the 16 in §8 + T-CASE-02b). T-CASE-02, E06, T-AUTHZ-02/11/12/23 and T-AUTHZ-03 gained assertions.
- `case-policy.test.ts`: **10** unit tests (T-CASE-U01…U10).
- API_DESIGN §7: dated notes updated for D-M2-1, D-M2-2 and D-M2-4.

**Verification after the corrections:** see the M2 report §8.
