# Phase 7 M1 report: case database foundation

**Date:** 2026-12-08 · **Design:** [`PHASE_7_M1_SCHEMA_DESIGN.md`](design/PHASE_7_M1_SCHEMA_DESIGN.md) rev. 2, approved 2026-12-08 (Δ1–Δ7, G-4…G-7, the 12 audit actions, U-1 = 409).

**Scope of M1:** the database layer only. No backend code, API endpoint or audit allow-list changes yet (M2–M5).

## 1. Implemented

| Area | What |
|---|---|
| Enums | `case_status`, `case_priority`, `case_role` (equal to the TS constants; T-DB-31) |
| Tables | `case_categories` (seed `OTHER`), `cases`, `case_reference_sequences`, `case_members`, `case_events` |
| Case numbers (Q-12, Δ6) | Assigned by the `SECURITY DEFINER` trigger `cases_set_reference` (fixed `search_path`), with a per-department, per-year counter. The app has **no privilege** on the counter; numbers are gap-free and the year is the Indian (IST) year |
| G-4 | A new case needs an ACTIVE owning department, an active category and a creator who is an ACTIVE `INVESTIGATING_OFFICER` there. It starts as NEW, not archived; the database sets the timestamps |
| G-5 | Immutable identity; C-9 freeze (no change while the owning department is INACTIVE); the Q-04 state machine; CLOSED read-only except archive and reopen; `row_version` +1 and timestamps from the database |
| G-6 (Δ7) | Member insert: open case, ACTIVE owning department, ACTIVE user, ACTIVE via-department and membership, an eligible unrevoked role (`case_role_eligible`, the §6.3 table). Update: close once, never reopen; removal allowed on CLOSED/archived cases (Q-32), not under C-9 |
| G-7 | Deferred constraint triggers: exactly one active Lead Investigator per case at every commit |
| `case_events` | Append-only (UPDATE/DELETE/TRUNCATE rejected, owner too); `occurred_at` from the database; details ≤ 128 KiB (Δ5) |
| Grants | `REVOKE ALL`, then SELECT/INSERT plus column-level UPDATE only; no DELETE/TRUNCATE anywhere; identity sequence revoked |

**Deviations from the design, both recorded in the design doc:**
1. **Prefix index on `reference_number`.** Prisma 7.10.1 creates a B-tree `varchar_pattern_ops` index but doesn't read the operator class back, so drift checks always failed (T-DB-03, 04, 12a, 12b). The first migration was already applied to the isolated test database, and applied migrations are never edited. So a second migration, `20261209000100_cases_reference_prefix_index`, recreates the index as a partial (always-true) index, which Prisma ignores. T-DB-31 checks with `EXPLAIN` that prefix searches still use it.
2. **SQLSTATEs follow Phase 6:** `23514` for refused states and eligibility, `P0001` for immutability and append-only violations. Draft 2 said `P0001` for everything.

## 2. Files

| File | Change |
|---|---|
| `database/prisma/schema.prisma` | +5 models, +3 enums, back-relations on `User` and `Department` (no SQL for those) |
| `database/prisma/migrations/20261209000000_cases/migration.sql` | New: Part 1 generated (one documented edit: identity id) + hand-written Part 2 |
| `database/prisma/migrations/20261209000100_cases_reference_prefix_index/migration.sql` | New: the partial prefix index |
| `database/test/00b-phase7-migration-atomicity.test.ts` | New: gate M-3 |
| `database/test/07-phase7-cases.test.ts` | New: T-DB-31…45 |
| `database/test/06-phase6-schema.test.ts` | T-DB-18: the constraint-trigger query is limited to the Phase 6 tables (Phase 7 adds G-7) |
| `docs/versions/V1/design/PHASE_7_M1_SCHEMA_DESIGN.md` | Approval, U-1, SQLSTATE note, prefix-index note |
| `docs/PROJECT_STATUS.md` | Phase 7 status |

Generated code (`database/src/generated`, `database/dist`) was regenerated and rebuilt; neither is tracked by git.

## 3. Verification (isolated test server 127.0.0.1:5433 only)

| Gate / suite | Command (`node tools/test-stack/test-stack.mjs run …`) | Result |
|---|---|---|
| M-3 atomicity | `database` (first run, before the migration was applied) | **PASSED**: a broken copy left no table, type, function or seed row; recorded failed, then marked rolled back |
| M-1 deploy + status | `database` (T-DB-01), `database-migrate-status`, `sa-isolation-migrate-deploy`, `sa-isolation-migrate-status` | **PASSED**, exit 0; both test databases: 6 migrations, up to date |
| M-2 drift | `database-drift` | **PASSED**, exit 0: "No difference detected" |
| M-4 Phase 4–6 unchanged | `pg_dump --schema-only` before/after on `abhilekh_phase6_migration_test` | **PASSED**: no line removed (only pg_dump's random `\restrict` tokens differ); all additions are Phase 7 |
| M-5 data | Row counts before/after; then a migration-only rehearsal (§7.3) | **PASSED.** The first comparison was weaker: counts only grew, because of test fixtures. The closure review replaced it with an exact migration-only comparison (§7.3) |
| Database tests | `database` (final run) | **PASSED**, exit 0: 49 tests, 47 passed, 0 failed, 2 skipped (GATE-3 and M-3: only runnable before their migration is applied) |
| Database typecheck | `database-typecheck` | **PASSED**, exit 0 |
| Backend typecheck | `backend-typecheck` | **PASSED**, exit 0 |
| Backend unit | `backend-unit` | **PASSED**, exit 0: 50/50 |
| Phase 6 e2e | `backend-e2e-phase6` | **PASSED**, exit 0: 57/57 |
| Full e2e (real test Keycloak) | `backend-e2e` | **PASSED**, exit 0: 112/112 |
| SA-isolation e2e | `backend-e2e-sa-isolation` | **PASSED**, exit 0: 9/9 |
| `git diff --check` | — | **PASSED** |
| `tools/infra-check` T-INT-11 | — | **PENDING (development-database migration).** Not run, deliberately: it checks the **development** database against the repository's migrations and will fail until the dev database gets the two Phase 7 migrations. Run it right after that migration is approved and applied |

**First run:** 4 drift tests failed (deviation 1); fixed as described. No intermittent failures were seen.

**Resources:**
- The test containers were already running; nothing was started or stopped.
- `check full` reported host memory at 1.59 GiB, below the 2.25 GiB threshold for **starting** the full stack. Nothing was started, so that threshold didn't apply.

## 4. Security notes

- The runtime role can't read or write the counter, change history, delete anything, disable triggers, replace functions or set `session_replication_role` (T-DB-38, T-DB-45).
- Even raw SQL can't make a Super Admin, Auditor, DA-only user or ineligible cross-department user a case member, skip the state machine, archive an open case, remove the only lead or choose a reference (T-DB-45).
- The only `SECURITY DEFINER` function is the reference trigger: owned by `abhilekh_owner`, fixed `search_path`, no PUBLIC or app EXECUTE (T-DB-38).

## 5. Not done in M1 (by plan)

- **Development database:** **not touched**, and needs your separate approval of the exact SQL (the two migration files), a backup and a recovery plan.
- **Backend:** services, endpoints, `category:manage`, audit allow-lists and `DENIED_ONLY_ACTIONS` for `case.read` come in M2–M5.
- **API_DESIGN:** the 409 `DEPARTMENT_INACTIVE` correction for `POST /cases` is made in M2.

## 6. Git

Nothing is staged, committed or pushed.

## 7. Closure review (2026-12-08)

This was a review only. Nothing was migrated on the development database, no database was reset, no volume was deleted, no applied migration was edited, and nothing was staged or committed.

### 7.1 The two migrations against the Phase 4–6 objects

- **Statement inventory:** every `CREATE`, `ALTER TABLE`, `GRANT` and `REVOKE` in `20261209000000_cases` targets a new Phase 7 object.
  - The only statement that touches an existing object is `CREATE EXTENSION IF NOT EXISTS pg_trgm`, which does nothing because the baseline migration already installs it.
  - The only data statement is the `OTHER` category seed.
  - `20261209000100` only drops and recreates its own index.
- **Expected side effect on existing tables:** the 10 new foreign keys that point at `users` (7) or `departments` (3) add **20 internal RI triggers** on those two tables (`ON DELETE` / `ON UPDATE RESTRICT`). They don't appear in `pg_dump`.
  - They only block deleting a user or department, or changing its id, while case rows reference it. The app can't do either anyway: it has no DELETE grant and no UPDATE on `id`.
  - **For the dev migration plan:** adding these foreign keys takes a brief `SHARE ROW EXCLUSIVE` lock on `users` and `departments`, which blocks writes to them for the few milliseconds of the migration.
- **Phase 4–6 user triggers:** the same 17 as before, all enabled.

### 7.2 Review of the schema objects

The tables, enums, CHECKs, indexes, triggers, grants and append-only protections match design rev. 2, as listed in T-DB-31 and T-DB-38. Findings:

| # | Finding | Severity | Action |
|---|---|---|---|
| F-1 | **Possible deadlock in later code (not a schema defect):** G-6 takes `FOR SHARE` on the case row. Suppose two transactions both add a member and then update the same case. Each holds a share lock and waits for the other to upgrade it, so PostgreSQL detects a deadlock and cancels one | Medium (M2–M5 code) | **Required rule for M2–M5:** every case-mutating transaction starts with `SELECT … FROM cases WHERE id = $1 FOR UPDATE` (already design §7.3, step 1). M2–M5 add a concurrency e2e test per mutation route |
| F-2 | `case_events` rows are not cross-checked by the database against an actual change. The app could write a history row for a case it didn't change, or for a closed or frozen case | Low (by design) | History is written by the services in the same transaction as the change and the audit row (design §7.3). Services own its accuracy; the audit trail stays authoritative. Recorded as a known limitation |
| F-3 | The rehearsal and the tests apply the migrations as the test superuser (rehearsal) or `abhilekh_owner` (Prisma). In production the owner applies them, so the `SECURITY DEFINER` function is owned by `abhilekh_owner` (checked by T-DB-38 on both test databases through Prisma) | Info | None |

No defect was found in the migrations.

### 7.3 Item 6: a migration-only before/after comparison without a reset

**Why the first M-5 was weak:** the migration was applied inside a test run, so the before and after counts include synthetic fixture rows.

**A reliable comparison, done without resetting anything:** a rehearsal on the test server's **scratch shadow database** (`abhilekh_phase6_migration_shadow`, which Prisma rebuilds on every drift check). Everything ran in **one transaction that ends in `ROLLBACK`**:
1. A temporary schema `p7_rehearsal`.
2. The four Phase 4–6 migrations.
3. A copy of **all** Phase 4–6 rows of `abhilekh_phase6_migration_test`: **63,250 rows** in 7 tables, plus the 8 seeded roles, copied read-only with `pg_dump --data-only`.
4. A snapshot.
5. The two Phase 7 migrations (unchanged, except that the schema name `public` was pointed at the temporary schema in the rehearsal copy).
6. A second snapshot.
7. `ROLLBACK`.

**Snapshot contents:**
- for each of the 8 Phase 4–6 tables, the row count and an MD5 checksum of all its rows;
- every column (type, nullability, default), constraint, index, trigger (with its enabled state), table grant and column grant of those tables.

**Result:**
- **321 entries before, 321 after, 0 differences.**
- Only `case_categories` gained a row (`OTHER`).
- The prefix index ended up partial, as intended.
- **Atomicity of `20261209000100`:** the migration plus a deliberate `1/0` inside a subtransaction left the original index untouched. This proves the second migration's SQL is all-or-nothing; M-3 had proved it only for the first.
- After `ROLLBACK`, the temporary schema doesn't exist, so the shadow database is unchanged.

**Repeatable:** yes. **Recommended:** run the same counts-and-checksums snapshot on the **development** database immediately before and after its Phase 7 `migrate deploy` (read-only queries, nothing else running in between). That gives a true migration-only comparison on the real data.

### 7.4 Case numbers and the single lead (items 3 and 4)

- **Concurrency:** T-DB-39 ran eight creations at once and got numbers 1…8. Both a rollback and a failed commit leave no gap; departments are independent; the year boundary is in IST; numbers grow past 999,999.
- **Why it is safe:** the counter row is locked until commit, the app has no privilege on it, and the trigger and the case row share one statement.
- **Single lead:** T-DB-37 refuses a case without a lead, `SET CONSTRAINTS ALL IMMEDIATE`, removing the lead, and role-changing the lead away. It accepts an atomic swap, and with two concurrent swaps exactly one wins. T-DB-33 refuses a second active lead. T-DB-43 shows that deactivating a user who is a lead is never blocked; the row stays and grants nothing.

### 7.5 Coverage of the 15 database tests (item 5)

| Test | Covers | Known gaps (accepted for M1) |
|---|---|---|
| T-DB-31 | Enums, tables, CHECK names, partial/functional/trigram indexes, triggers, deferred triggers, seed, prefix-index use (`EXPLAIN`) | — |
| T-DB-32 | Title, 10,000-code-point description (4-byte), NUL, category CHECKs, closing CHECKs, history type/shape/size (worst case fits, oversize refused) | — |
| T-DB-33 | All unique rules | — |
| T-DB-34 | G-4: creator roles (PO, other-department IO, revoked, ended, SA, AUDITOR, DA), inactive category, INACTIVE department, supplied reference/status | DEACTIVATED creator not tried separately (G-2 already leaves such a user no membership or role) |
| T-DB-35 | G-5: full 20-pair status grid, timestamps, `row_version`, CLOSED/archived read-only, archive/reopen, immutables (app 42501, owner P0001), category, C-9 | — |
| T-DB-36 | G-6: 8 × 5 × 2 eligibility grid, user/role/membership/via states, identity immutability, C-9 add and remove, Q-32 | — |
| T-DB-37 | G-7, including concurrent swaps | — |
| T-DB-38 | Exact grants, 21 refusals, definer hygiene | — |
| T-DB-39 | Reference concurrency, gaps, year, >999,999 | The IST boundary is tested on `case_reference_year`, not on a case created at midnight (the database clock can't be faked) |
| T-DB-40 | History append-only (app and owner), database time | — |
| T-DB-41 | Category edits and immutables | — |
| T-DB-42 | Prisma 7 round trip (no reference sent, trigger values returned, counter unreadable) | — |
| T-DB-43 | Department deactivation vs. creation in both orders; user deactivation of a lead | A concurrent *user* deactivation during a member insert (lock order argued in design §7.3, not raced) |
| T-DB-44 | SQL eligibility table equals the TS table (all 80 combinations) | — |
| T-DB-45 | 10 raw-SQL bypass attempts | — |

### 7.6 Test databases (item 8)

| Check | `abhilekh_phase6_migration_test` | `abhilekh_phase6_sa_isolation_test` |
|---|---|---|
| `migrate status` | Up to date (6 migrations) | Up to date (6 migrations) |
| Drift (migrations ↔ schema; database ↔ migrations) | None (`database-drift`, T-DB-03) | Schema identical to the other database (`pg_dump --schema-only`, only the random `\restrict` tokens differ) |
| Applied checksums = SHA-256 of the files on disk | Yes, all 6 | Yes, all 6 |
| Other history rows | 3 rolled-back Phase 6 rows and 1 rolled-back Phase 7 row: the deliberate failures of GATE-3 and M-3 (the Phase 7 one has the broken copy's checksum) | None |

### 7.7 Regression (item 9; non-destructive, test server only, one suite at a time)

| Suite | Result |
|---|---|
| `database-typecheck`, `backend-typecheck` | PASSED, exit 0 |
| `database` | PASSED, exit 0: 49 tests, 47 passed, 2 skipped (GATE-3, M-3: only runnable before their migration) |
| `database-drift`, `database-migrate-status`, `sa-isolation-migrate-status` | PASSED, exit 0 |
| `backend-unit` | PASSED, 50/50 |
| `backend-e2e-phase6` | PASSED, 57/57 |
| `backend-e2e` (real test Keycloak) | PASSED, 112/112 |
| `backend-e2e-sa-isolation` | PASSED, 9/9 |
| `tools/infra-check` T-INT-11 | PENDING (development-database migration); not run |

The database suites add synthetic rows to the test databases (they can't delete; I-12), as in every earlier run.

### 7.8 Git (item 10)

- **Branch:** `main`, level with `origin/main` at `96933d1`.
- **Staged:** none. **Committed:** none. **Pushed:** none.
- **Modified:**
  - `database/prisma/schema.prisma`;
  - `database/test/06-phase6-schema.test.ts`;
  - `docs/PROJECT_STATUS.md`;
  - `docs/versions/V1/CLAUDE.md` (your earlier change, preserved).
- **New:**
  - the two migration folders;
  - `00b-phase7-migration-atomicity.test.ts`, `07-phase7-cases.test.ts`;
  - `PHASE_7_M1_REPORT.md`, `design/PHASE_7_M1_SCHEMA_DESIGN.md`, `PHASE_7_M0_READINESS.md`;
  - `DEV_DATABASE_PHASE6_MIGRATION.md` (earlier, preserved).
- `git diff --check` is clean. No scratch folders are left in the repository.

### 7.9 Remaining limitations

1. **Update 2026-12-09: resolved.** The development database was migrated to Phase 7 with approval, after a verified backup and test restore and with the before/after snapshot; T-INT-11 (updated to the 14 tables) passes. See [`DEV_DATABASE_PHASE7_MIGRATION.md`](DEV_DATABASE_PHASE7_MIGRATION.md). *Original text:* The development database is still on Phase 6. T-INT-11 is pending, and migrating needs your approval of the exact SQL, a backup and a recovery plan. It also needs the before/after snapshot of §7.3, and the brief locks of §7.1.
2. F-1: M2–M5 must lock the case row `FOR UPDATE` first in every mutation.
3. F-2: the accuracy of history rows is the services' responsibility.
4. The test gaps in §7.5.
5. There are two Phase 7 migrations instead of one (deviation 1), because applied migrations are never edited.

### 7.10 Acceptance checklist

| # | Item | Status |
|---|---|---|
| 1 | Both migrations change no Phase 4–6 object except the expected internal FK triggers | ✅ |
| 2 | Tables, enums, constraints, indexes, triggers, grants, append-only protections reviewed | ✅ |
| 3 | Reference concurrency and rollback verified | ✅ |
| 4 | Exactly-one-lead invariant verified | ✅ |
| 5 | 15 database tests reviewed; gaps recorded | ✅ |
| 6 | Reliable migration-only comparison produced without a reset (rehearsal, 0 differences) | ✅ |
| 7 | T-INT-11 recorded as pending; not run against the dev database | ✅ |
| 8 | No drift; migration histories consistent on both test databases | ✅ |
| 9 | Non-destructive regression green | ✅ |
| 10 | Git reviewed; existing uncommitted work preserved; nothing staged | ✅ |
| — | Development database migrated to Phase 7 | ⏸ Not done (needs separate approval) |
