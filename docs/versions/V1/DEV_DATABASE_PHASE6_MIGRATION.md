# Development database: migration to the Phase 6 schema

**Date:** 2026-12-08 · **Approved by:** product owner (plan approved; backup and test-restore step added first) · **Performed by:** Claude

## 1. Target

- **Container:** `abhilekh-postgres-1` (Compose project `abhilekh`, service `postgres`), PostgreSQL 17.12, 127.0.0.1:5432, volume `abhilekh_pg_data`.
- **Database:** `abhilekh`, schema `public`. The `keycloak` database on the same server was not touched.

## 2. State before

- **Migrations applied:** 2 of 4: `20261204000000_audit_events_baseline` and `20261205000000_users_and_sessions`. Both were finished, and their checksums matched the repository.
- **Drift:** none. The schema of the shared tables matched the migrated test database except for the two pending migrations' effects.
- **Data:** synthetic only (Phase 5 test runs, 2026-12-05): 64 users (all `t-*`), 51 sessions and 192 audit events. No departments, roles or Super Admin existed.

## 3. Backup and restore test (before any change)

**Folder** (outside the repository): `C:\Users\Diksha\ABHILEKH-backups\2026-12-08-pre-phase6\`

| File | SHA-256 |
|---|---|
| `abhilekh-dev-pre-phase6.dump` (`pg_dump -Fc`, 50,731 bytes) | `f9990967187fea09556351a32a0a66a323ca17cff9c7834e15bbb2cf55d3082c` |
| `globals-roles-no-passwords.sql` (`pg_dumpall --globals-only --no-role-passwords`) | `75c330a971de3b5adf41ccc8cc07f95932fa016fc17297b3cfe7658098e515c2` |

- **Archive check:** `pg_restore --list` exit 0, and `sha256sum -c` OK.
- **Test restore:** done in a temporary container. It had no network, no published port and no Docker volume (data in tmpfs), and used the same image.
  - The restore ran with `--exit-on-error --single-transaction`: exit 0.
  - A 64-line verification script gave **identical** output on dev and on the restored copy. It covers tables, migration history, row counts, row-content digests, CHECK constraints, triggers, grants and owners.
  - The append-only trigger rejected a DELETE in the copy.
  - The container was removed afterwards.

## 4. Migration

**Command** (the guarded workflow, as `abhilekh_owner` via `prisma.config.ts`; the runtime role was not used):

```powershell
cd database; $env:ABHILEKH_CONFIRM_DEV_MIGRATION='abhilekh'; npm run migrate:deploy
```

**Result:** both migrations applied, exit 0:
- `20261207000000_departments_and_roles`;
- `20261208000000_audit_metadata_size_limit`.

The only other connection was an idle `psql` session, which was left untouched.

## 5. Verification after the migration

| Check | Result |
|---|---|
| `prisma migrate status` | 4 migrations; "Database schema is up to date!" |
| Full schema (`pg_dump --schema-only`, 566 lines) vs `abhilekh_phase6_migration_test` | **Identical**: tables, types, functions, triggers, constraints, indexes, grants and owners. The test database has no drift (T-DB-03), so dev has none either. |
| `audit_events_metadata_size_ck` | `CHECK ((pg_column_size(metadata) <= 32768))`; same name |
| Existing data | Row counts and content digests of `users`, `auth_sessions` and `audit_events` unchanged (64 / 51 / 192) |
| Data added by the migration | 8 `roles` seed rows only. The new tables are empty, and no user has `primary_department_id` set. |
| Runtime role `abhilekh_app` | Every one of these was refused with "permission denied", in a transaction that was rolled back: DELETE, UPDATE and TRUNCATE on `audit_events`; DELETE on `department_membership_history`; CREATE TABLE |
| Development backend (built and started on 127.0.0.1:3100 for the check, then stopped) | `/health/live` 200, `/health/ready` 200 (database, Keycloak JWKS, storage and scanner dependencies); `/me` and `/departments` without a token give 401 `AUTH_TOKEN_MISSING`; an invalid token gives 401 `AUTH_TOKEN_INVALID`; no error in the log |

**Audit rows written by the check:** the backend check wrote 2 normal `auth.token_rejected` DENIED audit rows (ids 193–194). This is expected; these rejections are throttled to one per source IP and reason per minute.

## 6. Not verified here

- **Logged-in Phase 6 operations on dev** (`/me`, departments, memberships, roles). They need a dev user to sign in through the development Keycloak, and dev has no Super Admin yet.
  - Creating one with the bootstrap CLI changes dev data and the development Keycloak realm, so it needs separate approval.
  - The same operations passed on the test stack with the real test Keycloak (112/112; PHASE_6_FINAL_VERIFICATION_REPORT §22–§23).

## 7. Finding

- **BL-P6-02 (Medium, Phase 10):** `abhilekh_app` has INSERT and UPDATE on `_prisma_migrations`, the migration history table.
  - The rights come from the default privileges in `infra/postgres/init`, and the test databases have them too.
  - This was confirmed by a rolled-back `UPDATE … WHERE false`.
  - The migration did not change it. See PROJECT_STATUS.

## 8. Recovery

- **No down migrations exist.** Both migrations only add objects, so a hand-written reverse script is possible.
- **Full restore:** the backup in §3 can be restored. Replacing the development database requires separate approval.
