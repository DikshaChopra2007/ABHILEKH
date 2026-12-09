# Development database: migration to the Phase 7 schema

**Date:** 2026-12-09 · **Approved by:** product owner (readiness review, then the T-INT-11 update, the backup and the migration, each approved separately) · **Performed by:** Claude

## 1. Target

- **Container:** `abhilekh-postgres-1` (Compose project `abhilekh`, service `postgres`), image `postgres:17.12-alpine`, 127.0.0.1:5432, volume `abhilekh_pg_data`.
- **Database:** `abhilekh`, schema `public`. The `keycloak`, `abhilekh_test` and `abhilekh_shadow` databases on the same server were not touched. Neither isolated test database (test server, 127.0.0.1:5433) was a target.
- **Migrations applied:** `20261209000000_cases` and `20261209000100_cases_reference_prefix_index` (M1, approved 2026-12-08; committed in `7fab687`). Design: [`PHASE_7_M1_SCHEMA_DESIGN.md`](design/PHASE_7_M1_SCHEMA_DESIGN.md); verification on the isolated test databases: [`PHASE_7_M1_REPORT.md`](PHASE_7_M1_REPORT.md).

## 2. State before

Inspected with read-only queries (`default_transaction_read_only=on`).

- **Migrations applied:** 4 of 6, all finished and none rolled back. Their checksums in `_prisma_migrations` equal the SHA-256 of the repository files. `prisma migrate status` listed only the two Phase 7 migrations as pending and no modified migration.
- **Tables:** the 9 Phase 4–6 tables. No `case*` table, type or function existed, so nothing could conflict.
- **Data:** synthetic only. Exact counts: 64 users (all `t-*`), 51 sessions, 194 audit events, 8 roles; no departments, memberships, history or role assignments.
- **Prerequisites:** `pg_trgm` 1.6 installed; time zone `Asia/Kolkata` available; `abhilekh_owner` owns all tables and the `public` schema and may create in it; `abhilekh_app` may not; neither role is a superuser.
- **Connections:** only one long-idle `psql` session (the same one noted in the Phase 6 record) and no ABHILEKH backend.

## 3. Backup and restore test (before any change)

**Folder** (outside the repository): `C:\Users\Diksha\ABHILEKH-backups\2026-12-09-pre-phase7\`

| File | SHA-256 |
|---|---|
| `abhilekh-dev-pre-phase7.dump` (`pg_dump -Fc`, 102,392 bytes) | `cad13a5c19134c954f0a6ce50dd9010e1e06236468bf490646be38cf8a510313` |
| `globals-roles-no-passwords.sql` (`pg_dumpall --globals-only --no-role-passwords`, 920 bytes) | `7bef31fde8842ef9699d45288e69bdf318748b8bffd239c0f7106a0f71187c1c` |

The folder also holds `SHA256SUMS`, the snapshot script `verify-snapshot.sql`, and its output before and after the migration (`snapshot-dev-before-phase7.txt`, `snapshot-dev-after-phase7.txt`).

- **Archive check:** `sha256sum -c` OK; `pg_restore --list` exit 0, 196 entries, data of all 9 tables. The roles file contains no password.
- **Test restore:** in a temporary container with the same image, no network, no published port, no Docker volume (data in tmpfs), a 512 MB memory limit and a random one-time password; the backup folder was mounted read-only.
  - Roles restored, then the database (`pg_restore --exit-on-error --single-transaction`): exit 0.
  - A 399-entry snapshot (migration history with checksums; row count and content MD5 of every table; columns, enums, constraints, indexes, triggers, functions with owner and SECURITY DEFINER flag, table and column grants, sequences, default privileges, database and schema owner, extensions) was compared between dev and the copy. Everything was **identical** except two representation-only differences:
    - 4 CHECK constraints with `IN (…)` on `varchar` columns are printed in a different but equivalent form after a dump round trip. Both forms were evaluated and accept and reject the same values.
    - 2 sequences show an explicit owner-only ACL on dev and the default (also owner-only) ACL on the copy. `has_sequence_privilege` gives the same result on both: `abhilekh_app` none, `abhilekh_owner` all.
  - In the copy only, each in a rolled-back transaction: the append-only trigger rejected DELETE, UPDATE and TRUNCATE on `audit_events`; a CHECK rejected an invalid session end reason; the `roles` primary key rejected a duplicate.
  - The container was removed afterwards; no container or dangling volume remained. A fresh snapshot of dev after the backup was identical to the one before.
- **Note for a real restore:** a `pg_dump` archive does not carry database-level privileges such as `CONNECT`. The database owner is `abhilekh_owner`; check database-level grants after any restore.

## 4. Migration

**Checks just before:** Prisma's datasource was `abhilekh` at 127.0.0.1:5432; the owner URL resolves to `abhilekh_owner` (`database/src/urls.ts`); `ABHILEKH_TEST_STACK`, `MIGRATE_DATABASE_URL` and `SHADOW_DATABASE_URL` were unset; the snapshot was unchanged since the backup.

**Command** (the guarded workflow, as `abhilekh_owner` via `prisma.config.ts`; the runtime role was not used; the confirmation variable was set for this one command only):

```powershell
cd database; $env:ABHILEKH_CONFIRM_DEV_MIGRATION='abhilekh'; npm run migrate:deploy; Remove-Item Env:ABHILEKH_CONFIRM_DEV_MIGRATION
```

**Result:** exit 0. Applied, in order:
- `20261209000000_cases`;
- `20261209000100_cases_reference_prefix_index`.

No failure, so no recovery step and no change to the migration history by hand.

## 5. Verification after the migration

| Check | Result |
|---|---|
| `prisma migrate status` | 6 migrations; "Database schema is up to date!" |
| T-INT-11 (`tools/infra-check`, updated 2026-12-09 to the 14 Phase 4–7 tables) | **PASSED** 1/1: all 6 migrations applied once, finished, not rolled back; exactly the 14 expected tables |
| Phase 4–6 data and objects vs the pre-migration snapshot | Of 399 entries, 398 identical. The only change: the row count and checksum of `_prisma_migrations` (4 → 6 rows; the first 4 rows identical). Row counts and content checksums of the 8 other tables unchanged (64 / 51 / 194 / 8 / 0 / 0 / 0 / 0); every existing column, constraint, index, trigger, function, grant and default privilege unchanged. All 203 new entries belong to the two Phase 7 migrations and their objects (2 history rows, 5 tables, 51 columns, 3 enums, 41 constraints (23 CHECK, 13 foreign key, 5 primary key) plus the 2 constraint-trigger entries, 21 indexes, 10 functions, 10 triggers, 1 sequence, 57 table and column grant entries). |
| Full schema (`pg_dump --schema-only`, 2,850 lines) vs `abhilekh_phase6_sa_isolation_test` | **Identical** (same SHA-256): tables, types, functions, triggers, constraints, indexes, grants and owners |
| Tables and enums | `case_categories`, `cases`, `case_reference_sequences`, `case_members`, `case_events`, owned by `abhilekh_owner`; enums `case_status`, `case_priority`, `case_role` with the approved labels |
| Constraints and indexes | 23 hand-written CHECKs (5 / 8 / 2 / 4 / 4), 13 foreign keys, 5 primary keys; 21 indexes, of which 4 partial (`cases_reference_number_prefix_idx`, `case_members_active_uq`, `case_members_one_lead_uq`, `case_members_user_active_idx`) |
| Functions and triggers | 10 functions owned by `abhilekh_owner`, none executable by PUBLIC; only `cases_set_reference` is SECURITY DEFINER (fixed search path); `abhilekh_app` may execute only `case_role_eligible`. 10 triggers, all enabled; the two exactly-one-lead constraint triggers are deferred to commit |
| Runtime role `abhilekh_app` | Table rights: SELECT and INSERT on `case_categories`, `cases`, `case_members`; SELECT on `case_events` with INSERT on its listed columns only; UPDATE on the approved columns only; no DELETE or TRUNCATE on any case table; no right at all on `case_reference_sequences` or `case_events_id_seq` |
| Data added by the migration | The `OTHER` system category only (active, sort order 1000). `cases`, `case_members`, `case_events` and `case_reference_sequences` are empty |

All checks used read-only queries; no test row was written to the development database.

## 6. Not verified here

- **Isolated-stack regression suites** (`database`, `database-migrate-status`, `database-drift`, `sa-isolation-migrate-status`): NOT RUN. Only about 0.5 GB of host memory was free, below the launcher's 1.5 GB threshold. They run on the isolated test databases, not on dev; their last complete run (after F-5) was clean, and the migration changed no repository file.
- **Logged-in Phase 7 operations on dev** (creating cases, members, history). They need a dev Super Admin, and dev has none yet; creating one changes dev data and the development Keycloak realm, so it needs separate approval. The same operations passed on the isolated test stack (PHASE_7_M3_FINAL_ACCEPTANCE_REPORT).
- **The development backend** was not started against the migrated database.

## 7. Findings

- No new finding. BL-P6-02 (`abhilekh_app` can write `_prisma_migrations`) is unchanged by this migration.
- **Line endings:** the migration files have CRLF line endings in the working copy (the repository stores LF). Prisma's checksums on dev were computed from these files and match. Don't re-check-out or reformat applied migration files.

## 8. Recovery

- **No down migrations exist.** Both migrations only add objects.
- **While no case data exists**, a hand-written reverse script (drop the 5 tables, 3 types and 10 functions, then remove the two `_prisma_migrations` rows) is possible. It needs separate approval.
- **Full restore:** the backup in §3 can be restored. Replacing the development database needs separate approval.
- **Preferred:** fix forward with a new migration, verified on the isolated test databases first.
