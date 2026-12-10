# Phase 7 (Case Management) — comprehensive audit and stabilization report

**Date:** 2026-12-09
**Scope:** Phase 7 M1–M5 (database foundation, case management, membership and history, authorization matrix, lifecycle).
**Authoritative references:** `IMPLEMENTATION_PLAN.md`, `PHASE_7_M0_READINESS.md` (§3 checklist, §6 decisions, §7 risks), `PHASE_7_M1_SCHEMA_DESIGN.md`, `AUTHORIZATION_DESIGN.md` §6–§8, `AUDIT_AND_SECURITY_DESIGN.md` §2, `API_DESIGN.md`, the M1–M5 milestone reports and reviews, and `TRACEABILITY_MATRIX.md`.
**Environment:** the isolated test stack only:
- test PostgreSQL 17.12 on 127.0.0.1:5433, databases `abhilekh_phase6_migration_test` and `abhilekh_phase6_sa_isolation_test`;
- test Keycloak 26 on :8081.

Every suite ran one at a time through the guarded launcher, after its memory check passed. The development database, Docker volumes, Keycloak realm configuration and Docker/WSL memory settings were not touched.

## 0. Summary

- **Every Phase 7 requirement in the M0 checklist is implemented and covered by tests that ran and passed** (§1).
- **The audit found no confirmed defect**, so no application code, schema or test was changed (§7).
- **Final regression:**
  - 74 unit tests;
  - 49 database tests (47 passed, 2 skipped by design);
  - 174 end-to-end tests including 16 against the real test Keycloak;
  - 9 Super Admin isolation tests;
  - all migration, drift and typecheck gates.
- **Nothing failed.** The skips and the untestable items are listed in §9.
- **FU-M4-1 is done (addendum, 2026-12-09).** You chose Option A (keep P-11), and it was implemented as a test only. It PASSED, and the full e2e suite was re-run: 175/175 (§6.3).
- **Recommendation:** Phase 7 is ready to close and Phase 8 can follow, after two steps: committing the M4/M5 work, and formally closing the official M6/M7 steps (§11).

## 1. Requirements compliance matrix

All tests below ran in this audit and PASSED unless stated otherwise.

| Requirement | Implementation | Evidence (tests) | Status |
|---|---|---|---|
| CASE-001 create | `POST /cases`; IO of the owning department; creator becomes LEAD in the same transaction | T-CASE-01, 01b, 02, 02b; T-DB-34 | **MET** |
| CASE-002 unique reference | `<DEPT>-<YYYY>-<NNNNNN>`, IST year, per-department gap-free counter | T-CASE-01, 04, 04b; T-DB-33, 39 | **MET** |
| CASE-003 title and metadata | Allow-listed DTO; code-point limits; U+0000 refused | T-CASE-03, T-CASE-01b / T-AUTHZ-16; T-DB-32 | **MET** |
| CASE-004 owning department | NOT NULL, FK RESTRICT, immutable (G-5) | T-DB-31, 35 | **MET** |
| CASE-005 creator | `created_by` from the Actor only | T-CASE-01, 01b | **MET** |
| CASE-006 view | CasePolicy; RESTRICTED_VIEWER summary; DA metadata view | T-AUTHZ-02/11/12/23, T-MATRIX-C (response keys per persona) | **MET** |
| CASE-007 update | `PATCH` with If-Match; LEAD or INVESTIGATOR; read-only when CLOSED or archived | T-CASE-05, 05b, 13, 11b, T-MATRIX-C | **MET** |
| CASE-008 priority and status | Enums; `POST /status` (LEAD), Q-04, `expectedStatus` | T-CASE-06a…e, T-DB-35, T-MATRIX-C | **MET** |
| CASE-009/010 members | List, add, change role, remove; eligible members; lead swap | T-CASE-07a…e, 08, F4a…d, F5a…c, F6, T-AUTHZ-22, 24 | **MET** |
| CASE-011 assignment changes recorded | `case_events` + audit row in one transaction | T-CASE-09, 07a…e | **MET** |
| CASE-012 only authorized cases | SQL predicate before count and paging | T-AUTHZ-03, T-MATRIX-C (listing = GET for every persona and state), T-CASE-U unit parity | **MET** |
| CASE-013 search, filter, sort, page | `q`, filters, allow-listed sort, limit ≤ 100, stable tie-break | T-CASE-10 | **MET** |
| CASE-014 history | Append-only `case_events`; `GET /history`, HMAC cursor | T-CASE-09, history tests, CASE-014 lifecycle test, T-DB-40 | **MET** |
| CASE-015 archive and reopen | Archive: LEAD or DA, only CLOSED. Reopen: owning DA, reason | T-CASE-11a…c, 14, 14b, C-9 lifecycle test | **MET** |
| CASE-016 no physical deletion | No DELETE or TRUNCATE grant; no delete route; archive is a flag | T-DB-38, 40, 45; T-AUTHZ-20 route inventory; T-CASE-11b | **MET for cases.** The document part (T-CASE-12) is Phase 8 |
| CASE-017 transactional consistency | One transaction per operation; fault injection rolls everything back | T-CASE-04, 04b; concurrency tests T-CASE-06d, 11c, 14b, 08 | **MET** |
| RBAC-004 / RBAC-007 | CasePolicy before data; deny by default; route coverage | T-MATRIX-C (12 personas × 14 routes × 4 states), T-GUARD-U1…U5, T-AUTHZ-20, T-AUTHZ-07 | **MET** |
| Q-02 cross-department pairings | Only FE→CONTRIBUTOR, PR→REVIEWER, CA→RESTRICTED_VIEWER cross-department | T-AUTHZ-22, T-DB-36, 44, T-CASE-F4a | **MET** |
| Q-03 / K-1 Court Authority | RESTRICTED_VIEWER: summary only; no members, history or lead id | T-MATRIX-C, T-AUTHZ-03, T-CASE-E06 | **MET** for Phase 7. Document grants are Phase 8 |
| Q-04 lifecycle | 11 transitions; CLOSED/archived read-only; reopen by DA | T-CASE-06a/b, T-DB-35 (5 × 5 grid in the database) | **MET** |
| Q-32 | Removal allowed on CLOSED and archived; add, change and swap refused | T-CASE-13, T-MATRIX-C | **MET** |
| C-9 / D-3 / U-1 | Owning department INACTIVE: read-only for members, DA loses the case. INACTIVE via-department: 409 | C-9 tests, T-AUTHZ-08 (case part), T-MATRIX-C INACTIVE, T-DB-43 | **MET** |
| D-16 / Q-13 categories | `GET` for every ACTIVE user; `POST`/`PATCH` SA only; OTHER protected | T-CAT-E01, E02, T-DB-41, T-MATRIX-C | **MET** |
| Audit catalogue (M1 §7.1) | 12 actions, allow-listed keys, DENIED-only `case.read` | Exact-metadata assertions in every success test; matrix DENIED counts; T-DB-30 | **MET** |

## 2. Functional audit

The audit read the Phase 7 module (`backend/src/modules/cases/*`, `case-role-matrix.ts`, `permission.guard.ts`) against the design. Findings:

- **Check order** (M1 design §5: 401 → 403 guard → 404 → 403 role → 409 inactive department → 409 state → 412/428 → 422) is followed by create, update, every member route and the three lifecycle routes. T-MATRIX-C confirms the order cell by cell.
- **Locking:**
  - every mutation locks the case row `FOR UPDATE` first, then other rows `FOR SHARE` in the design's order;
  - serialization is proven by the concurrency tests for references, member add, lead swap, status, archive and reopen.
- **Data returned per persona:**
  - the item and the listing use the same visibility rule. `visibleCasesWhere` is the SQL form of `caseAccess`; the unit tests prove them equivalent, and T-MATRIX-C confirms it over HTTP;
  - `q` searches only the reference and title, never the description, so a RESTRICTED_VIEWER can't probe the description through search;
  - the `leadUserId` filter excludes restricted rows (D-M2-2).
- **Validation:** every stored Phase 7 text field uses `@MaxCodePoints`, which counts like PostgreSQL `char_length`. So the Phase 6 defect BL-P6-01 (variation selectors → 500) **does not affect Phase 7**. Every id in a body or query is validated as a UUID and canonicalized.
- **Minor, not a defect:** after a successful change, the response is read back outside the transaction. If access were lost in the few milliseconds between the commit and that read, the caller would get 404 after a completed change. The change itself is committed and audited correctly; only the response would be misleading.

## 3. Security audit

| Area | Result | Evidence |
|---|---|---|
| IDOR | Not visible ⇒ 404 with the same body as a random id, for every route and state. Membership rows of another case → 404 `CASE_MEMBER_NOT_FOUND` | T-MATRIX-C, T-AUTHZ-23, T-CASE-07c, F4c |
| Privilege escalation | No case role can assign a lead, reopen, or (except LEAD) change status. RESTRICTED_VIEWER: no members or history. Mass assignment → 400 | T-MATRIX-C, T-CASE-01b / T-AUTHZ-16, T-CASE-06c |
| Cross-department access | Department membership never shows a case (IO2, PO2, DA2 → 404). Only the 3 approved cross-department pairings. Re-checked on every access | T-MATRIX-C, T-AUTHZ-22, 24, T-DB-36, 44 |
| Role and membership enforcement | A revoked role makes an open row worthless (404 on the next request); a deactivated user → 403 `USER_NOT_ACTIVE` | T-AUTHZ-07 (case part), T-AUTHZ-24, T-MATRIX-C GONE persona |
| UUID canonicalization | Paths through `UuidParamPipe`, bodies and queries through `@CanonicalUuid`; comparisons in code use `sameId`. F-1/F-2 fixes intact | T-CASE-SEC01/02, T-SEC-UUID-01…03, T-SEC-UUID-U01…U05, T-GUARD-U1 (canonical id audited) |
| Self-modification | Add, change, remove and lead swap of oneself → 403, audited (any letter case) | T-CASE-07, SEC01 |
| Super Admin isolation | SA and AUDITOR: 404 on every case route, 403 on the listing, never eligible; SA bootstrap, last-SA protection and lock | T-MATRIX-C, T-GUARD-U1/U5, T-CASE-F4a, T-SA-01…09 |
| Court Authority restrictions | Summary only; no lead user id in the item or the listing; no members, history or eligible-member search | T-MATRIX-C, T-AUTHZ-03 |
| Inactive users and departments | Deactivated user refused at authentication. C-9 and D-3 as designed; the database guards repeat them | C-9 tests, T-AUTHZ-08, T-DB-34…36, 43 |
| Case lifecycle authorization | Status: LEAD. Archive: LEAD or DA. Reopen: DA only. CLOSED/archived read-only; stale status refused and audited | T-CASE-06…14, T-MATRIX-C |
| Audit-event correctness | One SUCCESS row per change with exactly the allow-listed keys; one DENIED row per refusal; documented exceptions unaudited; reasons cut at 500 in the audit copy only; audit failure rolls everything back | Every Phase 7 e2e test checks the audit rows; T-CASE-04; T-DB-30 |
| Database bypass | The runtime role can't disable triggers, delete, truncate, insert an ineligible member, skip the state machine, archive an open case or remove the only lead | T-DB-38, 45 |

**No confirmed security defect.** The accepted residual risks are in §10.

## 4. Keycloak test results (real isolated test Keycloak, full `backend-e2e` suite)

All 16 real-Keycloak tests ran and **PASSED**:

| Area | Tests | Result |
|---|---|---|
| Provisioning, linking, retry, never adopting an unlinked account | B-KC-01, 06, 07, 08, 09; B-KC6-03 (D-12b) | PASSED |
| Login (code + PKCE), `/me`, login audited | B-KC-02 | PASSED |
| Logout ends both the ABHILEKH and the Keycloak session; token refused afterwards | B-KC-03 | PASSED |
| Deactivation disables the Keycloak account and blocks the live token; reactivation restores login | B-KC-04 | PASSED |
| Unprovisioned account → 403 `USER_NOT_PROVISIONED` | B-KC-05 | PASSED |
| Email change, conflict → `idpSyncPending`; identity re-sync after drift | B-KC6-01, 04 | PASSED |
| Keycloak unreachable during deactivate and activate (BL-P5-09); CLI deactivate/activate (BL-P5-11) | B-KC6-05, 06 | PASSED |
| Credential reset without a mail server → 503 `CREDENTIAL_EMAIL_UNAVAILABLE` | B-KC6-02 | PASSED |
| Clean-up of synthetic Keycloak accounts | B-KC-10 | PASSED |

The same run covered the following with the fake OIDC issuer (signed tokens, real JWKS verification):
- token validation: signature, algorithm, issuer, audience, expiry, `typ`, `sid`;
- session handling, role revocation on the next request (P-11), and the Phase 5/6 authorization tests.

All 174 tests passed.

**Not run:** a credential reset that **actually sends** email. It needs SMTP, an approved Phase 10 deferral (D-12, BL-P5-12). It is **BLOCKED**, not passed.

## 5. Database verification

| Check | Result |
|---|---|
| `database-typecheck` | PASSED |
| `database` (49 tests, including T-DB-30…45 for Phase 7) | PASSED: 47 passed, 0 failed, **2 skipped** (GATE-3 and M-3 atomicity; runnable only before their migration is applied, both proven before application) |
| `database-migrate-status` (migration test DB) | PASSED: 6 migrations, schema up to date |
| `sa-isolation-migrate-status` | PASSED: 6 migrations, schema up to date |
| `database-drift` | PASSED: no difference detected |
| `database-migration-diff` (migrations vs. `schema.prisma`) | PASSED: "This is an empty migration" |
| Read-only inspection (test DB) | 10 Phase 7 triggers, all enabled. 13 foreign keys. Indexes: cases 10, case_members 5, case_categories 3, case_events 2, counter 1. Runtime role: no DELETE or TRUNCATE on any case table (writes through column-level grants). Migration history: 6 applied, plus 4 rolled-back rows left on purpose by the atomicity tests |
| Constraints and triggers | T-DB-32 (CHECKs), 33 (uniqueness), 34–37 (G-4…G-7), 40 (append-only history), 41 (categories) |
| Transactions and rollback | T-DB-39 (rollback leaves no reference gap); T-CASE-04/04b (audit failure rolls back everything) |
| Concurrency | T-DB-39 (concurrent references), T-DB-43 (with Phase 6 department and user deactivation); app level T-CASE-06d, 08, 11c, 14b |

## 6. Historical defect review

### 6.1 Earlier findings: are the fixes still effective?

| Finding | Origin | Status now | Re-verified by (this run) |
|---|---|---|---|
| F-1 upper-case UUID self-modification bypass (M3) | Phase 7 M3 audit, High | Fixed, effective | T-CASE-SEC01, T-GUARD-U1 |
| F-2 the same bypass in Phase 5/6 | M3 audit, High | Fixed, effective | T-SEC-UUID-01…03, U01…U05 |
| F-3 500 when naming the current lead in upper case | M3 audit, Medium | Fixed (409 `CASE_MEMBER_ALREADY_ACTIVE`) | T-CASE-07e, SEC02 |
| F-4 missing tests for probes P6/P7/P9/P10 | M3 audit, Low | Fixed | T-CASE-F4a…d |
| F-5 eligible-members as a directory | M3 audit, Medium | Fixed (q required, ≤ 20 rows) | T-CASE-F5a…c |
| F-6 refusal rows not naming the target | M3 audit, Low | Fixed | T-CASE-F6 |
| F-7, F-9, F-10 | M3 audit | Accepted by you | — |
| F-8 cursor key randomness | M3 audit, Low | **Open, deferred to Phase 10** | B-CFG-02 (length check only) |
| D-M2-1…4 (create 409 for an inactive-department IO; RV lead id; any UUID version; stale-Actor create) | M2 review | Effective | T-CASE-02, 02b, E06, T-AUTHZ-03, T-MATRIX-C |
| M5 review: stale status audited | M5 review | Effective | T-CASE-06c, 06d |
| BL-P5-01, 09, 10, 11, 14 | Phase 5/6 | Effective | T-ACC-03/04, B-KC6-01/04/05/06, `cleanupSyntheticUsers` |
| BL-P5-12 credential-reset success path | Phase 5 | **Open, Phase 10 (needs SMTP)** | B-KC6-02 checks the no-SMTP answer only |
| BL-P6-01 variation-selector length gap (Phase 6 fields → 500) | Phase 6, Low | **Open, Phase 10.** Phase 7 fields are not affected (§2) | — |
| T-INT-11 table list (Phase 7 tables) | Dev migration step | Fixed on 2026-12-09 | Not re-run here (it targets the dev environment; §9) |

### 6.2 FU-M4-1: account deactivation during `PATCH /cases/{id}`

**Can it be implemented and tested safely in Phase 7? Yes.** It needs no infrastructure, no Keycloak change and no new mechanism. The pattern already exists in T-CASE-02b:
1. build the Actor as the request would, while the user is active;
2. deactivate the user in the database;
3. call `CasesService.update` directly with that out-of-date Actor.

The test is deterministic and runs on the isolated test database. A true HTTP race is not reliable, because the Actor is rebuilt per request.

**What the code does today** (read from the code; no test exists yet):
- Only case **creation** re-checks the caller inside its transaction (D-M2-4). That re-check exists to prevent a 500 from database guard G-4.
- `PATCH /cases/{id}`, the member routes, lead swap and the lifecycle routes decide on the Actor built at the start of the request. So do all Phase 6 administrative operations.
- The database guards check the *target* (case state, member eligibility), not the *caller*.
- A user deactivated in the milliseconds between "request authenticated" and "case row locked" would therefore have that one change committed and audited under their name. Their **next** request is refused (proven by T-AUTHZ-07 and B-KC-04).

**This is the approved design.** P-11 (Phase 6, approved) says: "No authorization data cached across requests; revocation takes effect on the next request".

**The decision is yours, because it decides what the test asserts:**

| Option | Behaviour | Cost |
|---|---|---|
| **A. Keep P-11** | FU-M4-1 asserts that the in-flight change completes and is attributed correctly, and that the next request is refused | Test only. Consistent with all of Phase 6 |
| **B. Re-check the caller under lock** for every case change: user ACTIVE, plus the role and membership behind the case row, `FOR SHARE`, after the case-row lock | A deactivation that commits first wins; the change → 403/404, audited. FU-M4-1 asserts the refusal | A small shared helper for update, member, lead and lifecycle routes; 2–3 extra queries per change; deadlock analysis needed (D-15 locks the user row `FOR UPDATE` and never touches `cases`, so no cycle is expected). Phase 6 administrative routes would still follow P-11 |

**Recommendation: A for Phase 7.** The window is milliseconds, P-11 is approved and applied everywhere else, and every such change is audited and attributable. Consider B as part of Phase 10 hardening, for case and administrative routes together, rather than for case routes alone. FU-M4-1 stayed open until you chose. Nothing was changed for it during the audit itself.

**Your decision (2026-12-09): Option A, keep P-11, test only.** See §6.3.

### 6.3 Addendum: FU-M4-1 implemented (test only, 2026-12-09)

**Test:** `FU-M4-1 / P-11 account deactivated while PATCH /cases/{id} is in flight…` in `backend/test/e2e/phase7-cases.e2e.test.ts`.

**How it simulates the race, deterministically and over real HTTP.** The test temporarily wraps `CasesService.update` in the running test app. This is test code only; the application is unchanged, and the original method is restored in a `finally`. So the real request goes through authentication, the ActorResolver and the permission guard while the account is ACTIVE. Then, before the update transaction starts:
1. the test confirms that the user is still ACTIVE (authorization was established while active);
2. it deactivates the account with the D-15 effects (grants revoked, memberships and sessions ended, status DEACTIVATED) in a committed transaction;
3. it confirms that the user is DEACTIVATED, then lets the original method run with the Actor the request already built.

This is more faithful than the service-level approach proposed in §6.2: it uses the real HTTP pipeline, request id and audit context, not a hand-made Actor.

| Requirement | Verified by the test | Result |
|---|---|---|
| 1. Authorization established while the user is active | User ACTIVE when the service is called; the Actor is the one the request resolved | PASSED |
| 2. Deactivation before the in-flight operation completes | Deactivation committed before the update transaction starts | PASSED |
| 3. The operation completes with correct history and audit | 200, new title, `rowVersion` 2, ETag `"2"`. One `CASE_UPDATED` event (actor = the user, request id = the request, exact before/after). Exactly one `case.update` SUCCESS audit row (actor, case, department, exact metadata). No DENIED row. The lead row stays (D-15) | PASSED |
| 4. The next request is refused | Next `PATCH` → 403 `USER_NOT_ACTIVE`, with one `auth.access_denied` DENIED row; next `GET` → 403. Case unchanged, no new history, no further `case.update` row | PASSED |
| 5. It represents P-11 accurately | P-11: "No authorization data cached across requests; revocation takes effect on the next request". The in-flight request keeps the authorization it established; the very next request re-reads the account and is refused | PASSED |

**Behaviour change:** none. No application code, authorization rule, schema or configuration changed. Option B was not implemented.

## 7. Defects discovered and corrected

| # | Severity | Finding | Action |
|---|---|---|---|
| — | — | **No confirmed defect in Phase 7** | No code, schema, test or configuration change was made |

Observations that are **not** defects, kept as information:
1. The read-back after a commit (§2) can return 404 if access is lost in that instant. Cosmetic; no data risk.
2. The backend e2e suites set no per-test timeout (the database suites do), so a real hang would not fail on its own. Pre-existing and not Phase 7-specific; a candidate for Phase 10.

## 8. Regression test results (this audit, 2026-12-09, 14:25–14:38)

| Suite | Command (`node tools/test-stack/test-stack.mjs run …`) | Result |
|---|---|---|
| Database typecheck | `database-typecheck` | PASSED, exit 0 |
| Database | `database` | PASSED, exit 0: 49 tests, 47 passed, 0 failed, 2 skipped |
| Migration status (migration test DB) | `database-migrate-status` | PASSED: 6 migrations, up to date |
| Drift | `database-drift` | PASSED: no difference |
| Migration diff | `database-migration-diff` | PASSED: empty migration |
| Migration status (SA isolation DB) | `sa-isolation-migrate-status` | PASSED: up to date |
| Backend typecheck | `backend-typecheck` | PASSED, exit 0 |
| Unit | `backend-unit` | PASSED, exit 0: 74 tests, 74 passed |
| Full e2e: Phase 4 platform, Phase 5 authentication, Phase 6, Phase 7 and real Keycloak | `backend-e2e` | PASSED, exit 0: 174 tests, 174 passed, 0 failed, 0 skipped (419 s) |
| Super Admin isolation (real Keycloak) | `backend-e2e-sa-isolation` | PASSED, exit 0: 9 tests, 9 passed |

`backend-e2e-phase6`, `backend-e2e-phase7` and `backend-e2e-db` were not run separately: they are subsets of `backend-e2e`, which ran all their files. `database-atomicity` and `database-phase6` are likewise subsets of `database`.

**Addendum re-runs after FU-M4-1 (2026-12-09, 14:45–14:58):**

| Suite | Result |
|---|---|
| `backend-typecheck` | PASSED, exit 0 |
| `backend-e2e-phase7` | PASSED, exit 0: 60 tests, 60 passed, 0 failed, 0 skipped |
| `backend-e2e` (full, real test Keycloak) | PASSED, exit 0: 175 tests, 175 passed, 0 failed, 0 skipped; 16 real-Keycloak tests |

The unit, database and SA isolation suites were not re-run: the addendum changed only an e2e test file, which none of them load.

## 9. Skipped, blocked and not-run tests

| Item | Status | Reason |
|---|---|---|
| GATE-3 and M-3 migration atomicity | **SKIPPED** (2) | Runnable only before their migration is applied. Both passed before application (Phase 6, Phase 7 M1) |
| Credential reset that sends email | **BLOCKED** | Needs SMTP. Approved Phase 10 deferral (BL-P5-12) |
| T-CASE-12 (documents unchanged and downloadable after archive) | **NOT RUN** | Needs documents (Phase 8, planned in M0) |
| FU-M4-1 | **Now PASSED** (addendum) | Written after your Option A decision (§6.3) |
| `tools/infra-check` integration (T-INT-01…) | **NOT RUN** in this audit | It inspects the development stack, which this audit does not touch. Last run PASSED on 2026-12-09 with T-INT-11 updated |
| Development database exercised by a signed-in user | **NOT RUN** | The dev DB has no Super Admin yet (DEV_DATABASE_PHASE7_MIGRATION.md) |

## 10. Remaining risks

| Risk | Level | Handling |
|---|---|---|
| P-11 in-flight window (FU-M4-1) | Low | Accepted by you (Option A); behaviour now pinned by a test (§6.3). Option B could be considered in Phase 10 for case and administrative routes together |
| DENIED-row volume from a signed-in user (R-4) until rate limiting | Low | Accepted risk; BL-P5-04, Phase 10 |
| Cursor key checked for length, not randomness (F-8) | Low | Phase 10 |
| BL-P6-01 (Phase 6 fields only) | Low | Phase 10 |
| No per-test timeout in the backend e2e suites | Low | Phase 10 candidate |
| `API_DESIGN.md` still marked PROPOSED as a document | Process | For the official M7 report |
| RESTRICTED_VIEWER `documentCount` and grant revocation on removal | Planned | Phase 8 hooks (M0 §3) |
| Host standby during long runs (seen twice) | Environment | Keep the machine awake during full regressions |

## 11. Phase 7 readiness recommendation

**Phase 7 is functionally complete, secure as designed and verified on the isolated test stack. I recommend closing it and moving to Phase 8 after these steps:**
1. ~~Decide FU-M4-1~~ **Done:** Option A, test written and passing (§6.3).
2. **Commit the M4/M5 work.** It is still uncommitted:
   - modified: 4 backend files and 4 docs;
   - untracked: 5 files, plus this report;
   - after the addendum, `phase7-cases.e2e.test.ts` (already listed) also holds the FU-M4-1 test.
3. **Close the official M6 (full regression) and M7 (report) steps.** This audit's §8 run can stand as M6 evidence if you accept it. M7 would record the Phase 7 decisions, including the M5 decisions and API_DESIGN's status.

**Closure record (2026-12-10):**
- Step 2 is done: the M4/M5 work and this report are committed as `069a037` (2026-12-09).
- Step 3 is done: **you formally accepted this audit** as the closure of the official M6 (the §8 runs and the §6.3 re-runs) and M7 (this report, with the M4 and M5 reports) steps.
- **Phase 7 is complete.**
- The acceptance does not approve `API_DESIGN.md` as a whole document, which stays PROPOSED. The deferred items in §9–§10 remain open as listed.

Phase 8 had not been started at closure.

## 12. Git state

- HEAD: `a14debc`.
- The working tree was unchanged by the audit's testing (compared before and after). The only file the audit adds is this report (untracked).
- Addendum: the FU-M4-1 test was added to `backend/test/e2e/phase7-cases.e2e.test.ts`, and the records were updated (`PHASE_7_M4_REPORT.md`, `PROJECT_STATUS.md`, `CLAUDE.md`, `TRACEABILITY_MATRIX.md`).
- Nothing staged, committed, stashed or pushed.
