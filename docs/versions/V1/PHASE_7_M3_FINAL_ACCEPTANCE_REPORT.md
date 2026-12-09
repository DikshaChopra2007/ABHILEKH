# Phase 7 M3 — final acceptance report (case membership and history)

**Date:** 2026-12-08
**Status:** **ACCEPTED WITH FOLLOW-UPS** by the product owner on 2026-12-09 (§0). M4 is not started.

Sources:
- `PHASE_7_M3_REPORT.md` (the implementation report)
- `PHASE_7_M3_FINAL_ACCEPTANCE_AUDIT.md` (the audit that found F-1 to F-10)
- `PHASE_7_M3_SECURITY_REMEDIATION_REPORT.md` (F-1, F-2, F-3)
- `PHASE_7_M3_REMAINING_FINDINGS_REVIEW.md` (F-4 to F-10, and the F-4 and F-6 work)
- This report adds the F-5 change and the decision review.

---

## 0. Product-owner decision record (2026-12-09)

**M3 status: ACCEPTED WITH FOLLOW-UPS** (product owner, 2026-12-09). The acceptance requirements were re-verified before this status was recorded (§0.3).

### 0.1 Decisions approved by the product owner (exactly as implemented; no behaviour changed)

| Item | Decision |
|---|---|
| D-M3-1 | **APPROVED.** `PATCH` on the lead's row → 409 `CANNOT_REMOVE_LEAD`, audited |
| D-M3-2 | **APPROVED.** `SELF_MODIFICATION_FORBIDDEN` (403, audited) on every member route, in any letter case |
| D-M3-3 | **APPROVED.** Adding through an INACTIVE department → 409 `DEPARTMENT_INACTIVE`, audited |
| D-M3-4 | **APPROVED.** Unknown user or department → 422 `USER_NOT_ELIGIBLE` / `ROLE_NOT_HELD` |
| D-M3-5 | **APPROVED.** `CURSOR_SIGNING_KEY` (required in production; random per process elsewhere) |
| D-M3-6 | **APPROVED.** The response shapes in §5 |
| D-M3-7 | **APPROVED.** 422 `USER_NOT_ELIGIBLE` audited DENIED with the reason code (and the target, F-6) |
| D-M3-8 | **APPROVED.** Unknown, other-case or closed member id → 404 `CASE_MEMBER_NOT_FOUND`, unaudited |
| F-3 | **APPROVED.** Naming the current lead → 409 `CASE_MEMBER_ALREADY_ACTIVE`, unaudited |
| F-5 | **APPROVED.** eligible-members: a valid trimmed search term is required; at most 20 rows per page |
| F-7 | **ACCEPTED.** No audit row for unknown, other-case or closed member ids (as D-M3-8) |
| F-8 | **DEFERRED TO PHASE 10.** The cursor key implementation is unchanged |
| F-9 | **ACCEPTED.** Cursors need no expiry or filter binding for M3 |
| F-10 | **ACCEPTED.** Low-risk, informational |

### 0.2 Documentation corrections made with this decision

- `API_DESIGN.md` §1.3: a route-specific exception (eligible-members: at most 20 rows, `q` required), pointing to §8. All other routes keep the general limit of 1–100.
- `TRACEABILITY_MATRIX.md` CASE-010: adds T-CASE-F4a–F4d, T-CASE-F5a–F5c, T-CASE-F6, T-CASE-SEC01 and T-CASE-SEC02. Each identifier was checked against `backend/test/e2e/phase7-members.e2e.test.ts`.

### 0.3 Re-verification before recording acceptance (2026-12-08/09, no code change since the last full run)

- **Canonical ids:** 16 of 16 `@IsUUID` fields carry `@CanonicalUuid()`. The 3 controllers use `UuidParamPipe`, and no controller uses a raw `ParseUUIDPipe`. The guard canonicalizes case and department ids.
- **Self checks:** every self check uses `sameId` (7 call sites). No raw `=== actor.userId` comparison remains. The Phase 6 target snapshot uses the database id.
- **F-6:** the target is still recorded on DENIED rows (`mutate()`).
- **Focused re-run:**

  | Suite | Result |
  |---|---|
  | `backend-unit` | 69/69 |
  | `backend-e2e-phase7` | 42/42 |
  | `backend-e2e-phase6` | 60/60 |

  T-CASE-SEC01/02, T-CASE-F4a–F4d, F5a–F5c, F6, T-SEC-UUID-01…03 and U01…U05 all passed. The Phase 6 run's reported wall-clock duration (about 10 h) reflects the computer sleeping during the run; all its tests passed.
- **Latest complete full run** (§6, after the F-5 change): full e2e 157/157, Super Admin isolation 9/9, drift and migration status clean.

### 0.4 Follow-ups (not part of M3)

1. **Development database migration to Phase 7, and T-INT-11:** separate approval, with the exact SQL, expected effects and recovery plan. **Update 2026-12-09: done** with approval; T-INT-11 passes ([`DEV_DATABASE_PHASE7_MIGRATION.md`](DEV_DATABASE_PHASE7_MIGRATION.md)).
2. **Git commit of M1–M3:** separate approval. **Update 2026-12-09: done** (`7fab687`).
3. **Phase 8:**
   - revoke a RESTRICTED_VIEWER's document grants on removal;
   - `relatedDocumentId` in history;
   - document-level effects of membership.
4. **Phase 10:**
   - F-8 (secret entropy checks);
   - request rate limiting (R-4; it also limits repeated eligible-members searches).
5. **Phase 9 (optional):** reconsider cursor expiry (F-9) when Auditors read audit events with cursors.

---

## 1. Summary (as presented for the decision)

- All ten audit findings are now **fixed, accepted, or deferred with a reason**. Nothing blocking remains.
- **F-5** (the eligible-members search could be used as a cross-department user directory) is fixed:
  - a search term is now required and trimmed first;
  - the page size is capped at 20;
  - the response contains only eligible pairings.
- Every regression suite passes on the isolated test stack. The full end-to-end suite with the real test Keycloak passed 157/157.
- The eight M3 design decisions and three audit items still need **your explicit approval**. None of them has been approved yet; this report does not assume approval.

**Recommendation: ACCEPT WITH FOLLOW-UPS** (§9). The follow-ups are your approvals in §5, plus the deferred items in §8.

---

## 2. Status of F-1 to F-10

| ID | Severity | Finding | Status | Evidence |
|---|---|---|---|---|
| F-1 | High | M3 self-modification bypass with an upper-case id | **Fixed** | T-CASE-SEC01; `PHASE_7_M3_SECURITY_REMEDIATION_REPORT.md` |
| F-2 | High | The same bypass in Phase 5/6 | **Fixed** | T-SEC-UUID-01…03, T-SEC-UUID-U01…U05 |
| F-3 | Medium | 500 when naming the current lead in upper case | **Fixed**: 409 `CASE_MEMBER_ALREADY_ACTIVE` | T-CASE-07e, T-CASE-SEC02. The code needs your confirmation (§5) |
| F-4 | Low | Missing permanent tests for audit probes P6, P7, P9, P10 | **Fixed** | T-CASE-F4a…F4d |
| F-5 | Medium | eligible-members usable as a cross-department directory | **Fixed** (§3) | T-CASE-F5a…F5c |
| F-6 | Low | Refused adds and lead swaps did not name the target | **Fixed** | T-CASE-F6 |
| F-7 | Low | A member id from another case: 404, not audited | **Accept** (same as Phase 6), needs your confirmation | T-CASE-07c, T-CASE-F4c |
| F-8 | Low | Cursor key checked for length, not randomness | **Deferred** to Phase 10 (configuration hardening) | B-CFG-02 |
| F-9 | Info | Cursors never expire and are not tied to the filters | **Accept**, needs your confirmation | history e2e test, T-CASE-U11 |
| F-10 | Info | Small timing difference for unknown user ids | **Accept** | — (no practical effect) |

---

## 3. F-5: what was exposed, what changed, how it is tested

### 3.1 Exposure before the change

`GET /cases/{caseId}/eligible-members?caseRole=…`:
- **Who could call it:** the lead and the Department Admin (DA) of the owning department (`case.member:manage`).
- **The search term `q` was optional.** Without it, the route listed every ACTIVE user who qualified for the case role, up to 100 per page.
- **Reach:** for CONTRIBUTOR (forensic expert), REVIEWER (prosecutor) and RESTRICTED_VIEWER (court authority), that meant those users in **every** department. Each row showed username, full name, designation, and the department (id, code, name) they qualify through.
- **A further gap:** `q` was checked for length *before* trimming, so `q="   "` passed, was then trimmed to nothing, and returned the full list.

This conflicted with the intent of:
- **D-2b:** no user directory for users without `user:read`. An Investigating Officer has none.
- **D-18:** a Department Admin must not learn of memberships outside their own departments.

### 3.2 Check against the approved decisions

| Decision | What it requires | After the change |
|---|---|---|
| Q-02 (individual cross-department membership) | A lead or DA must be able to find and assign an eligible person from another department | Kept: cross-department FE, PR and CA pairings are still found and can be assigned (T-CASE-F5b) |
| D-2b (no general directory) | No browsable listing of users | A search term is required; whitespace-only is refused; 20 rows at most per page |
| D-18 (DA sees only their own department data) | No unrelated memberships disclosed | Only the one (user, department) pairing that makes the person eligible is shown. It is needed, because `POST /members` requires it as `viaDepartmentId`. Other memberships and roles never appear (T-CASE-F5b) |
| Q-03 (Court Authority access restricted and individual) | Court authorities are reached only through individual assignment | A court authority is found only by a search for that role, and assignment remains individual |
| API §8 (approved route) | "Search users eligible for a role: `?caseRole=REVIEWER&q=…`" | Unchanged: the approved route is already written as a search |
| API §1.3 (generic paging) | `q` 2–100 characters; `limit` 1–100 | `q` as §1.3, now required. **`limit` 1–20 on this route only**: a tightening you asked for. Recorded in API §8 (M3 note) |

**Result:** the change is consistent with every approved decision. The one API-contract difference, the 20-row page cap, narrows the generic range at your instruction. It does not widen anything.

### 3.3 The change

**Files:**
- `backend/src/modules/cases/case-members.dto.ts`: `EligibleMembersQueryDto`.
- `backend/src/modules/cases/case-members.service.ts`: `eligible()`.

**What changed:**
- **`q` is required.** It is trimmed, then checked: 2–100 characters (counted as code points), no U+0000, a single value. Missing, empty, whitespace-only, too short or too long → 400 `VALIDATION_FAILED`.
- **`limit` is 1–20** (default 20); **`offset` is 0–10 000**.
- **`sort` is no longer accepted** (400). It was silently ignored before, and the order is fixed: owning department first, then name.
- **The service** no longer has an unfiltered branch: it always applies the search.
- **`%` and `_` in the search term are matched literally**, as before.

**Response shape: unchanged.**
```
{ data: [ { user: { id, username, fullName, designation },
            viaDepartment: { id, code, name },
            currentCaseRole } ],
  page: { limit, offset, total } }
```

Never returned: e-mail, account status, platform or department roles, other memberships, Keycloak data.

**Order of checks:** validation runs before the case check, so every caller gets the same 400 for a malformed query, as for invalid UUIDs (API §1.5). A refused caller still gets 404 or 403, with no data.

**Updated existing tests:** four existing requests that had no `q` now include one. Their purpose (authorization checks) is unchanged.

### 3.4 Permanent tests (`backend/test/e2e/phase7-members.e2e.test.ts`)

| Test | Covers |
|---|---|
| T-CASE-F5a | `q` missing, empty, spaces only, tabs and newlines only, 1 character, 1 character after trimming, 101 characters, NUL, repeated → 400 and no audit row. `limit` 21, 100 and 0, `offset` 10 001 and `sort` → 400. `limit=20` accepted. Default 20. `q` trimmed. `%%` and `__` match nothing. A non-member gets the same 400 |
| T-CASE-F5b | Only eligible pairings: CONTRIBUTOR returns the owning-department PO plus FEs from two other departments, each through their FE department. A user who is IO in the owning department and FE elsewhere appears as INVESTIGATOR through the owning department only, with **no trace of the other membership**. An IO of another department is not an INVESTIGATOR candidate. These never appear for any role: deactivated, revoked, Super Admin, Auditor, DA-only, inactive department. The exact response keys. Paging with `limit=2` (same total, every row once, empty after the end). Search on username (case-insensitive), full name and designation. `currentCaseRole` once assigned |
| T-CASE-F5c | Authorization and IDOR: the lead and the owning DA → 200. INVESTIGATOR, REVIEWER and RESTRICTED_VIEWER members → 403 `CASE_ROLE_FORBIDDEN`, audited, no data. Super Admin, Auditor, a same-department non-member, a DA of another department and an IO of another department → 404, audited, no data. A random case → 404. The lead of another case → 404 on this one. An upper-case case id gives the same answers |

---

## 4. Security audit results (current state)

| Area | Result |
|---|---|
| Authentication | Unchanged (global guard, real test Keycloak in the full e2e suite) |
| Self-modification (rule 1) in any letter case | Refused on every member route and every Phase 5/6 route (F-1, F-2) |
| Department membership alone gives no case access | Verified (T-AUTHZ-11/12/23, T-CASE-F5c) |
| Super Admin, Auditor, non-members | 404 on all 7 M3 routes, audited |
| IDOR: case, member and user ids | Case re-authorized on every request; member rows filtered by case; unknown and ineligible users get the same answer |
| Exactly one lead, including under concurrency | Verified (T-CASE-07d, T-CASE-SEC02) |
| Audit | SUCCESS rows are atomic with the change. Every refusal writes one DENIED row, and add and lead-swap refusals name the target (F-6). Repeats and 404 lookups are unaudited by design |
| Data minimisation of eligible-members | A search, never a directory (F-5) |
| Signed cursors | HMAC-SHA256, tied to the case; tampering → 400; production requires the key |
| No secrets or personal data in logs or responses | No e-mail in any member response; no key or token logged |

---

## 5. Decisions as presented for approval

**All approved on 2026-12-09 (§0.1).** At the time of presentation they were not yet approved. Each is the M3 implementation of a point the approved design left open (`PHASE_7_M3_REPORT.md` §5), or an audit item.

| # | Decision or finding | Implemented as | Tests | Security and product effect | Needs your approval? |
|---|---|---|---|---|---|
| D-M3-1 | `PATCH` on the lead's row | 409 `CANNOT_REMOVE_LEAD`, audited (reuses an approved code) | T-CASE-07b | The lead changes only through `POST /lead`, so a lead can never vanish by a role change | **Yes** (recommended) |
| D-M3-2 | Scope of `SELF_MODIFICATION_FORBIDDEN` | All member routes: self-add, own-row change or removal, a lead swap naming the caller as new or old lead; any letter case | T-CASE-08, 07e, SEC01 | Applies AUTHORIZATION_DESIGN §6.2 rule 1 fully. A DA who is also an IO cannot place themselves on a case | **Yes** (recommended) |
| D-M3-3 | Adding through an INACTIVE department | 409 `DEPARTMENT_INACTIVE`, audited | C-9 test, T-CASE-F4d | Consistent with D-3 and D-17 | **Yes** (recommended) |
| D-M3-4 | Unknown user or department id | 422 `ROLE_NOT_HELD`, the same as ineligible | T-AUTHZ-22 | Ids cannot be probed by a different error. `INACTIVE_USER` still tells a deactivated account apart (an approved code) | **Yes** (recommended) |
| D-M3-5 | `CURSOR_SIGNING_KEY` (and F-9) | Required in production (32–512 characters); a random key per process elsewhere. Cursors tied to the case, no expiry, not tied to the filters | T-CASE-U11, B-CFG-02, history test | Production fails closed without a key. No expiry is harmless: a cursor only moves a position inside a case the caller is re-authorized for | **Yes** (recommended) |
| D-M3-6 | Response shapes | `{ lead, previousLead }` from `POST /lead`; `endCause` on members; the eligible-members row above | 07a–07e, eligible tests, T-CASE-F5b | No e-mail, Keycloak subject or row version is ever returned | **Yes** (recommended) |
| D-M3-7 | Auditing of 422 `USER_NOT_ELIGIBLE` | Audited DENIED with the reason code, and now the target (F-6) | T-AUTHZ-22, T-CASE-F4a, F6 | Attempts to assign ineligible people are traceable | **Yes** (recommended) |
| D-M3-8 (and F-7) | Unknown, foreign or closed member id | 404 `CASE_MEMBER_NOT_FOUND`, unaudited | 07b, 07c, T-CASE-F4c | Same as Phase 6 `MEMBERSHIP_NOT_FOUND`. Nothing is revealed; probing leaves no trace, but ids are random UUIDs | **Yes** (recommended; any change should cover Phase 6 too) |
| F-3 | Error for naming the current lead | 409 `CASE_MEMBER_ALREADY_ACTIVE`, unaudited | T-CASE-07e, SEC02 | Means "already true"; consistent with other repeats; no audit row for a harmless repeat | **Yes** (recommended) |
| F-5 | eligible-members as a search | §3 | T-CASE-F5a…F5c | §3.2 | Implemented as you directed. **Please confirm** the 20-row cap as part of the API contract |
| F-8 | Cursor key randomness | Deferred | B-CFG-02 | A weak key only lets a caller move within a case they can already read | No (Phase 10 already covers configuration review) |
| F-10 | Timing difference | Accepted | — | No practical effect | No |

---

## 6. Regression test results

All suites ran on the isolated test stack only, with `node tools/test-stack/test-stack.mjs run <suite>`, one suite at a time, after the F-5 change.

| Suite | Pass | Fail | Skipped | Notes |
|---|---|---|---|---|
| `backend-typecheck` | exit 0 | – | – | |
| `backend-unit` | 69 | 0 | 0 | |
| `backend-e2e-phase7` | 42 | 0 | 0 | 39 before + 3 new F-5 tests |
| `backend-e2e-phase6` | 60 | 0 | 0 | |
| `backend-e2e` (full, real test Keycloak) | 157 | 0 | 0 | 154 before + 3 new; 310.9 s |
| `backend-e2e-sa-isolation` | 9 | 0 | 0 | |
| `database-drift` | PASSED | | | "No difference detected." |
| `database-migrate-status` | PASSED | | | 6 migrations, up to date |
| `sa-isolation-migrate-status` | PASSED | | | 6 migrations, up to date |
| `database` | **NOT RUN** | | | No SQL, migration, constraint or database-permission change in this step |

The first background run of the last group was stopped from outside partway through the full e2e suite. It had passed every test it reached. No process was left running, and the stopped suites were then **re-run in full**. The table shows the complete re-run.

---

## 7. Development database and Git

- **Development database:** not touched; still on the Phase 6 schema. No migration was applied anywhere.
  - Phase 7 routes will not work there until its Phase 7 migration is approved separately, with its exact SQL. T-INT-11 is still pending for the same reason.
- **Test databases:** only the isolated `postgres-test`. The `abhilekh_phase6_sa_isolation_test` database was kept.
- **Keycloak, Docker:** no configuration change; no container started or stopped.
- **Git:**
  - While this step was running, 57 files were **staged outside this session** (the whole Phase 7 work, including the F-5 change). I did not stage anything and did not change the index.
  - Not staged:
    - two later one-line edits, in `PHASE_7_M3_REPORT.md` and `PROJECT_STATUS.md`;
    - this report (untracked).
  - Nothing committed, pushed or stashed; the last commit is still `96933d1` (Phase 6).
  - All earlier work (Phase 7 M1–M3, the remediation, your `CLAUDE.md` change) is preserved.
  - `git diff --check` is clean.
- **Files changed in this F-5 step:**
  - `backend/src/modules/cases/case-members.dto.ts`
  - `backend/src/modules/cases/case-members.service.ts`
  - `backend/test/e2e/phase7-members.e2e.test.ts`
  - `docs/versions/V1/design/API_DESIGN.md` (the §8 M3 note)
  - this report
  - one line each in `PHASE_7_M3_REPORT.md` and `PROJECT_STATUS.md`

---

## 8. Remaining limitations and deferred items

- **Development database migration to Phase 7, and T-INT-11:** needs your separate approval with the exact SQL, expected effects and recovery plan.
- **Phase 8:**
  - revoking a RESTRICTED_VIEWER's document grants on removal;
  - `relatedDocumentId` in history;
  - document-level effects of membership.
- **Phase 10:**
  - F-8 (secret entropy checks);
  - request rate limiting (accepted risk R-4).
- **eligible-members:** a determined lead or DA can still run many 2-character searches. Every such search needs case-management rights and only reveals people eligible for that role. This is accepted for V1; rate limiting arrives in Phase 10.
- **Guard-level refusals:** these come from callers who can never hold any case permission, such as a Super Admin or an Auditor. They still record only the permission, not the target, because the guard does not read the request body.

---

## 9. Final recommendation

**ACCEPT WITH FOLLOW-UPS.**
- **Code:**
  - every audit finding is fixed, or accepted or deferred with a reason;
  - no open defect or vulnerability remains in M3;
  - all suites pass, including the full end-to-end suite with the real test Keycloak (157/157).
- **Follow-ups:**
  1. your explicit approval of the decisions in §5;
  2. the separate development-database migration (when you choose);
  3. the deferred items in §8.

**Outcome (2026-12-09):** the product owner approved the decisions in §5 and accepted M3 **WITH FOLLOW-UPS** (§0). M4 has **not** been started.
