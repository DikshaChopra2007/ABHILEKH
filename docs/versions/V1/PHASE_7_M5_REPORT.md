# Phase 7 M5: case lifecycle report

**Date:** 2026-12-09
**Status:** **ACCEPTED by the user on 2026-12-09**, with decisions D-M5-1 to D-M5-4 as recorded in §3 (D-M5-3 as changed at the review: `STATUS_CHANGED_CONCURRENTLY` is audited). M6 has not been started.
**Scope source:** `PHASE_7_M0_READINESS.md` §3 (CASE-007 refusal when CLOSED or archived, CASE-008, CASE-014 lifecycle events, CASE-015, CASE-016; tests T-CASE-06, 11, 14), §6 (Q-32, C-9) and §7 (concurrency). Design: `AUTHORIZATION_DESIGN.md` §7.1, §7.2, §8 (Q-04); `PHASE_7_M1_SCHEMA_DESIGN.md` §4.1, §5, §7; `API_DESIGN.md` §7.

## 1. In short

M5 adds the case lifecycle:
- **Status changes** (LEAD only, following the approved Q-04 state machine).
- **Archive** (LEAD or the owning department's Department Admin, only for a CLOSED case).
- **Reopen** (the owning department's Department Admin only, with a reason).

The database already enforced these rules (trigger G-5 since M1), so **no migration and no schema change** were needed. The work reuses the M2 case service (row lock, CasePolicy, refusal auditing, response views) and the M4 matrix.

## 2. Routes

| Route | Who | Request | Success |
|---|---|---|---|
| `POST /cases/{id}/status` | LEAD (`case:change-status`) | `{ expectedStatus, newStatus, reason? }`. `reason` is required when `newStatus` is CLOSED | 200 `CaseDto` + `ETag` |
| `POST /cases/{id}/archive` | LEAD or the owning DA (`case:archive`) | `{ reason }` | 200 `CaseDto` + `ETag` |
| `POST /cases/{id}/reopen` | the owning DA only (`case:reopen`) | `{ reason }` | 200 `CaseDto` + `ETag`; the case returns to `UNDER_INVESTIGATION` |

Reasons are trimmed and may be up to 1,000 code points. U+0000 is refused. Unknown fields such as `isArchived` or `closedAt` return 400 (mass-assignment protection).

**Check order.** It is the M1 design §5 order, never reordered: 401 → 403 guard → 404 → 403 case role → 409 `DEPARTMENT_INACTIVE` → 409 state → 422. In detail:

| Route | State answers, in order | Then |
|---|---|---|
| status | `CASE_READ_ONLY` (CLOSED or archived) → `STATUS_CHANGED_CONCURRENTLY` → `INVALID_STATUS_TRANSITION` | 422 `REASON_REQUIRED` |
| archive | `CASE_ALREADY_ARCHIVED` → `CASE_NOT_CLOSED` | 422 `REASON_REQUIRED` |
| reopen | `CASE_NOT_CLOSED` | 422 `REASON_REQUIRED` |

**What every success writes,** in one transaction with the case row locked `FOR UPDATE`:
- the case row update;
- one `case_events` row (`STATUS_CHANGED`, `CASE_ARCHIVED` or `CASE_REOPENED`), with the complete reason;
- one SUCCESS audit row, with only the allow-listed keys. The reason is cut at 500 code points in the audit copy only.

## 3. Decisions taken within the approved design (for your review)

The approved documents leave these details open. The choices below follow the closest existing precedent.

| # | Point | Choice | Why |
|---|---|---|---|
| D-M5-1 | Missing reason on archive or reopen: 400 or 422? | **422 `REASON_REQUIRED`**, after the state checks | T-CASE-14 requires 422 for reopen. M1 §5 puts 422 last, and the status route's reason is required only when closing, which only the service can check. Archive behaves the same way, for consistency |
| D-M5-2 | Stale `expectedStatus` with a transition that is also invalid | **409 `STATUS_CHANGED_CONCURRENTLY` first** | The caller's view is out of date, so that is the true answer. An identical request repeated after a race gets "changed concurrently", not "invalid transition" |
| D-M5-3 | Which refusals are audited | **Audited (one DENIED row):** 404, 403, `DEPARTMENT_INACTIVE`, `CASE_READ_ONLY`, `CASE_NOT_CLOSED`, `INVALID_STATUS_TRANSITION`, **`STATUS_CHANGED_CONCURRENTLY`** (metadata: `permission`, `statusBefore` = the actual status, `statusAfter` = the requested one). **Not audited:** `CASE_ALREADY_ARCHIVED` (stated in M1 §7.1), `REASON_REQUIRED` (an input problem, like 400 and the unaudited 422 category answers) | AUDIT §2.4 (409 → DENIED); Phase 6 and M2 precedent for the two unaudited answers. **Changed at the M5 review (user decision, 2026-12-09):** the first version left `STATUS_CHANGED_CONCURRENTLY` unaudited by analogy with 412, which no document records as a decision; it is now audited. The 412 answers of Phase 6 and M2 are unchanged |
| D-M5-4 | Event details | `STATUS_CHANGED` `{statusBefore, statusAfter, reason?}`; `CASE_ARCHIVED` `{reason}`; `CASE_REOPENED` `{reason, wasArchived, statusAfter}` | Audit metadata uses exactly the M1 §7.1 allow-lists |

If you want a different answer for any of these, it is a small change.

## 4. Tests added or changed

**New file `backend/test/e2e/phase7-lifecycle.e2e.test.ts`:** 12 tests.

Status:
- **T-CASE-06a:** all 11 approved transitions. Each returns 200 with an ETag and adds 1 to `row_version`; the database sets the timestamps; each writes one event and one SUCCESS audit row with exact metadata. The test asserts that the transitions it exercised are exactly the 11 in the Q-04 table.
- **T-CASE-06b:** the other 14 pairs of the 5 × 5 grid:
  - from an open status → 409 `INVALID_STATUS_TRANSITION`, audited with the pair;
  - from CLOSED → 409 `CASE_READ_ONLY`, audited;
  - nothing changes in either case.
- **T-CASE-06c:**
  - a stale `expectedStatus` → 409 `STATUS_CHANGED_CONCURRENTLY`, audited DENIED with the actual and requested status;
  - closing without a reason (missing, null, empty or blank) → 422, not audited;
  - 9 bad bodies → 400, including mass assignment, U+0000, wrong case and 1,001 characters;
  - 1,000 four-byte characters are accepted: the event keeps the reason whole, the audit row keeps 500.
- **T-CASE-06d:** two races of 5 concurrent status changes (open targets only, then with a closing target) → exactly one succeeds and exactly one event is written; each loser gets `STATUS_CHANGED_CONCURRENTLY`, or `CASE_READ_ONLY` if the winner closed the case, with one DENIED audit row.
- **T-CASE-06e:** INVESTIGATOR and DA → 403; non-members → 404; all audited.

Archive:
- **T-CASE-11a:**
  - an open case → `CASE_NOT_CLOSED`, audited;
  - no reason → 422;
  - success: archive fields set, event and audit written;
  - a repeat → `CASE_ALREADY_ARCHIVED`, not audited.
- **T-CASE-11b:**
  - the DA archives; INVESTIGATOR → 403; another department's DA → 404;
  - the archived case is read-only (PATCH, status and member add → 409);
  - reads and history continue;
  - the case row still exists;
  - listing shows it only with `archived=true|any`.
- **T-CASE-11c:** concurrent archive requests → one 200 and two 409, one event.

Reopen:
- **T-CASE-14:**
  - another department's DA → 404; the LEAD and INVESTIGATOR → 403; the DA without a reason → 422;
  - success: `UNDER_INVESTIGATION`, archive fields and `closedAt` cleared, event and audit with `wasArchived`;
  - the case is editable again; reopening an open case → `CASE_NOT_CLOSED`, audited.
- **T-CASE-14b:** reopening a closed (not archived) case records `wasArchived: false`; 3 concurrent reopens → one success.

Other:
- **C-9:** while the owning department is INACTIVE:
  - the LEAD gets 409 `DEPARTMENT_INACTIVE` on archive;
  - the DA gets 404 on archive and reopen;
  - members still read the case;
  - after reactivation the DA can reopen.
- **CASE-014:** history shows the lifecycle events newest first, can be filtered by type, and can be read by members and the DA.

**`phase7-matrix.e2e.test.ts` (T-MATRIX-C, from M4):** 3 lifecycle routes added. Each runs for the 12 personas and the 4 states, with exact status and code, audit checks and "nothing written":
- status to the current status;
- archive without a reason;
- reopen without a reason.

**`phase7-cases.e2e.test.ts` (T-AUTHZ-20):** the route inventory now lists the 3 new routes, with their permission, audit action and `caseParam`. No assertion was removed.

## 5. Files

| File | Change |
|---|---|
| `backend/src/modules/cases/cases.service.ts` | modified: `STATUS_TRANSITIONS`, `changeStatus`, `archive`, `reopen`, and two private helpers (`lifecycleGate`, `lifecycleEvent`) |
| `backend/src/modules/cases/cases.controller.ts` | modified: 3 routes |
| `backend/src/modules/cases/cases.dto.ts` | modified: `ChangeStatusDto`, `LifecycleReasonDto` |
| `backend/test/e2e/phase7-lifecycle.e2e.test.ts` | **new** |
| `backend/test/e2e/phase7-matrix.e2e.test.ts` | modified (still untracked from M4): lifecycle cells |
| `backend/test/e2e/phase7-cases.e2e.test.ts` | modified: route inventory |
| `docs/versions/V1/design/API_DESIGN.md` | modified: M5 notes on the three routes |
| `docs/versions/V1/design/TRACEABILITY_MATRIX.md` | modified: CASE-007, 008, 014, 015, 016 |
| `docs/PROJECT_STATUS.md`, `docs/versions/V1/CLAUDE.md` | modified: M4 accepted, FU-M4-1 open, M5 status |
| `docs/versions/V1/PHASE_7_M4_REPORT.md` | modified (untracked): accepted; FU-M4-1 recorded as open |
| `docs/versions/V1/PHASE_7_M5_REPORT.md` | **new**: this report |

No permission, role, audit action, migration, Prisma schema, Docker, Keycloak or test-stack file changed.

## 6. Database

- No migration and no schema change.
- G-5 (since M1) already enforces the same transitions, archive and reopen rules, and sets the timestamps. The app role already had the column grants.
- **The development database was not touched.** The tests ran on the isolated test databases only.

## 7. Test results

All suites ran on the isolated test stack, one at a time, through `node tools/test-stack/test-stack.mjs run <suite>`, each after the launcher's memory check passed.

| Suite | Result |
|---|---|
| `backend-typecheck` | PASSED, exit 0 |
| `backend-unit` | PASSED, exit 0: 74 tests, 74 passed |
| `backend-e2e-phase7` (final run) | PASSED, exit 0: 59 tests, 59 passed (47 before + 12 lifecycle; the matrix and the route inventory extended) |
| `backend-e2e-phase6` (regression) | PASSED, exit 0: 60 tests, 60 passed |
| `database-drift` | PASSED: no difference detected (no schema change) |
| `backend-e2e` (full, real test Keycloak; final run) | PASSED, exit 0: 174 tests, 174 passed, 0 skipped |
| `backend-e2e-sa-isolation` | PASSED, exit 0: 9 tests, 9 passed |
| `git diff --check` | clean |

**After the review change (stale status now audited, 2026-12-09), re-run:**

| Suite | Result |
|---|---|
| `backend-typecheck` (tsc `--noEmit`) | PASSED |
| `backend-unit` | PASSED, exit 0: 74 tests, 74 passed |
| `backend-e2e-phase7` | PASSED, exit 0: 59 tests, 59 passed (T-CASE-06c and 06d now assert the DENIED rows) |
| `backend-e2e` (full, real test Keycloak) | PASSED, exit 0: 174 tests, 174 passed, 0 skipped |

This full run took 749 s instead of about 290 s. Every test, the Phase 5/6 Keycloak tests included, was about 2.5–3 times slower, and the host was in standby for 37 s (14:06:52–14:07:29). A host-wide slowdown, not a code or timeout problem: no test failed.

**What happened along the way:**
- **The first full `backend-e2e` run FAILED 1 of 174 (T-CASE-06d), a flaw in the new test, not in the code.** One of the five racing requests asked to close the case. When it won, the others correctly got `CASE_READ_ONLY` (the state check comes first), but the test expected `STATUS_CHANGED_CONCURRENTLY` for every loser. The first Phase 7 run passed only because a non-closing request happened to win. The test now runs both races (open targets only, then with a closing target) and checks the correct code for whichever request wins. The re-runs of `backend-e2e-phase7` and `backend-e2e` above are after that fix.
- In the final `backend-e2e-phase7` run, T-MATRIX-C OPEN took 19 minutes instead of the usual 15–26 seconds. It passed. The same test took 15 seconds in the full run straight afterwards, so this looks like a one-off pause of the host (for example sleep), not a code problem. It was not reproduced.

## 8. Security review

- **Least privilege:**
  - status: LEAD only;
  - reopen: the owning DA only (the lead gets 403);
  - archive: LEAD or the owning DA.
  - Checked for 12 personas × 4 states in T-MATRIX-C.
- **IDOR and department isolation:** another department's DA, non-members, SA, Auditor and revoked members get the same 404 as for a missing case. While the owning department is INACTIVE, its DA loses the case (404) and members can only read.
- **Integrity:**
  - The row lock plus `expectedStatus` make concurrent changes safe: exactly one succeeds (status, archive, reopen tested).
  - The database trigger refuses any transition the service would refuse, so a bug in the service could not corrupt the state.
  - Archive deletes nothing.
- **Audit:** every success writes one SUCCESS row; every policy, state or stale-status refusal writes one DENIED row; a repeated archive and input errors write none (D-M5-3). Reasons are kept whole in the history and cut only in the audit copy.
- **Input:** code-point limits, U+0000 refused, unknown fields refused. Wrong-case status values return 400.

## 9. Outstanding items

1. **FU-M4-1 (open, M6):** the stale-Actor test for `PATCH /cases/{id}`. Not touched in M5.
2. **T-CASE-12** (after archive, documents remain downloadable) needs documents. It is Phase 8, as planned in M0.
3. Decisions D-M5-1 to D-M5-4 (§3) were accepted with M5 on 2026-12-09. D-M5-3 was changed at the review: `STATUS_CHANGED_CONCURRENTLY` is audited.

## 10. Git

- **Before M5:** HEAD `a14debc`, plus the uncommitted M4 work (3 modified docs, 3 untracked files).
- **After M5:** see the final report message. Nothing staged, committed or pushed.

## 11. Acceptance criteria

| Criterion (M0 readiness §3) | Status |
|---|---|
| CASE-007 refused when CLOSED or archived | MET (M2 tests, T-CASE-11b, T-MATRIX-C) |
| CASE-008 `POST /status`, LEAD only, Q-04 machine, `expectedStatus` guard (T-CASE-06) | MET (T-CASE-06a…e) |
| CASE-014 lifecycle history events | MET (event assertions in every success test; CASE-014 test) |
| CASE-015 archive (LEAD or DA, only CLOSED); reopen (owning DA, reason) (T-CASE-11, 14) | MET |
| CASE-016 no physical deletion | MET for cases (archive is a flag; no delete route). The document part is Phase 8 (T-CASE-12) |
| C-9 on lifecycle routes | MET (C-9 test, T-MATRIX-C INACTIVE) |
| Concurrency (M0 §7): row lock + `expectedStatus` | MET (T-CASE-06d, 11c, 14b) |
| Audit actions `case.status_change`, `case.archive`, `case.reopen` with the allow-listed keys | MET |
| M1–M4 preserved | see §7 |
