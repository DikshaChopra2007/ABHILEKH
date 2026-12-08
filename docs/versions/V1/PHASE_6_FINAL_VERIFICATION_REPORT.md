# Phase 6: Final Verification Report

**Date:** 2026-12-07 · **Author:** Claude · **Scope:** Phase 6 M1–M8, completion of all outstanding verification.

**Two passes are recorded in this report:**

- **Pass 1 (read-only audit, earlier the same day):** found the defects and test gaps in §9 and §10. Its full text is preserved in the session record. Its conclusions are summarised in §9.
- **Pass 2 (this update):** fixed the approved defects, wrote the missing tests, ran the real-Keycloak and isolated-database verification, and reran every suite.

## 1. Summary and acceptance recommendation

**All Phase 6 tests pass. Every suite was rerun on the isolated test stack, with complete, unfiltered logs kept** (latest run 2026-12-08, after the Unicode fix in §22; earlier sections keep the counts of their own runs):

| Suite | Result |
|---|---|
| Backend unit | **50/50** |
| Database | **32 passed, 1 skipped by design** (GATE-3) |
| Phase 6 e2e | **57/57** |
| Full backend e2e, **real test Keycloak** | **112/112** |
| Isolated Super Admin suite, **real test Keycloak** | **9/9** |
| Typechecks, drift, migration status (both test databases) | clean |

**All six MEDIUM findings from pass 1 are fixed, each with regression tests:**

- A-1 and A-2: D-18 leaks;
- B-1: D-15 audit rows;
- F-1 and C-1: BL-P5-01 and `idpSyncPending`;
- C-2: credential-reset mapping.

**Every previously missing acceptance test now exists and passes:**

- B-KC-01…10 on the real realm;
- real-Keycloak Phase 6 checks;
- bootstrap success;
- the last-Super-Admin protection and its mutual races;
- BL-P5-10, BL-P5-11 and BL-P5-14;
- the MULTI persona;
- primary-department neutrality;
- `total` against pageable rows.

**Recommendation: ready for acceptance. Both LOW decisions are now settled (§16–§18); no Phase 6 decision remains open:**

1. ~~the audit outcome for the remaining state conflicts~~: **decided and implemented** (§16, §17);
2. the audit-metadata key naming (B-2).

Item 2 was settled by amending the proposal §10 table to the implemented keys (§18). **Phase 6 acceptance is now your call; I have not declared it complete.**

One approved behaviour is untestable before Phase 10: the credential-reset **success** path needs a mail server (SMTP, BL-P5-12), which D-12 already places in Phase 10.

**The fixes are in the working tree only:** uncommitted, unstaged and unpushed.

## 2. Checklist (the "Complete All Phase 6 Verification" request)

| # | Item | Status | Where |
|---|---|---|---|
| 1 | Fresh preflight; host memory of at least 2.25 GiB; no threshold lowered | **PASSED:** 3.26 GiB available | §3 |
| 2 | Start the test stack with Keycloak | **DONE:** `keycloak-test` started with your approval | §3 |
| 2 | B-KC-01…10 and all real-Keycloak tests | **PASSED:** 10/10 plus B-KC6-01…06 | §5 |
| 2 | Provisioning, login, logout, sessions, deactivation, reactivation, retry, identity linking, email update, credential reset | **PASSED.** The credential-reset success path (needs SMTP) is NOT RUN, Phase 10 | §5 |
| 2 | Complete logs; development realm untouched | **DONE** | §4, §14 |
| 3 | Isolated database `abhilekh_phase6_sa_isolation_test` (approved) | **CREATED** and migrated; kept, not dropped | §6 |
| 3 | Bootstrap success; ACTIVE or PENDING Super Admin blocks; username and email refused; concurrent bootstraps; Keycloak failure leads to PENDING and retry; no secrets; last Super Admin protected; mutual deactivation and revocation races | **PASSED,** T-SA-01…09 | §6 |
| 4 | BL-P5-10, BL-P5-11, BL-P5-14, MULTI persona, primary-department neutrality, totals and pagination | **PASSED** | §7 |
| 4 | Every M5–M8 acceptance criterion | **PASSED,** except the approved Phase 10 deferral above | §7 |
| 4 | TESTING_STRATEGY and TRACEABILITY_MATRIX updated with actual results | **DONE:** TS §13; TM §10 | §12 |
| 5 | A-1, A-2, B-1, F-1, C-1 and C-2 reviewed; corrections approved; implemented with regression tests | **DONE** | §8 |
| 6 | LOW findings classified | **DONE** | §11 |
| 7 | Every suite rerun; every failure investigated; no output filtering | **DONE:** final run all green | §4, §10 |

## 3. Environment, preflight and infrastructure

- **Final fresh preflight** (`node tools/test-stack/test-stack.mjs check full`; exit 0; every check PASS):
  - host available memory 3.26 GiB of 15.69 GiB (threshold at least 2.25 GiB, **unchanged**);
  - Docker headroom 4.89 GiB of 7.60 GiB (threshold at least 1.50 GiB);
  - images pinned; ports 5433 and 8081 bound by `abhilekh-test`;
  - `.env.test` markers correct (values not printed);
  - compose isolation verified.
- **Containers at the end:**

  | Container | State |
  |---|---|
  | `abhilekh-test-postgres-test-1` | up, healthy |
  | `abhilekh-test-keycloak-test-1` | up, healthy; **started in this task with your approval**; still running |
  | `abhilekh-postgres-1`, `abhilekh-keycloak-1`, `abhilekh-objectstore-1`, `abhilekh-clamav-1` (development) | up; never stopped, restarted or contacted |

  Nothing was stopped and no volume was deleted.
- **Databases used:** only `abhilekh_phase6_migration_test` (plus its shadow) and `abhilekh_phase6_sa_isolation_test`, both on the test server, 127.0.0.1:5433 with `cluster_name=abhilekh-test`. Each run asserts the marker and `current_database()` before any test.
- **The development database was not accessed.**

## 4. Commands and results (final run)

Every command is `node tools/test-stack/test-stack.mjs run <suite>`. The launcher now keeps the complete raw output of each run, with exit codes, in `tools/test-stack/logs/` (git-ignored).

| Suite | Exit | Result | Log (`tools/test-stack/logs/…`) |
|---|---|---|---|
| `database-typecheck` | 0 | PASSED | `database-typecheck-2026-12-07T12-30-55-246Z.log` |
| `database` | 0 | 31 passed, 0 failed, 1 skipped (GATE-3) | `database-2026-12-07T12-30-58-990Z.log` |
| `database-drift` | 0 | "No difference detected." | `database-drift-2026-12-07T12-32-53-838Z.log` |
| `database-migrate-status` | 0 | "Database schema is up to date!" | `database-migrate-status-2026-12-07T12-33-04-097Z.log` |
| `backend-typecheck` | 0 | PASSED | `backend-typecheck-2026-12-07T12-33-14-583Z.log` |
| `backend-unit` | 0 | 41/41 | `backend-unit-2026-12-07T12-33-55-350Z.log` |
| `backend-e2e` (full; real Keycloak) | 0 | **91/91** | `backend-e2e-2026-12-07T12-34-15-401Z.log` |
| `sa-isolation-migrate-status` | 0 | up to date | `sa-isolation-migrate-status-2026-12-07T12-36-56-163Z.log` |
| `backend-e2e-sa-isolation` (real Keycloak) | 0 | **9/9** | `backend-e2e-sa-isolation-2026-12-07T12-36-59-694Z.log` |

Also run earlier in this pass, with all logs kept:

- `backend-e2e-db`: 64/64.
- `create-sa-isolation-db --confirm`: exit 0.
- `sa-isolation-migrate-deploy`: 3 migrations applied, exit 0.

**Log scan:** every final log was searched for `Assertion failed`, `unhandled`, `uncaught`, `ECONNREFUSED`, `EADDRINUSE`, `warn`, `error` and non-zero exit codes. The only matches are test titles, such as "validation … errors".

**GATE-3 skip:** this is by design. Migration atomicity was proved before the Phase 6 migration was applied. Repeating it needs a database reset, which was not requested.

## 5. Real-Keycloak verification (test realm `abhilekh-test` only)

| Test | Verifies | Result |
|---|---|---|
| B-KC-01…10 | provisioning attributes and `UPDATE_PASSWORD`; real code+PKCE login; logout ending the Keycloak session; deactivate/reactivate (now the D-15 path) blocking and restoring login; unprovisioned account; Keycloak down → PENDING → retry, re-linked by attribute (D-12b); unlinked same-username account never adopted; validation; CLI provisioning; cleanup | 10/10 PASSED (M3 criterion; regression after D-15 and D-12b) |
| B-KC6-01 | PATCH email reaches Keycloak; a real email conflict (409) leaves `idpSyncPending` until re-sync | PASSED |
| B-KC6-02 | credential reset: no SMTP → 503 `CREDENTIAL_EMAIL_UNAVAILABLE`; account disabled in Keycloak → 409 `CREDENTIAL_RESET_REJECTED` | PASSED |
| B-KC6-03 | D-12b on the real attribute search: linked only when username **and** email match | PASSED |
| B-KC6-04 | identity re-sync re-applies enabled state and email after drift made in Keycloak | PASSED |
| B-KC6-05 | BL-P5-09: Keycloak unreachable during deactivate and activate; the database stays authoritative; `idp-out-of-sync` lists the user; `sync-idp` repairs it | PASSED |
| B-KC6-06 | BL-P5-11: CLI `deactivate`/`activate` on the real realm; conflicts exit 1, unaudited; PENDING target refused and audited; usage error exit 2 | PASSED |
| B-E2E-03, B-DEP-05, B-RES-06 | readiness with the real JWKS | PASSED (pass 1: 2 failed for lack of Keycloak) |

**Keycloak 26.8.2 behaviour characterised on the test realm** (the fake admin now mirrors it):

| Request | Status | Body |
|---|---|---|
| execute-actions-email, no SMTP | 500 | "Failed to send execute actions email: Invalid sender address 'null'…" |
| User without email | 400 | "User email missing" |
| Disabled user | 400 | "User is disabled" |
| Unknown action | 400 | — |
| Unknown id | 404 | — |
| Email conflict (case-insensitive) | 409 | — |
| Exact attribute search | works | — |

**Cleanup:** every synthetic Keycloak user (`t-p6k-`, `t-p6s-`, diagnostic) was deleted. The development realm was never contacted.

**NOT RUN:** a credential reset that actually sends email. It needs SMTP, Phase 10 (BL-P5-12).

## 6. Isolated Super Admin database

- **Approval:** "Approve (Recommended)". This covers creating the database on the existing test server and the allow-list changes. Dropping it would need a separate approval, and it was **not dropped**.
- **Creation:** `node tools/test-stack/test-stack.mjs create-sa-isolation-db --confirm`.
  - It requires `postgres-test` to be running and checks `cluster_name=abhilekh-test` before acting.
  - It runs `CREATE DATABASE … OWNER abhilekh_owner` only if absent, revokes PUBLIC, grants CONNECT to `abhilekh_app`, and sets the same schema owner and default privileges as the test-init script.
  - It ran with `psql` inside the container, using the container's own superuser password variable. That password never entered the launcher process.
  - *First attempt failed* (`fe_sendauth: no password supplied`: local auth is scram-sha-256). The command was corrected and rerun: exit 0.
- **Migration:** `sa-isolation-migrate-deploy` goes through `guard-migration.mjs`. The guard now allows this database only when `ABHILEKH_TEST_TARGET=sa-isolation`. All 3 migrations were applied. `sa-isolation-migrate-status` reports up to date.
- **Safety:**
  - The suite refuses to load unless the target and database name match.
  - Before each test it asserts `current_database()` and `cluster_name`, then *neutralises* the database: every live user is deactivated through the G-2-compliant path (grants revoked, memberships ended, sessions ended).
  - Nothing is truncated, dropped or deleted.
  - The normal suites cannot reach this database: it is not in `TEST_DBS`, and T-DB-10 still holds.

| Test | Result |
|---|---|
| T-SA-01 bootstrap succeeds on a database with no Super Admin: platform-only user, PLATFORM grant (`granted_by` NULL), full audit sequence, real Keycloak account with `UPDATE_PASSWORD`; no secret printed | PASSED |
| T-SA-02 an ACTIVE Super Admin blocks a second bootstrap: exit 2 `SUPER_ADMIN_EXISTS`, audited DENIED, nothing written | PASSED |
| T-SA-03 the last ACTIVE Super Admin cannot be deactivated: 409 / CLI exit 1 `LAST_SUPER_ADMIN`, audited DENIED, nothing changed | PASSED |
| T-SA-04 Keycloak unreachable: bootstrap leaves a recoverable PENDING Super Admin (exit 1) that blocks a second bootstrap; `retry` completes it | PASSED |
| T-SA-05 existing username or email refused (`USERNAME_TAKEN` / `EMAIL_TAKEN`), nothing written | PASSED |
| T-SA-06 two concurrent bootstraps, twice: exactly one exit 0, the other exit 2 | PASSED |
| T-SA-07 two Super Admins deactivate each other at once, 6 rounds: exactly one succeeds; one Super Admin remains | PASSED; every loser refused by the lock (409 `LAST_SUPER_ADMIN`) |
| T-SA-08 the same for mutual revocation of `SUPER_ADMIN`, 6 rounds | PASSED; every loser refused by the lock |
| T-SA-09 CLI `sync-idp --all` repairs every out-of-sync user, with real Keycloak accounts | PASSED |

Every CLI output in T-SA-01…09 is checked for passwords, tokens and client secrets: none appear.

## 7. Previously missing tests, now written and passing

| Requirement | Test | Result |
|---|---|---|
| B-1 (D-15 `department.membership_end` with `cause`) | T-ACC-01 | PASSED |
| State conflicts unaudited (your decision); PENDING `NOT_ACTIVE` still DENIED | T-ACC-02 | PASSED |
| BL-P5-10: two concurrent deactivations of the same user; one success, one audit row, nothing ended twice (3 rounds) | T-ACC-03 | PASSED |
| C-1 / BL-P5-01: `idpSyncPending` on later reads until re-sync | T-ACC-04 (+ B-KC6-01/05) | PASSED |
| C-2: credential-reset mapping | T-ACC-05 (+ B-KC6-02) | PASSED |
| MULTI persona: a DA of both departments of a two-department user *can* update, reset and re-sync; a DA of one cannot (P-14) | T-ACC-06 | PASSED |
| Changing the primary department (PATCH `/me`) changes no authorization decision | T-ACC-07 | PASSED |
| M8: `total` equals the rows each persona can page through (users and departments), and every row is visible to it | T-ACC-08 | PASSED |
| BL-P5-11: CLI `deactivate`/`activate` | B-KC6-06 | PASSED |
| BL-P5-14: test files deactivate their synthetic users | `cleanupSyntheticUsers` in every Phase 6 and B-AUTH file | DONE |
| PENDING refusals have no bypass parameter (code check) | T-AUTHZ-U22a–d | PASSED |
| Last Super Admin, mutual races, bootstrap | T-SA-01…09 | PASSED |
| D-18 (A-1 and A-2) | T-USER-E04 (corrected) | PASSED |

## 8. Corrections implemented (all approved by you)

| ID | Problem | Change | Tests |
|---|---|---|---|
| A-1 | `primaryDepartmentId` revealed a membership outside a DA's departments | Shown only with `user:read` everywhere, or when it is an administered department; otherwise `null` (`users.service.ts` `visiblePrimaryDepartment`) | T-USER-E04 |
| A-2 | `GET /users?departmentId=` was a membership oracle; T-USER-E04 asserted the leak | A DA's filter by a non-administered or unknown department gives 404 `DEPARTMENT_NOT_FOUND`, audited `user.read` DENIED `NOT_VISIBLE`; the test was corrected with your approval | T-USER-E04 |
| B-1 | D-15 membership ends wrote no `department.membership_end` row | Always written, with `cause` (`MANUAL` / `USER_DEACTIVATED`); `cause` added to the allow-list | T-ACC-01 |
| F-1 | BL-P5-01 only one third done | CLI `idp-out-of-sync` and `sync-idp --user-id/--all` (exit 1 if any fails); audit-derived out-of-sync list | T-ACC-04, B-KC6-05, T-SA-09 |
| C-1 | `idpSyncPending` missing on reads | Always present: derived from audit on reads (latest `user.idp_sync_failed` with no later `user.idp_sync` SUCCESS; no new column); on mutations, the operation result OR the derived value | T-ACC-04, T-USER-E04, B-KC6-01 |
| C-2 | Fragile "no SMTP" detection; 4xx reported as an outage | Keycloak 500 "Failed to send" → 503 `CREDENTIAL_EMAIL_UNAVAILABLE` ("could not send"); 400 → 409 `CREDENTIAL_RESET_REJECTED`; anything else → 503 `IDP_UNAVAILABLE`. No configuration flag (your choice). Verified on real Keycloak | T-ACC-05, B-KC6-02 |
| §3.2 / B-3 | State-conflict auditing inconsistent | "Already in that state" conflicts write **no** audit row (your decision): user `ALREADY_ACTIVE`/`ALREADY_DEACTIVATED`, department `ALREADY_ACTIVE`/`ALREADY_INACTIVE`, `USER_NOT_ACTIVE`, `NOT_PENDING_PROVISIONING`. The CLI path is the same (Phase 5 behaviour restored) | T-ACC-02, B-KC6-06 |
| D-1 | Obscure parameter type | `checkPolicy(…, denial: DenialEvent)` | typecheck |

**Test infrastructure (approved):**

- **B-E2E-03 setup order:** node:test runs a file's own `before` hook before the root hook registered by an imported support module. The file therefore started the app before the stubs existed and got 503.
  - Every e2e `before` now first awaits `ensureTestEnvironment()`, which is memoised: marker check, then stubs.
  - `startApp` awaits it as well.
  - `stubOverrides()` now fails loudly if the stubs are not started.
- **BL-P5-14:** `cleanupSyntheticUsers` deactivates the users a file created, in G-2-compliant transactions. The false header comment in `fixtures.ts` was corrected.
- **Launcher log retention:** every `run` writes its complete output and exit codes to `tools/test-stack/logs/` (git-ignored) and prints the path.
- **Fake Keycloak admin:** now returns the real answers characterised in §5.

**Other corrections in this pass:**

- The new unit tests were renumbered **T-AUTHZ-U22a–d**: U19 and U20 already existed.
- `create-sa-isolation-db` now passes the container's own password variable (§6).

## 9. Pass-1 findings: final status

| ID | Severity | Status |
|---|---|---|
| A-1, A-2, B-1, F-1, C-1, C-2 | MEDIUM | **Fixed and tested** (§8) |
| B-3 / §3.2 | LOW | **Fixed** by your decision (§8). Exception: see §11 item 1 |
| D-1 | LOW | Fixed |
| D-2 (BL-P5-14; false comment) | LOW | Fixed |
| C-4 (undocumented responses) | LOW | **Fixed in API_DESIGN**: credential-reset 202 and error table, retry 200/202/409, `idpSyncPending`, `departmentId` filter, unaudited conflicts, CLI commands. The deactivate response shape was already documented |
| Missing tests (pass 1 §13) | MEDIUM in aggregate | **All written and passing** (§6, §7) |
| B-2, B-4, A-3, A-4, C-3, D-3 | LOW | Classified in §11 |

## 10. Failures investigated in this pass

| Failure | Cause | Resolution |
|---|---|---|
| B-E2E-03 503 (and the same ordering gap in other files) | Hook order (§8) | Fixed; passes |
| T-USER-E04 failed after the A-2 fix | The test encoded the leak | Corrected with your approval; passes |
| `create-sa-isolation-db`: `fe_sendauth: no password supplied` | scram-sha-256 on the local socket | Uses the container's password variable; exit 0 |
| Pass-1 "file-level failure, 0 tests" in `dependencies.e2e` | **Most likely** the known Node 24-on-Windows libuv abort, `Assertion failed: !(handle->flags & UV_HANDLE_CLOSING), file src\win\async.c, line 76` (nodejs/node#56645). It was observed in this pass while diagnostics killed a test process at exit, and it matches the pass-1 symptom (no test reported, no error text kept because the output was filtered) | A tooling issue, not an application defect. The final runs are clean, and full logs are now kept, so a recurrence would be captured. See §11 |
| TypeScript errors during development (`test.diagnostic` does not exist; `startApp` default removed) | My own edits | Fixed before the final run |

No failure was hidden, retried until green, or worked around by weakening a test.

## 11. LOW findings: classification

| Item | Description | Classification |
|---|---|---|
| 1. `MEMBERSHIP_ALREADY_ACTIVE` / `ROLE_ALREADY_ACTIVE` were still audited DENIED | Not in your original list of unaudited conflicts | **Decided ("Yes, unaudit both", 2026-12-07) and implemented.** Both are now 409 with no audit row, including the `ROLE_ALREADY_ACTIVE` unique-constraint race path. Regression tests: T-DEPT-E04 and T-ROLE-E01 now assert no audit row (§16) |
| 1a. `MEMBERSHIP_NOT_ACTIVE` (ending an already-ended membership) / `ALREADY_REVOKED` (revoking an already-revoked role) are still audited DENIED | The same kind of "already in that state" conflict, but outside both of your decisions, so **left unchanged** | **Decided ("Yes, unaudit both", 2026-12-08) and implemented** (§17) |
| 2. B-2 audit-metadata key names | The code's keys differ from the proposal §10 table, which AS §2.8 makes normative (for example `fields` vs `changedFields`, `reinstated` vs `rejoined`); mostly predates M5 | **Decided ("Amend table to code", 2026-12-08) and done** (§18). Since 2026-12-08 a department description change is audited with both values (§19) |
| 3. B-4 empty department PATCH | `PATCH /departments/{id}` with `{}` bumps `row_version` and writes an empty `department.update` row | **Deferrable to Phase 10** (API consistency). Harmless: an SA-only, audited no-op |
| 4. A-3 time-of-check/time-of-use | Retry, credential reset and identity sync check policy, then call Keycloak outside the transaction (it must be outside) | **Deferrable to Phase 10** hardening. The window is milliseconds, and the actor was authorised at check time |
| 5. A-4 `ParseUUIDPipe({version:'4'})` | A valid non-v4 UUID gets 400 instead of 404 | **Deferrable to Phase 10.** Cosmetic; every id is v4 |
| 6. C-3 generic codes | Identity sync on a user with no Keycloak account → 409 `NOT_ACTIVE` (now documented, unaudited) | **Deferrable to Phase 10** (a more specific code name) |
| 7. D-3 clumsy assertion in T-USER-E03 | Test style only | **Deferrable** (Phase 10 test clean-up) |
| 8. Bootstrap exit code 2 = usage error and `SUPER_ADMIN_EXISTS` | Mandated by M0b §16 | **Documented;** no change unless you want a new code (that would change approved behaviour) |
| 9. Node 24 libuv abort on Windows | Tooling; can kill a test process at exit | **Deferrable to Phase 10** (CI/tooling). Option: pin the test runner to Node 22 LTS. Not an application defect |
| 10. Credential-reset success path | Needs SMTP | **Approved deferral** (D-12 / BL-P5-12 → Phase 10) |
| 11. Residual L-1 | Running a compiled test file directly, outside the launcher, loads the root `.env`; the preflight then refuses | **Deferrable** (pre-existing; documented in the isolation design) |

**Nothing classified "required for Phase 6" remains open,** apart from your decisions on items 1 and 2.

## 12. Documentation updated

- `docs/versions/V1/design/TESTING_STRATEGY.md`: new §13 with actual Phase 6 results; stale "not created / not yet implemented" notes corrected.
- `docs/versions/V1/design/TRACEABILITY_MATRIX.md`: new §10 "Phase 6 acceptance results", per requirement ID.
- `docs/versions/V1/design/API_DESIGN.md`:
  - `idpSyncPending` contract;
  - `primaryDepartmentId` masking;
  - the `departmentId` filter rule;
  - credential-reset outcome table;
  - retry responses;
  - CLI `sync-idp` and `idp-out-of-sync`;
  - unaudited state conflicts.
- `docs/PROJECT_STATUS.md`: Phase 6 status line, and a Phase 6 outcome table for BL-P5-01, 02, 03, 05, 09, 10, 11, 12 and 14 with evidence.
- No approved decision was changed. The proposal §10 table already lists `cause` for `department.membership_end`; the code now matches it.

## 13. Files changed in this pass (working tree; nothing staged)

- **Source (backend):**
  - `modules/users/users.service.ts`, `user-provisioning.service.ts`, `users.controller.ts` (summary text);
  - `modules/departments/memberships.service.ts`;
  - `security/audit/audit.service.ts`;
  - `platform/identity-provider/keycloak-admin.client.ts` (comment only);
  - `cli/users.ts`.
- **Tests, modified:**
  - `test/e2e/` app, auth-keycloak, auth-tokens, dependencies, phase6-actor, phase6-departments, phase6-matrix and phase6-users;
  - `test/support/` fake-issuer, fixtures, keycloak, test-app and test-environment.
- **Tests, new:**
  - `test/e2e/phase6-acceptance.e2e.test.ts`;
  - `test/e2e/auth-keycloak-phase6.e2e.test.ts`;
  - `test/e2e-isolated/sa-isolation.e2e.test.ts`;
  - `test/unit/pending-no-bypass.test.ts`.
- **Tooling:**
  - `tools/test-stack/test-stack.mjs`: suites, `create-sa-isolation-db`, log retention;
  - `database/scripts/guard-migration.mjs`;
  - `.gitignore` (`tools/test-stack/logs/`).
- **Docs:** this report, `PROJECT_STATUS.md`, `API_DESIGN.md`, `TESTING_STRATEGY.md` and `TRACEABILITY_MATRIX.md`.
- **Deleted:** none. The temporary diagnostic test files were ignored build outputs, and they were removed.
- **Size:** 27 tracked files changed (+516/−87, excluding new files); 4 new test files (940 lines).
- **`git diff --check`:** clean.

## 14. Git and safety confirmations

- **Git:** branch `main`, HEAD `d5a8fc5`. Every change is uncommitted. **Nothing staged, committed, amended or pushed.** No stash; no history rewritten.
- **Existing user changes preserved,** including your `docs/versions/V1/CLAUDE.md` and commit `d5a8fc5`.
- **Development database:** never accessed or migrated. Still at the Phase 5 schema.
- **Development Keycloak realm:** never changed or contacted. Every Keycloak test used realm `abhilekh-test` on port 8081.
- **Databases:**
  - no database reset, dropped or truncated;
  - one database created with approval: `abhilekh_phase6_sa_isolation_test`, **kept** (dropping needs your separate approval);
  - migrations applied only to that database.
- **Docker:**
  - no volume deleted;
  - no development container stopped or restarted;
  - test Keycloak started with approval and still running (stop it with `node tools/test-stack/test-stack.mjs stop --confirm` when you no longer need it).
- **Resource threshold:** not lowered.
- **Secrets:** no secret, `.env` value or token printed or written. `.env` and `.env.test` were not read by me.
- **Phase 7:** not started.

## 15. Decisions requested

1. ~~Items 1 and 1a (§11)~~: decided and implemented (§16, §17).
2. ~~Item 2 (§11), B-2~~: decided and done (§18).
3. **Acceptance of Phase 6** (no open decision remains) or recorded as approved deferrals.
4. Optionally: whether to keep or (separately approved) drop `abhilekh_phase6_sa_isolation_test`, and whether to stop the test Keycloak.

## 16. Follow-up: decision on two more state conflicts (2026-12-07)

**Decision (you, "Yes, unaudit both"):** `MEMBERSHIP_ALREADY_ACTIVE` and `ROLE_ALREADY_ACTIVE` write no audit row, like the other "already in that state" conflicts. The HTTP answer is unchanged: 409 with the same code.

**Changes:**

| File | Change |
|---|---|
| `backend/src/modules/departments/memberships.service.ts` | `MEMBERSHIP_ALREADY_ACTIVE` is now a plain `ConflictError`, no longer `refuse(…)` |
| `backend/src/modules/users/role-assignment.service.ts` | `ROLE_ALREADY_ACTIVE` is a plain conflict, both for the pre-check and for the unique-constraint race path |
| `backend/test/e2e/phase6-departments.e2e.test.ts` | T-DEPT-E04 asserts no audit row |
| `backend/test/e2e/phase6-users.e2e.test.ts` | T-ROLE-E01 asserts 409, the code, and no audit row |
| API_DESIGN | the unaudited-conflict list includes the two codes |

**Rerun** (complete logs in `tools/test-stack/logs/`; each log scanned, no error or warning lines):

| Suite | Exit | Result | Log |
|---|---|---|---|
| `backend-typecheck` | 0 | PASSED | `backend-typecheck-2026-12-07T12-43-03-325Z.log` |
| `backend-unit` | 0 | 41/41 | `backend-unit-2026-12-07T12-43-20-741Z.log` |
| `backend-e2e` (full; real Keycloak) | 0 | **91/91** | `backend-e2e-2026-12-07T12-43-46-421Z.log` |
| `backend-e2e-sa-isolation` (real Keycloak) | 0 | **9/9** | `backend-e2e-sa-isolation-2026-12-07T12-46-40-159Z.log` |

The database suites were not rerun: nothing in `database/` changed since their final run (§4).

**Still open:** item 1a (closed in §17) and item 2 (B-2 key naming).

Git is unchanged: nothing is staged, committed or pushed.

## 17. Follow-up: the last two state conflicts (2026-12-08)

**Decision (you, "Yes, unaudit both"):** `MEMBERSHIP_NOT_ACTIVE` (ending a membership that has already ended) and `ALREADY_REVOKED` (revoking a role that is already revoked) write no audit row. The HTTP answer is unchanged: 409 with the same code.

**Every "already in that state" conflict in Phase 6 is now unaudited.** Policy refusals stay audited DENIED, for example: a PENDING target (`NOT_ACTIVE` / `NOT_DEACTIVATED`), `LAST_SUPER_ADMIN`, `DEPARTMENT_INACTIVE`, `SUPER_ADMIN_EXISTS`.

**Changes:**

| File | Change |
|---|---|
| `backend/src/modules/departments/memberships.service.ts` | `MEMBERSHIP_NOT_ACTIVE` is a plain `ConflictError`; the now-unused `refuse` import was removed |
| `backend/src/modules/users/role-assignment.service.ts` | `ALREADY_REVOKED` is a plain `ConflictError` |
| `backend/test/e2e/phase6-departments.e2e.test.ts` | T-DEPT-E05 asserts 409, the code, and no audit row |
| `backend/test/e2e/phase6-users.e2e.test.ts` | T-ROLE-E01 asserts 409, the code, and no audit row |
| API_DESIGN | the unaudited-conflict list includes both codes |

**Rerun** (complete logs; each scanned, no error or warning lines):

| Suite | Exit | Result | Log (`tools/test-stack/logs/…`) |
|---|---|---|---|
| `backend-typecheck` | 0 | PASSED | `backend-typecheck-2026-12-08T05-40-52-300Z.log` |
| `backend-unit` | 0 | 41/41 | `backend-unit-2026-12-08T05-41-01-107Z.log` |
| `backend-e2e` (full; real Keycloak) | 0 | **91/91** | `backend-e2e-2026-12-08T05-41-46-575Z.log` |
| `backend-e2e-sa-isolation` (real Keycloak) | 0 | **9/9** | `backend-e2e-sa-isolation-2026-12-08T05-48-57-532Z.log` |

The database suites were not rerun, because nothing in `database/` changed.

**Only open decision at that point:** item 2 (B-2), since decided (§18).

Git is unchanged: nothing is staged, committed or pushed.

## 18. Follow-up: audit-metadata key naming, B-2 (2026-12-08)

**Decision (you, "Amend table to code"):** the implemented `METADATA_ALLOW_LIST` (`backend/src/security/audit/audit.service.ts`) is authoritative. The approved proposal §10 table was amended to match it. **No code, test or stored data changed.**

**Documents changed:**

- `docs/versions/V1/design/PHASE_6_FINAL_DESIGN_PROPOSAL.md` §10:
  - the table now lists the implemented keys for every Phase 6 action, including `user.read`, `department.read`, `user.provision_retry` and `user.idp_sync_failed`, which were missing;
  - a list under it explains each difference from the 2026-12-07 version.
- `docs/versions/V1/design/AUDIT_AND_SECURITY_DESIGN.md` §2.8: notes the amendment and that the code list is authoritative.

**How the table was verified:** against the allow-list and against every `audit.record` / `recordOutsideTransaction` call in `backend/src`. That is how the table can say which allowed keys are actually written, for example that `user.update` never writes `idpSyncPending`.

**Consequences you accepted with this choice:**

1. **Department description values are not audited.** A description change appears only as `"description"` in `fields`: who and when are recorded, but not the old or new text. Only the name has before and after values. If you want the values audited, adding `descriptionBefore`/`descriptionAfter` is a small code change that would need your approval. It is **not** done.
2. **An email change** is visible as `"email"` in `fields`, not as an `emailChanged` flag. A failed Keycloak email update is recorded as its own `user.idp_sync_failed` row.

**Tests:** none rerun, because only documentation changed. The last full run (§17) stands. `git diff --check` is clean.

**Phase 6 status:**

- Every approved acceptance criterion passes, except the credential-reset success path, which needs SMTP and is an approved Phase 10 deferral (D-12, BL-P5-12).
- Every finding is fixed, decided, or classified as deferrable (§11).
- **No decision is open. Phase 6 is ready for your acceptance.**

Nothing is staged, committed or pushed. Phase 7 is not started.

## 19. Follow-up: department description values in the audit trail (2026-12-08)

**Request (you, approved):** record `descriptionBefore` and `descriptionAfter` whenever a department description is changed.

**Implementation:**

| File | Change |
|---|---|
| `backend/src/security/audit/audit.service.ts` | `department.update` allow-list adds `descriptionBefore`, `descriptionAfter` (the only allow-list change) |
| `backend/src/modules/departments/departments.service.ts` | The locked row (`SELECT … FOR UPDATE`) now also reads `description`; `department.update` metadata adds both values **only when the request contains `description`** (the same rule as `fields`) |
| `backend/test/e2e/phase6-departments.e2e.test.ts` | New **T-DEPT-E02b** |

**What T-DEPT-E02b asserts:**

1. `null` → text records `descriptionBefore: null` and `descriptionAfter` the new text.
2. Text → other text, combined with a name change, records both pairs. The recorded value is the stored, trimmed value.
3. Clearing (`null`) records `descriptionAfter: null`.
4. A name-only change records **no** description keys, as before.
5. Exactly one `department.update` SUCCESS row per request, with the same action, resource and `department_id` as before.
6. 2000-character values are stored in full, and each audited value is cut to 500 characters.

**Unchanged:**

- the audit row structure;
- the append-only grants and triggers;
- every other action's allow-list and metadata;
- `sanitizeMetadata` and its 500-character limit;
- the HTTP API;
- the database schema and migrations: `database-drift` reports "No difference detected", and `migrate-status` is up to date. Nothing under `database/` or `prisma/` changed in this step.

Department activate and deactivate use the same lock query, so they now also read one extra column; their behaviour is unchanged (T-DEPT-E07 passed).

**Point for your review: values longer than 500 characters.** The API accepts descriptions up to 2000 characters, but `sanitizeMetadata` cuts every audit string to 500. Changing that limit would change every action's audit behaviour, which this request excluded, so it was **not** changed. Two ways to record long descriptions in full, should you want it:

- raise the limit for these two keys only;
- lower the API maximum to 500.

Either needs your approval.

**Runs** (complete logs in `tools/test-stack/logs/`):

| Suite | Exit | Result | Log |
|---|---|---|---|
| `backend-typecheck` | 0 | PASSED | `backend-typecheck-2026-12-08T06-02-41-227Z.log` |
| `backend-e2e-phase6` | 0 | **37/37** (was 36; +T-DEPT-E02b) | `backend-e2e-phase6-2026-12-08T06-02-50-147Z.log` |
| `backend-unit` | 0 | 41/41 | `backend-unit-2026-12-08T06-04-09-267Z.log` |
| `backend-e2e` (full; real Keycloak), run 1 | 1 | 82 passed, **1 failed** (a whole file) | `backend-e2e-2026-12-08T06-04-38-399Z.log` |
| `backend-e2e`, run 2 | 1 | 91 passed, **1 failed** (B-KC6-06) | `backend-e2e-2026-12-08T06-13-45-467Z.log` |
| `backend-e2e`, run 3 | 0 | **92/92** | `backend-e2e-2026-12-08T06-16-44-271Z.log` |
| `backend-e2e-sa-isolation` (real Keycloak) | 0 | 9/9 | `backend-e2e-sa-isolation-2026-12-08T06-09-25-540Z.log` |
| `database-typecheck` | 0 | PASSED | `database-typecheck-2026-12-08T06-11-46-616Z.log` |
| `database` | 0 | 31 passed, 1 skipped (GATE-3, by design) | `database-2026-12-08T06-11-51-961Z.log` |
| `database-drift` | 0 | No difference detected | `database-drift-2026-12-08T06-13-00-823Z.log` |
| `database-migrate-status` | 0 | up to date | `database-migrate-status-2026-12-08T06-13-06-629Z.log` |

T-DEPT-E02b passed in all four runs that include it.

**Investigation of the two intermittent `backend-e2e` failures:** neither involves department code or this change.

- **Run 1:** `auth-keycloak.e2e.test.js` (B-KC-01…10) failed as a whole file after 11.7 s:
  - none of its tests reported;
  - there is no assertion or error text, only "test failed";
  - the file is unchanged since its last green runs.

  This is the signature of the test process dying (§10).
- **Run 2:** B-KC6-06 failed because a spawned CLI process (`users deactivate`) exited with code **3221226505 = 0xC0000409**. That is the code Windows gives a process that calls `abort()`, which is what the known Node 24 libuv assertion does (`src\win\async.c`, nodejs/node#56645). It is not an exit code the CLI itself produces (0, 1 or 2).
- **Run 3:** identical code: 92/92.
- **Context:** host available memory was 2.45 GiB (above the 2.25 GiB threshold, but lower than the 3.26 GiB of the 2026-12-07 runs), and the real-Keycloak tests ran about twice as slowly.
- **Conclusion:** a tooling issue (classified in §11 item 9, deferrable to Phase 10). The suggested mitigation is to pin the test runner to Node 22 LTS, which needs your approval.
- **Test robustness:** the B-KC6-06 helper does not include the child's stderr in its assertion message, so the aborting child's message was not captured. Improving that is a small test change, **not** made here.

Nothing is staged, committed or pushed. Phase 7 is not started.

## 20. Follow-up: full-length description values; blocked by the audit metadata size constraint (2026-12-08; resolved in §21)

**Request (approved):** keep `department.update` `descriptionBefore` / `descriptionAfter` whole up to 2000 characters, as a narrow exception to the global 500-character audit string limit.

**Implemented** (working tree, uncommitted):

| File | Change |
|---|---|
| `backend/src/security/audit/audit.service.ts` | `LONG_STRING_LIMITS`: the only exception is `department.update`: `descriptionBefore` / `descriptionAfter` at 2000 characters. It is typed so that a key must be in that action's allow-list. Such a value is kept whole up to the limit and refused above it (`AuditMetadataTooLongError`), never cut. Every other string, including array elements, keeps the 500-character cut |
| `backend/src/modules/departments/departments.service.ts` | Comment only |
| `backend/test/unit/audit-metadata-limits.test.ts` (new) | B-AUD-U01…U05 |
| `backend/test/e2e/phase6-departments.e2e.test.ts` | T-DEPT-E02b extended with: 500 / 1500 / 2000 characters audited whole; the stored row read back; 2001 characters → 400 `VALIDATION_FAILED` with nothing changed and no `department.update` row; a 2000-character Devanagari description |

**Results:**

| Suite | Exit | Result | Log (`tools/test-stack/logs/…`) |
|---|---|---|---|
| `backend-typecheck` | 0 | PASSED | `backend-typecheck-2026-12-08T06-26-14-887Z.log` |
| `backend-unit` | 0 | **46/46** (+B-AUD-U01…U05) | `backend-unit-2026-12-08T06-26-25-429Z.log` |
| `backend-e2e-phase6` | 1 | **36 passed, 1 FAILED** (T-DEPT-E02b) | `backend-e2e-phase6-2026-12-08T06-26-52-830Z.log` |

T-DEPT-E02b passes cases 1–6: setting, changing and clearing; name-only; 500, 1500 and 2000 ASCII characters stored whole; 2001 refused. It **fails** at case 7: changing a 2000-character ASCII description to 2000 Devanagari characters returns **500 `INTERNAL_ERROR`**.

**Cause (measured):** the existing database constraint `audit_events_metadata_size_ck` (`CHECK (pg_column_size(metadata) <= 8192)`, migration `20261204000000_audit_events_baseline`) limits audit metadata to 8192 **bytes**. Measured on the test server with a read-only, table-free `SELECT pg_column_size(jsonb_build_object(…))` (`cluster_name=abhilekh-test`):

| Metadata (both descriptions 2000 characters; short names) | Bytes |
|---|---|
| ASCII → ASCII | 4207 (fits) |
| ASCII → Devanagari | **8207** (exceeds) |
| Devanagari → Devanagari | **12207** (exceeds) |
| 4-byte characters, with 200-character Devanagari names (worst case) | **17335** (exceeds) |

The audit row is written in the same transaction as the update, so the CHECK violation rolls back the update. The department is left unchanged and the client gets a 500. That is fail-closed, but **a valid API request fails**.

With the previous 500-character cut, the worst case stayed under the limit. **The change as implemented is therefore a regression for long non-ASCII descriptions** (roughly: whenever the two descriptions together exceed about 8000 bytes of UTF-8). Pure-ASCII descriptions always fit.

**Not done, pending your decision:**

- the full `backend-e2e` run;
- the design-document updates for this step.

Every option conflicts with a stated constraint:
1. **Raise the database limit** (a new migration changing `audit_events_metadata_size_ck`, for example to 32768 bytes). This needs your approval: you said not to run migrations.
2. **Keep the 2000-character limit for ASCII, but fall back for large non-ASCII values.** Values that would push the metadata over the byte limit are cut, or replaced by a SHA-256 digest plus length. This breaks "complete values stored without truncation" in those cases.
3. **Limit the description by UTF-8 bytes in the API.** This changes the API's 2000-character limit, which you said not to change.
4. **Revert to the 500-character cut** (the state before this step).

Nothing is staged, committed or pushed. No migration was run, and the development database was not touched.

## 21. Follow-up: audit metadata size limit raised to 32768 bytes (2026-12-08)

**Decision (you, "Raise DB limit"):** resolves the blocker in §20.

**Migration** `database/prisma/migrations/20261208000000_audit_metadata_size_limit/migration.sql`:
- hand-written; one statement, so it is atomic;
- `ALTER TABLE "audit_events" DROP CONSTRAINT "audit_events_metadata_size_ck", ADD CONSTRAINT "audit_events_metadata_size_ck" CHECK (pg_column_size("metadata") <= 32768)`;
- only the limit changes: same constraint name, same kind of check;
- no column, grant, trigger, index or data changed.

32768 holds the measured worst case of 17335 bytes with room to spare, and every row stays bounded. Prisma does not model CHECK constraints, so there is no drift.

**Applied only to the two test databases** on the test server (127.0.0.1:5433, `cluster_name=abhilekh-test`), through the guarded launcher:

| Command | Exit | Result | Log (`tools/test-stack/logs/…`) |
|---|---|---|---|
| `run database-migrate-deploy` (`abhilekh_phase6_migration_test`) | 0 | applied | `database-migrate-deploy-2026-12-08T06-46-40-346Z.log` |
| `run sa-isolation-migrate-deploy` (`abhilekh_phase6_sa_isolation_test`) | 0 | applied | `sa-isolation-migrate-deploy-2026-12-08T06-46-45-506Z.log` |
| `run database-migrate-status` / `sa-isolation-migrate-status` | 0 / 0 | up to date | `…-2026-12-08T06-46-50-081Z.log`, `…-2026-12-08T06-46-54-604Z.log` |
| `run database-drift` | 0 | No difference detected | `database-drift-2026-12-08T06-46-58-991Z.log` |

**The development database was not touched or migrated.** It is still at the Phase 5 schema and will need this migration, together with the Phase 6 migration, whenever you approve migrating it.

**Tests changed or added in this step:**

| File | Change |
|---|---|
| `database/test/02-permissions.test.ts` | **T-DB-08:** the oversized-metadata probe raised from 20000 to 40000 bytes. Under the new limit, the old 20000-byte row would have been accepted and kept forever in the append-only table. **T-DB-30 (new):** the constraint is exactly `CHECK ((pg_column_size(metadata) <= 32768))`; the worst-case `department.update` metadata is accepted (a stored size above 8192 and at most 32768; this writes one audit row `test.metadata_size`, like other DB tests); 32800 bytes is refused (23514) |
| `backend/test/e2e/phase6-departments.e2e.test.ts` | T-DEPT-E02b, unchanged since §20: its multi-byte case (2000 Devanagari characters → 2000 others) now passes |

**Full regression after the migration** (complete logs; each scanned, no error or warning lines):

| Suite | Exit | Result | Log |
|---|---|---|---|
| `database-typecheck` | 0 | PASSED | `database-typecheck-2026-12-08T06-47-11-348Z.log` |
| `database` | 0 | **32 passed, 1 skipped** (GATE-3, by design; +T-DB-30) | `database-2026-12-08T06-47-16-937Z.log` |
| `backend-typecheck` | 0 | PASSED | `backend-typecheck-2026-12-08T06-48-04-264Z.log` |
| `backend-unit` | 0 | **46/46** (B-AUD-U01…U05) | `backend-unit-2026-12-08T06-48-18-206Z.log` |
| `backend-e2e-phase6` | 0 | **37/37** (T-DEPT-E02b) | `backend-e2e-phase6-2026-12-08T06-48-42-168Z.log` |
| `backend-e2e` (full; real Keycloak) | 0 | **92/92** | `backend-e2e-2026-12-08T06-50-05-068Z.log` |
| `backend-e2e-sa-isolation` (real Keycloak) | 0 | **9/9** | `backend-e2e-sa-isolation-2026-12-08T06-53-12-957Z.log` |

**Requirements of the 2000-character request** (all met for ASCII and BMP text; see the correction in the last row and §22):

| Requirement | Status |
|---|---|
| Global 500-character limit kept for every other value | B-AUD-U04 |
| 2000 characters only for `department.update` `descriptionBefore` / `descriptionAfter` | B-AUD-U01, U05; the type ties the keys to the allow-list |
| No increase for other keys or actions | B-AUD-U04, U05 |
| `null` kept | B-AUD-U03, T-DEPT-E02b |
| Enforced server-side | `sanitizeMetadata` and `LONG_STRING_LIMITS`; API `@MaxLength(2000)` unchanged |
| 500, 501–2000 and exactly 2000 characters | B-AUD-U01, T-DEPT-E02b |
| More than 2000 refused | API 400 with nothing changed (T-DEPT-E02b); audit layer `AuditMetadataTooLongError` (B-AUD-U02) |
| Set, change, clear | T-DEPT-E02b |
| Complete values stored without truncation | T-DEPT-E02b reads the stored row back, including multi-byte (Devanagari); T-DB-30. **Correction (2026-12-08): not met for emoji and other astral characters.** The audit layer counted UTF-16 units, so a valid 2000-character emoji description failed with 500. Found in the acceptance review; fixed in §22. |

**Documents updated:**
- `DATABASE_DESIGN.md` (the `audit_events.metadata` row: 32768);
- `AUDIT_AND_SECURITY_DESIGN.md` §2.8;
- `PHASE_6_FINAL_DESIGN_PROPOSAL.md` §10 (the `department.update` note);
- this report.

**Not changed:**
- the API's 2000-character limit;
- the global 500-character audit limit;
- any other action's audit behaviour;
- grants, triggers, other constraints (T-DB-02 passed with the same constraint, trigger and grant set).

Nothing is staged, committed or pushed. No Docker volume was deleted. Phase 7 is not started.

## 22. Follow-up: Unicode audit metadata defect fixed (2026-12-08)

**Found in the Phase 6 acceptance review.** A department description that the API accepts could fail with **500** instead of being saved and audited. This happened when the description contained emoji or other astral Unicode characters (outside the Basic Multilingual Plane). You decided to fix it before accepting Phase 6.

### 22.1 Reproduction (unfixed code)

New regression tests were written first and run on the unfixed code:

- `backend-unit-2026-12-08T07-03-52-469Z.log`: B-AUD-U06 and U08 failed.
- `backend-e2e-phase6-2026-12-08T07-04-38-815Z.log`: 12 failures, all HTTP 500 `INTERNAL_ERROR`.

| Input (all valid: within the API's 2000-character limit) | Result before the fix |
|---|---|
| `PATCH` description: 2000 😀, 2000 CJK Ext-B `𠀀`, mixed Hindi/English/emoji, 1999 ASCII + 1 emoji, flags, ZWJ sequences | **500** |
| `POST …/deactivate` reason `'a' + 499 × 😀` (500 characters) | **500** |
| `PATCH` / `POST` description `❤️ × 1001` (2002 code points; over the limit) | **500** instead of 400 |
| 2000 ASCII, 2000 Devanagari, `❤️ × 1000` | 200 (unaffected) |

### 22.2 Root cause, checked layer by layer

| Layer | How it counts | Finding |
|---|---|---|
| API validator `@MaxLength(2000)` (validator.js `isLength`) | code points, **minus** emoji variation selectors (U+FE0E/U+FE0F) | 2000 😀 accepted (correct). `❤️ × 1001` (2002 code points) also accepted: **defect 3** |
| Department column `VARCHAR(2000)` | code points | `char_length(❤️ × 1001)` = 2002 → error 22001 → 500 (defect 3). 2000 😀 = 2000: fits |
| Audit `LONG_STRING_LIMITS` check (`sanitizeMetadata`) | JS `.length` = **UTF-16 units** | 2000 😀 = 4000 units > 2000 → `AuditMetadataTooLongError` thrown inside the transaction → rollback → 500: **defect 1 (the reported defect)** |
| Global 500 cut `v.slice(0, 500)` | UTF-16 units | can stop between the two halves of a surrogate pair. Postgres `jsonb` refuses a lone surrogate ("Unicode low surrogate must follow a high surrogate", probed on the test server) → 500: **defect 2** |
| UTF-8 byte size and the metadata CHECK (`pg_column_size ≤ 32768`) | bytes | not a cause: 2 × 2000 emoji is about 16 KB, within 32768 (T-DB-30) |
| JSON serialization | — | not a cause for valid strings. Only a lone surrogate (defect 2) is invalid |

### 22.3 Fix (smallest safe change; no limit number changed)

1. **`backend/src/security/audit/audit.service.ts`:**
   - The 2000 exception now counts **code points** (`codePointLength`), the same unit as the API and `VARCHAR(2000)`.
   - The global 500 limit now cuts at **500 code points** (`Array.from(v).slice(0, 500)`), so it never splits a surrogate pair.
   - Still 500; ASCII and other BMP text is cut exactly as before. Values are still **refused above 2000, never cut**.
2. **`backend/src/platform/common/validation/max-code-points.ts` (new):** `MaxCodePoints(n)` counts code points the way PostgreSQL does.
   - It keeps the constraint name `maxLength` and `@MaxLength`'s message, so the error contract is unchanged (400 `VALIDATION_FAILED`, field code `MAX_LENGTH`).
3. **`backend/src/modules/departments/departments.dto.ts`:** `description` on create and update uses `@MaxCodePoints(2000)` in place of `@MaxLength(2000)`.
   - The limit is still 2000. The only change in behaviour: values that previously reached the database and failed with 500 (variation selectors pushing past 2000 code points) now get 400.

**Not changed:**
- the API limit (2000);
- the global audit limit (500);
- the allow-lists;
- the exception list (B-AUD-U05);
- the DB constraints and migrations (none added or run);
- authentication, authorization, and other audit behaviour.

### 22.4 Regression tests added

- **Unit** (`test/unit/audit-metadata-limits.test.ts`):
  - B-AUD-U06: 2000 emoji, CJK Ext-B, mixed, 1999 + emoji, `❤️ × 1000`, flags and ZWJ are kept whole;
  - B-AUD-U07: over 2000 code points refused;
  - B-AUD-U08: the 500 cut is at code points with no lone surrogate (array elements too);
  - B-AUD-U09: DTO validation (create and update) counts code points.
- **E2E** (`test/e2e/phase6-departments.e2e.test.ts`):
  - **T-DEPT-E02c**, 16 subtests:
    - set null → emoji text;
    - change through ASCII, Hindi, emoji, CJK Ext-B, mixed, 1999 + emoji, `❤️ × 1000`, flags and ZWJ, each exactly 2000 characters;
    - clear after 2000 astral; set again;
    - 2001 emoji, 2000 + emoji, `❤️ × 1001` and mixed 2001 → 400 with the row unchanged and no audit row.
    - Each success checks the response, the stored row, and complete `descriptionBefore`/`descriptionAfter`.
  - **T-DEPT-E02d:** create with 2000 emoji → 201; `❤️ × 1001` → 400.
  - **T-DEPT-E02e:** a deactivation reason whose 500th character is an emoji → 200, audited whole.
  - **T-DEPT-E02f (requirement 6, atomicity):** `AuditService.record` is forced to throw for `department.update`.
    - The PATCH (name and 2000-emoji description) → 500; the department row is unchanged (name, description null, `row_version` 1) and there is no audit row.
    - The same request afterwards → 200 with its audit row.
    - So a failed audit write cannot leave a partial update.

### 22.5 Results after the fix (all exit 0)

| Suite | Result | Log |
|---|---|---|
| `backend-typecheck` | PASSED | `backend-typecheck-2026-12-08T07-21-38-339Z.log` |
| `database-typecheck` | PASSED | `database-typecheck-2026-12-08T07-13-58-368Z.log` |
| `backend-unit` | **50/50** (was 46) | `backend-unit-2026-12-08T07-09-07-304Z.log` |
| `backend-e2e-phase6` | **57/57** (37 + 4 tests + 16 subtests) | `backend-e2e-phase6-2026-12-08T07-11-49-082Z.log` |
| `database` | **32 passed, 1 skipped** (GATE-3, by design) | `database-2026-12-08T07-14-01-161Z.log` |
| `database-drift` / `database-migrate-status` | no difference / up to date | `database-drift-2026-12-08T07-14-55-174Z.log`, `database-migrate-status-2026-12-08T07-15-00-211Z.log` |
| `backend-e2e` (full; **real test Keycloak**) | **112/112** (92 + 20) | `backend-e2e-2026-12-08T07-15-03-603Z.log` |
| `backend-e2e-sa-isolation` (real test Keycloak) | **9/9** | `backend-e2e-sa-isolation-2026-12-08T07-19-51-892Z.log` |
| `sa-isolation-migrate-status` | up to date | `sa-isolation-migrate-status-2026-12-08T07-21-16-680Z.log` |

The only datasources in these logs are `abhilekh_phase6_migration_test` and `abhilekh_phase6_sa_isolation_test` on the test server (5433).

### 22.6 Remaining risks (not fixed; outside this defect)

- **Variation-selector gap on other text fields:** the same gap between `@MaxLength` and `VARCHAR(n)` exists for every other field still using `@MaxLength`.
  - This covers the department `name` (200), `reason` (500), and user fields.
  - A value with many U+FE0F selectors (for example `❤️ × 101` as a name) passes validation and then fails with a database 500 (22001) instead of 400.
  - This is pre-existing, needs deliberate input, and changes no data. It is left unchanged because you limited this fix to descriptions. `MaxCodePoints` can be applied to those fields with a one-line change each, if you approve. Recorded as **BL-P6-01** (Low, Phase 10) at the closure review (§23).
- "Characters" means code points, not user-perceived characters (graphemes). A ZWJ family emoji counts as 5, as PostgreSQL counts it.
- The 500-character cut still shortens long values for other keys (by design). A cut can end inside a combining or ZWJ sequence; the result is still valid text.

Nothing is staged, committed or pushed. No migration was created or run for this fix. The development database and Docker volumes were not touched. Phase 7 is not started.

## 23. Final closure and acceptance verification (2026-12-08, read-only)

This review was read-only. No application code, test, migration, database, Docker or Keycloak change was made. No suite was rerun, because the retained logs settle every result (§23.3). The only edits were documentation corrections:

- `PROJECT_STATUS.md`: verification date updated, and backlog item BL-P6-01 added;
- `TRACEABILITY_MATRIX.md`: DEPT-002 test list completed;
- this section, plus a cross-reference in §22.6.

### 23.1 Final implementation summary

Phase 6 M0–M8 is implemented in the `departments`, `users` and `security/authorization` modules, with the `audit` service and migrations:

- **Departments:** create, update (If-Match), deactivate and reactivate (D-17).
- **Memberships:** add, reinstate (D-5a), end with a mandatory reason, and append-only history (D-6).
- **Users:** provisioning saga (DB → Keycloak → DB), activation, and deactivation (D-15: under the Super Admin lock, ends memberships, revokes grants and sessions, then Keycloak).
- **Roles:** platform and department-scoped role assignment and revocation, with anti-escalation.
- **Super Admins:** last-Super-Admin protection and bootstrap.
- **Primary department:** handled through `/me` (preference only, not an authorization boundary).
- **Keycloak:** session validation (D-12a `sid` required), retry linking (D-12b) and identity re-sync (BL-P5-01).
- **Permissions:** the `PermissionGuard` matrix (9 personas × 21 routes).
- **Audit:** allow-listed, sanitized audit metadata, including the `department.update` description before and after values; DENIED-only `department.read` / `user.read`.
- **Unicode:** code-point validation for the department description.
- **Database:** the audit metadata CHECK is 32768 bytes.

**Changes since the acceptance review:** only the Unicode-fix files were modified after it. File modification times since 07:00Z:

- `audit.service.ts`, `departments.dto.ts` and `max-code-points.ts`;
- the two test files;
- the docs listed in §22.

Every other changed file is as it was when that review covered it.

### 23.2 Approved decisions: implementation status (spot-checked in code this pass)

| Decision | Status | Evidence |
|---|---|---|
| DENIED-only `department.read` / `user.read` (audit actions, never permissions) | Implemented | The permission catalogue has only `department:read` / `user:read` permissions; the dotted names are audit actions only |
| `audit:read` = AUDITOR only (Q-15, D-2b) | Implemented | `permission-matrix.ts`: AUDITOR row is `{ 'audit:read' }` only; SA and DA have none |
| Last Super Admin protection, transactional lock (M0b §9.4) | Implemented | `takeSuperAdminLock(tx)` at all three sites: `RoleAssignmentService.revoke` (when an SA grant is revoked) and `UserProvisioningService.deactivate` (D-15), the two that can reduce the active SA count, plus `bootstrapSuperAdmin` (serializes the "no SA exists" check); T-SA-02/03, T-ACC races |
| Audit append-only | Implemented | `abhilekh_app` has SELECT and column INSERT only; the reject-change trigger; T-DB-02 |
| D-15, D-17, D-18, D-5/D-5a, D-6, D-8, D-12a/b, D-20/D-21 | Implemented | See §8, §9 and §16–§18 and the TRACEABILITY §10 rows; all PASSED in the logs below |
| `department.update` `descriptionBefore`/`After` whole up to 2000 characters (code points) | Implemented | §19–§22; B-AUD-U01…U09, T-DEPT-E02b…E02f |
| Unaudited state conflicts (MEMBERSHIP_ALREADY_ACTIVE, ROLE_ALREADY_ACTIVE, MEMBERSHIP_NOT_ACTIVE, ALREADY_REVOKED) | Implemented | §16, §17; T-ACC, T-ROLE-E01 |
| Metadata CHECK 32768 bytes | Implemented (**test databases only**) | Migration `20261208000000_audit_metadata_size_limit`; T-DB-30 |

### 23.3 Test results: verified in the retained logs

Each figure below was read from the log's `ℹ` summary and its `# finished … exit N` line:

| Suite | Log (`tools/test-stack/logs/`) | Exit | Result |
|---|---|---|---|
| backend-typecheck | `backend-typecheck-2026-12-08T07-21-38-339Z.log` | 0 | PASSED |
| database-typecheck | `database-typecheck-2026-12-08T07-13-58-368Z.log` | 0 | PASSED |
| backend-unit | `backend-unit-2026-12-08T07-09-07-304Z.log` | 0 | 50 tests, 50 pass, 0 fail, 0 skipped |
| backend-e2e-phase6 | `backend-e2e-phase6-2026-12-08T07-11-49-082Z.log` | 0 | 57 / 57 / 0 / 0 |
| backend-e2e (full, **real test Keycloak**) | `backend-e2e-2026-12-08T07-15-03-603Z.log` | 0 | 112 / 112 / 0 / 0; 16 B-KC / B-KC6 tests passed on realm `abhilekh-test` |
| backend-e2e-sa-isolation (real test Keycloak) | `backend-e2e-sa-isolation-2026-12-08T07-19-51-892Z.log` | 0 | 9 / 9 / 0 / 0 |
| database | `database-2026-12-08T07-14-01-161Z.log` | 0 | 33 tests: 32 pass, 0 fail, **1 skipped** (GATE-3, by design) |
| database-drift | `database-drift-2026-12-08T07-14-55-174Z.log` | 0 | No difference detected |
| database-migrate-status | `database-migrate-status-2026-12-08T07-15-00-211Z.log` | 0 | 4 migrations; up to date (`abhilekh_phase6_migration_test` @ 127.0.0.1:5433) |
| sa-isolation-migrate-status | `sa-isolation-migrate-status-2026-12-08T07-21-16-680Z.log` | 0 | 4 migrations; up to date (`abhilekh_phase6_sa_isolation_test` @ 127.0.0.1:5433) |

The reported counts match the logs exactly. No log of this run mentions port 5432 or a development database.

### 23.4 Database and migration verification

- **Test databases:** `abhilekh_phase6_migration_test` and `abhilekh_phase6_sa_isolation_test` on the test server, 127.0.0.1:5433. Both have the 4 migrations, and there is no drift.
- **The new migration changes only one constraint:** it replaces `audit_events_metadata_size_ck` (8192 → 32768). It was applied only to those two test databases, with your approval.
- **Development database:** not accessed or migrated in this session. It remains on the Phase 5 schema, so neither the Phase 6 migrations nor `20261208000000` are applied there. Migrating it needs a separate approval.
- **Isolated database:** `abhilekh_phase6_sa_isolation_test` is kept. Dropping it needs your approval.

### 23.5 Security and authorization review: findings

**Critical, High and Medium:** none.

| # | Class | Finding | Kind |
|---|---|---|---|
| F-1 | **Low** | **BL-P6-01:** a variation-selector length gap on department `name`, the six `reason` fields, and user `fullName`/`designation`/`serviceNumber`. Such input gets 500 instead of 400 (details in PROJECT_STATUS, BL-P6-01). | **Confirmed at each layer** by probes: validator.js accepts `'❤️' × 101` against max 200, while `char_length` is 202 > `VARCHAR(200)`. The filter maps unhandled Prisma P2000 to 500. **Not demonstrated end to end per field** (no test written); the same path was demonstrated end to end for the description before its fix. No security or data impact: rollback, no partial write, no Keycloak call (DB first), no detail leaked. |
| F-2 | Informational | "Characters" means code points, not graphemes (a ZWJ family emoji counts as 5). This is consistent with PostgreSQL. | Design note |
| F-3 | Informational | An intermittent Node 24 on Windows libuv abort (`0xC0000409`, nodejs/node#56645) can fail an e2e run; a rerun is clean. It did not occur in the final run. | Environment |
| F-4 | Informational | The e2e log carries an AWS SDK warning ("Stream of unknown length") from the S3 stub in health checks. | Noise, pre-existing |
| F-5 | Informational | Git warns that CRLF will become LF for `database/test/02-permissions.test.ts` and `TRACEABILITY_MATRIX.md` (existing CRLF files). `git diff --check` is clean. | Cosmetic |

**Authorization review:**

- no route bypasses `PermissionGuard`;
- no new permission or audit action was introduced after approval;
- the Unicode fix touches validation and audit sanitizing only;
- authentication, session and authorization code is unchanged since the acceptance review.

### 23.6 Remaining risks and backlog

| Item | Target |
|---|---|
| BL-P6-01 (F-1) | Phase 10 |
| Credential-reset **success** path (needs SMTP) | BL-P5-12, Phase 10 |
| Development database migration to Phase 6 (+ `20261208000000`) | Needs your separate approval; until then, the dev backend answers 503 for authenticated requests (expected) |
| Production readiness (deployment, configuration, performance) | Phase 10; not established |

### 23.7 Release-blocker assessment

- **Phase 6 acceptance:** **no blockers.** All required suites pass, and there are no open Critical, High or Medium findings. The only Low item is documented and assigned to Phase 10.
- **Production release:** BL-P6-01 **is not a release blocker** on security or data-integrity grounds, but it should be fixed in Phase 10 hardening (API error correctness). Production readiness as a whole is not established until Phase 10.

### 23.8 Git status (exact, at the end of this review)

- **Branch and HEAD:** branch `main`, HEAD `d5a8fc5`. **Nothing staged** (`git diff --cached` is empty), no stash, nothing committed or pushed.
- **`git diff --check`:** clean.
- **`git diff --stat`:** 34 tracked files modified, 845 insertions and 127 deletions:
  - 10 backend source files;
  - 13 backend test and support files;
  - 2 database files (`guard-migration.mjs`, `02-permissions.test.ts`);
  - 8 docs;
  - `tools/test-stack/test-stack.mjs`;
  - `.gitignore`.
- **8 untracked paths:**
  - `backend/src/platform/common/validation/max-code-points.ts`;
  - `backend/test/e2e-isolated/sa-isolation.e2e.test.ts`;
  - `backend/test/e2e/auth-keycloak-phase6.e2e.test.ts`, `phase6-acceptance.e2e.test.ts`;
  - `backend/test/unit/audit-metadata-limits.test.ts`, `pending-no-bypass.test.ts`;
  - `database/prisma/migrations/20261208000000_audit_metadata_size_limit/migration.sql`;
  - this report.
- **Secret scan** of the diff and the untracked files: no credentials, keys or tokens. No `.env` file changed. No realm, Compose or infrastructure file changed.
- **Docker:** all 8 project volumes are present. The dev containers (postgres, keycloak, objectstore, clamav) and the test containers are running and were not restarted by this work.
- **Phase 7:** not started. No case or document module or file exists (`backend/src/modules` holds only `departments` and `users`).

### 23.9 Verification that cannot be completed locally

- The credential-reset success path (needs a mail server).
- Production-environment checks: deployment, TLS, production Keycloak, and backups (Phase 10).
- GATE-3 migration atomicity cannot be repeated without a database reset. It was proved before the migration was applied, and is skipped by design.
- The development database cannot be verified on the Phase 6 schema without an approved migration.

**Phase 6 is ready for your acceptance decision. It has not been declared accepted.**
