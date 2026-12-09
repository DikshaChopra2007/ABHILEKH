# ABHILEKH V1 — Infrastructure Verification Report

**Date:** 2026-12-04
**Scope:** Phase 3 infrastructure:
- PostgreSQL + Prisma 7 (Q-28)
- Keycloak
- object store (Q-06, provisional)
- ClamAV (Q-08, Q-34)
- integration of all of them.

**Rule applied:** a check counts as passed only if an automated test ran and passed on 2026-12-04. Everything else is listed as not verified or pending.

---

## 1. Summary

| Area | Tests | Result |
|---|---|---|
| Object store evaluation (T-STORE-01…16) | SeaweedFS 4 × 53, RustFS 3 × 53 | **All passed**. See OBJECT_STORE_EVALUATION.md |
| ClamAV scanning (T-SCAN) | 6 unit + 17 live + 3 outage | **All passed** (after the archive-limit fix, §3.3) |
| Database and Prisma (T-DB-01…12) | 14 | **All passed** |
| Integration (T-INT-01…12) | 12 | **All passed** |
| V1 storage implementation (`storage/`: U-01…05, T-OBJ-01…16) | 22 | **All passed** (§4A) |

## 2. Exact versions in use

| Component | Version |
|---|---|
| PostgreSQL | `postgres:17.12-alpine@sha256:f9cf3e1f…7d73` |
| Keycloak | `quay.io/keycloak/keycloak:26.8.2@sha256:7e66a96e…38b3` |
| Object store (provisional) | `chrislusf/seaweedfs:4.56@sha256:01e431db…466d` |
| ClamAV | `clamav/clamav:1.4.7@sha256:55e069d5…e9a8` (LTS line). Signatures: daily 28201 (2026-12-04) |
| Prisma | `prisma`, `@prisma/client`, `@prisma/adapter-pg` **7.10.1** (pinned exactly; npm's `latest` tag points to an 8.0 RC) |
| pg driver | 8.23.1 |
| Node.js | 24.15.0 |

Full licence data: `THIRD_PARTY_LICENSES.md`.

## 3. ClamAV (Q-08, Q-34)

### 3.1 Configuration

- **Service:** `clamav` in the `scan` Compose profile. Optional for everyday local work; required in CI, staging and production.
- **Image:** pinned by tag and digest. Signatures are stored in the `clamav_db` volume; freshclam checks 12 times a day.
- **Limits:**
  - `StreamMaxLength 101M`, `MaxFileSize 101M`, `MaxScanSize 400M`, `MaxScanTime 120000`, so 100 MiB uploads are scanned in full;
  - `AlertExceedsMax yes`, `AlertEncrypted yes`: scans that hit a limit, or meet encrypted content, are reported instead of looking clean;
  - `AlertOLE2Macros yes`, `HeuristicScanPrecedence no`: a real malware signature wins over the macro heuristic.
- **Measured memory:** about 950 MiB after signatures load (limit 3 GiB, which leaves room for the two copies held during a reload).
- **Scan time:** about 16–19 s for a clean 100 MiB file on the dev laptop.

### 3.2 Policy (reference implementation: `tools/scan-conformance/src/`)

| Outcome | When | Handling |
|---|---|---|
| `ACCEPT` | Clean, no macros | Normal |
| `ACCEPT_NO_PREVIEW` | Clean, but macros present (structural detection of `vbaProject.bin`, OLE2 `VBA`/`Macros`/`_VBA_PROJECT`, ODF `Basic/`/`Scripts/`, macro-enabled extension; or the ClamAV macro heuristic) | Kept, flagged, **never previewed**; not treated as malware |
| `REJECT_MALWARE` | Any malware signature (it wins over macro and incomplete) | Rejected; staging object deleted; audited `DENIED` |
| `REJECT_INCOMPLETE` | Over 100 MiB; clamd size limit; `Heuristics.Limits.Exceeded.*`; `Heuristics.Encrypted.*`; scan timeout; archive limits (§3.3) | Rejected: **never treated as clean** |
| `REJECT_UNAVAILABLE` | clamd unreachable or erroring, **or definitions older than `SCAN_DEFS_REJECT_HOURS`** | Fail closed |
| *(warning)* | Definitions older than `SCAN_DEFS_WARN_HOURS` | Accepted, with a warning logged |

- Thresholds are configurable: `SCAN_DEFS_WARN_HOURS` (default 24) and `SCAN_DEFS_REJECT_HOURS` (default 72).
- `SCAN_MODE=disabled` exists only for local development. It never reports a file as clean: the reason is always `NOT_SCANNED`.

### 3.3 Finding: ClamAV skips oversized archive members silently

- **What happened.** T-SCAN-07 first **failed**. A ZIP member that inflates to 110 MiB (or 450 MiB), larger than `MaxFileSize`/`MaxScanSize`, came back as `stream: OK` in under a second, with **no** `Heuristics.Limits.Exceeded` alert, despite `AlertExceedsMax yes`. The MaxFiles and MaxRecursion limits *do* raise alerts.
- **Why it matters.** DOCX, XLSX and PPTX are ZIP containers, so an oversized member inside a DOCX could pass as "clean".
- **Fix (fail closed).** `archive-limits.js` inspects ZIP containers before the scan:
  - it **measures** the real inflated size of each member under a hard output cap, and never trusts header sizes (forged headers are tested);
  - it enforces per-member ≤ 101 MiB, total ≤ 400 MiB, ≤ 10,000 entries and nesting depth ≤ 4;
  - it rejects encrypted members and unreadable or ZIP64 containers as `REJECT_INCOMPLETE`.
- **Regression marker.** T-SCAN-07c records that clamd alone still answers OK. If a later ClamAV version changes this, the marker fails, prompting a review.
- **Residual risk.** The same silent skip may apply to other embedded containers (for example, compressed PDF streams). EICAR cannot detect this, because it matches only at the start of a file. ClamAV is a mitigation, not a guarantee (AUDIT_AND_SECURITY_DESIGN §6).

### 3.4 Results

| Test | Result |
|---|---|
| T-SCAN-00 PING / VERSION | PASS |
| T-SCAN-01 clean file → ACCEPT | PASS |
| T-SCAN-02 EICAR → REJECT_MALWARE (`Eicar-Test-Signature`) | PASS |
| T-SCAN-03 EICAR inside ZIP → REJECT_MALWARE | PASS |
| T-SCAN-04 clean DOCX → ACCEPT; DOCX with `vbaProject.bin` → ACCEPT_NO_PREVIEW | PASS |
| T-SCAN-05 OLE2 with VBA storages → ACCEPT_NO_PREVIEW | PASS |
| T-SCAN-06 macro document carrying EICAR → REJECT_MALWARE (malware wins) | PASS |
| T-SCAN-07 / 07b oversized ZIP member (honest and forged headers) → REJECT_INCOMPLETE | PASS (after fix) |
| T-SCAN-07c clamd alone answers OK for an oversized member (known-gap marker) | PASS (gap confirmed) |
| T-SCAN-07d 10,050 entries / 20-deep nesting → REJECT_INCOMPLETE; clamd also alerts | PASS |
| T-SCAN-08 encrypted ZIP → REJECT_INCOMPLETE; clamd reports `Heuristics.Encrypted.Zip` | PASS |
| T-SCAN-09 100 MiB clean file scanned in full → ACCEPT | PASS |
| T-SCAN-10 100 MiB + 1 byte → policy rejection; 102 MiB → clamd `size limit exceeded` → REJECT_INCOMPLETE | PASS |
| T-SCAN-11 scan timeout → rejected | PASS |
| T-SCAN-12 scanner unreachable → REJECT_UNAVAILABLE | PASS |
| T-SCAN-13 definitions past the reject threshold → REJECT_UNAVAILABLE; past the warn threshold → warning | PASS |
| T-SCAN-14 `SCAN_MODE=disabled` → `NOT_SCANNED`, never "clean" | PASS |
| T-SCAN-15 container stopped → every upload REJECT_UNAVAILABLE | PASS |
| T-SCAN-16 restart → recovers (about 19 s), verdicts correct | PASS |
| T-SCAN-17 clamd killed during a 100 MiB scan → that upload rejected | PASS |

**Not verified:**
- **ClamAV's own macro heuristic** (`Heuristics.OLE2.ContainsMacros`) did not fire on the synthetic structures, which contain no real VBA project. Macro flagging is therefore proven for the structural detector only. A real macro sample, without malware, is needed to verify the ClamAV path.
- **A definitions reload under memory pressure** was not observed.

## 4. PostgreSQL and Prisma 7 (Q-28)

### 4.1 What was implemented

**Database package and configuration**
- `database/` is a separate package with exact pins. `prisma.config.ts` holds the Prisma 7 configuration (URLs in config, not in the schema; `.env` loaded explicitly). The CLI connects as **`abhilekh_owner`**, with **`abhilekh_shadow`** as the shadow database.
- `src/db.ts` is the runtime client: `PrismaClient` with `@prisma/adapter-pg`, connected as **`abhilekh_app`**.

**Setup script.** `infra/postgres/init/02-databases.sh` is idempotent and non-destructive:
- creates `abhilekh_shadow` (owner only) and `abhilekh_test` (same grants as `abhilekh`);
- re-asserts schema ownership and default privileges;
- **revokes PUBLIC's default CONNECT on `postgres` and `template1`**. This was a gap found by T-DB-10: `abhilekh_app` could connect to the `postgres` maintenance database.

**Baseline migration `20261204000000_audit_events_baseline`**
- **Generated part:** `audit_events` as in DATABASE_DESIGN §4.17, with BRIN and composite indexes.
- **Hand-written part:**
  - `GENERATED ALWAYS AS IDENTITY` id;
  - three CHECK constraints;
  - the partial index on non-success outcomes;
  - the `pg_trgm` extension;
  - triggers `audit_events_append_only` (UPDATE/DELETE), `audit_events_no_truncate` and `audit_events_set_occurred_at`;
  - grants: `abhilekh_app` gets SELECT plus a column-level INSERT without `id`, and nothing on the identity sequence.

**Design adjustment (occurred_at).**
- *Problem:* Prisma fills `@default(now())` on the client, so a column-level grant without `occurred_at` makes every Prisma insert fail. A database-generated default instead causes permanent drift (Prisma treats `now()` and `dbgenerated("now()")` as different).
- *Solution:* `occurred_at` is insertable, and a `BEFORE INSERT` trigger **always overwrites it with the server time** (T-DB-07b).
- *Result:* the guarantee is unchanged (the time is set by the database only), and DATABASE_DESIGN §4.17 is updated accordingly.

### 4.2 Results

| Test | Result |
|---|---|
| T-DB-01 `migrate deploy` on an empty `abhilekh_test`; second deploy a no-op; status up to date | PASS |
| T-DB-02 hand-written objects present (identity ALWAYS, 3 CHECKs, partial index, BRIN, 3 triggers, `pg_trgm`, grants) | PASS |
| T-DB-03 no drift: migrations = schema, and database = migrations | PASS |
| T-DB-04 the next generated migration (new column) touches no hand-written object | PASS |
| T-DB-05 connected as `abhilekh_app`: not superuser, no CREATEROLE/CREATEDB/BYPASSRLS, NOINHERIT, member of no role | PASS |
| T-DB-06 app INSERT + SELECT; id and time set by the database | PASS |
| T-DB-07 app refused (SQLSTATE 42501/428C9): UPDATE, DELETE, DELETE all, TRUNCATE, DROP TABLE, ALTER TABLE, DISABLE/DROP TRIGGER, DROP FUNCTION, CREATE TABLE/SCHEMA, explicit id, `nextval`, `SET ROLE` owner, `session_replication_role`. A self-GRANT has no effect | PASS |
| T-DB-07b a back-dated `occurred_at` is overwritten with server time | PASS |
| T-DB-08 CHECK constraints reject a bad action format, SYSTEM with a user id, and over-size metadata | PASS |
| T-DB-09 **owner** UPDATE/DELETE/TRUNCATE blocked by the triggers | PASS |
| T-DB-10 no DELETE/TRUNCATE/REFERENCES/TRIGGER grant on any table; app cannot connect to `abhilekh_shadow`, `keycloak`, `postgres`, `template1` | PASS (after hardening) |
| T-DB-11 Prisma client (adapter-pg) as `abhilekh_app`: create/read allowed; update/delete/deleteMany refused | PASS |
| T-DB-12a **hazard marker:** an undeclared plain-column `NULLS NOT DISTINCT` unique index would be **dropped** by the next migration | PASS (hazard confirmed) |
| T-DB-12b **mitigation:** declare it with `@@unique(map:)` and keep `NULLS NOT DISTINCT` hand-written: no drift. Functional unique, partial unique, CHECK, deferrable FK and GIN trigram cause no drift | PASS |

**Rules for Phase 2 migrations** (from the spike):
1. Every plain-column unique index **must** be declared in the Prisma schema with `map:`, even when its SQL is hand-written (for example `NULLS NOT DISTINCT`).
2. Defaults set by the database alone must use a trigger, not a column grant.
3. `npm run drift` and the T-DB suite run in CI on every migration.

## 4A. V1 object storage implementation (`storage/`, provisional SeaweedFS)

### 4A.1 What was implemented

- **Provider-neutral evidence store** (`storage/src/`). The backend reads only `S3_ENDPOINT`, `S3_REGION`, `S3_FORCE_PATH_STYLE`, `S3_ACCESS_KEY`/`S3_SECRET_KEY` and `S3_STAGING_BUCKET`/`S3_EVIDENCE_BUCKET`, and calls the standard S3 API through AWS SDK v3. Provider errors map to neutral codes (`NOT_FOUND`, `CONFLICT`, `DENIED`, `TOO_LARGE`, `ABORTED`, `UNAVAILABLE`, `INTEGRITY`, `INVALID`).
  - `stage()`: streamed multipart upload to `uploads/{uuid}` with SHA-256 and a byte count. An oversized or broken source aborts the upload and leaves nothing behind.
  - `openStaged()`: whole or ranged reads, for validation and scanning.
  - `promote()`: server-side copy to `v1/cases/{caseId}/documents/{documentId}/versions/{versionId}` with **`If-None-Match: *`**, so the store refuses to overwrite an existing key (HTTP 412, atomic).
    - It checks that the staged size equals the scanned size.
    - It is idempotent when retried with identical content.
    - It returns only after confirming that the new version is under GOVERNANCE retention.
  - `openEvidence()` / `verifyEvidence()`: **pinned reads only.** An object version ID is mandatory.
  - `checkReadiness()`: startup check. It fails closed when the evidence bucket has no GOVERNANCE default retention or staging is not writable.
  - The client uses the SDK's standard retry mode (3 attempts) plus connection and request timeouts, covering the short post-restart 5xx window (condition C-4).
- **Provisioning** (`npm run provision`, idempotent; `npm run provision:check`, read-only).
  - Buckets, versioning, Object Lock GOVERNANCE default retention and staging expiry use the standard S3 API.
  - Identities and policies go through a provider adapter. SeaweedFS is the only adapter, and it is the only SeaweedFS-specific code.
  - It refuses to touch an evidence bucket that lacks Object Lock.
  - It reads everything back and verifies identities, the app's denial on evidence listing, and refusal of anonymous access.
  - Run twice on the existing dev store: no changes on the second run.
- The temporary `PROVIDER=dev` path in the evaluation harness was removed. `tools/storage-conformance/` is the Q-06 evaluation harness again.

### 4A.2 Results (2026-12-04, `cd storage; npm test`; dev store and ClamAV running)

| Test | Result |
|---|---|
| U-01…05 configuration defaults, fail-closed validation, secret redaction, key validation (no traversal), error mapping | PASS |
| T-OBJ-01 provisioned configuration verified: evidence versioning Enabled, Object Lock Enabled, GOVERNANCE 1 day; staging unversioned, expiry and incomplete-upload abort 1 day; app, ops and backup identities work; app cannot list evidence; anonymous listing → 403 | PASS |
| T-OBJ-02 readiness check as `app` | PASS |
| T-OBJ-03 staging: small and **100 MiB streamed multipart** uploads, exact SHA-256 and size, full and ranged reads; no multipart left open | PASS |
| T-OBJ-04 oversize (30 MiB with a 20 MiB limit; 2 MiB with 1 MiB) → `TOO_LARGE`; source failing after 20 MiB → `ABORTED`; no object and no open multipart upload left | PASS |
| T-OBJ-05 clean file: stage → ClamAV → promote → pinned read identical; `preview=allowed`; staging cleaned | PASS |
| T-OBJ-06 EICAR → `REJECT_MALWARE`; staging cleaned; nothing in evidence | PASS |
| T-OBJ-07 macro DOCX → `ACCEPT_NO_PREVIEW`, stored with `preview=blocked` | PASS |
| T-OBJ-08 **100 MiB** through stage → full scan → promote → re-hash from evidence (about 42 s) | PASS |
| T-OBJ-08b promote refuses a size different from the scanned staged object (`INTEGRITY`) | PASS |
| T-OBJ-09 promote to an existing key with different content → `CONFLICT`; still one version; original bytes intact | PASS |
| T-OBJ-10 promote retried with the same staged upload → same version ID, no duplicate | PASS |
| T-OBJ-11 app identity, raw SDK: delete, delete version, delete with bypass header, shorten retention, list objects/versions, change lock config, add lifecycle, delete bucket → **403**; conditional overwrite → **412** | PASS |
| T-OBJ-12 store API refuses unpinned reads, traversal keys and the wrong bucket (`INVALID`) | PASS |
| T-OBJ-13 backup: lists and reads every version; cannot write or delete (with or without bypass) or touch staging. Ops: cannot write evidence; cannot delete a locked version **without** the bypass header | PASS |
| T-OBJ-14 accidental delete by ops creates only a delete marker; pinned reads unaffected; recovered by removing the marker (original version current again) | PASS |
| T-OBJ-15 backup identity enumerates and re-hashes every version (restore manifest key → version → SHA-256) | PASS |
| T-OBJ-16 store stopped: `stage` and `openEvidence` fail closed with `UNAVAILABLE`; after restart, ready in about 16 s; evidence intact; uploads work again | PASS |

Test cleanup: every evidence object a test creates is removed afterwards by `ops` with governance bypass (the documented orphan procedure). Staging was left empty.

**Residual risk (documented, not hidden).** An **unconditional** `PutObject` by the app identity to an existing evidence key succeeds (HTTP 200) and creates a *new* version. This could happen through a bug that bypasses the store API.
- The original version, its retention and every pinned read are unchanged (verified in T-OBJ-11), so no evidence is lost or altered.
- The extra version is visible to reconciliation.
- Refusing it at the policy level would need an IAM condition on `If-None-Match`, which was not part of the Q-06 evaluation. It is recorded as an evaluation item for the approved provider (OBJECT_STORE_EVALUATION condition C-7).

**Not covered here:** restoring into a *new* bucket with version-ID re-mapping. That was verified on both candidates in the Q-06 evaluation (T-STORE-10).

## 5. Integration (T-INT)

Run against `docker compose --profile scan --profile storage up -d`.

| Test | Result |
|---|---|
| T-INT-01 postgres, keycloak, objectstore, clamav healthy | PASS |
| T-INT-02 postgres, objectstore and clamav only on `data`; keycloak on `app` + `data`; postgres:5432, objectstore:8333 and clamav:3310 reachable by service name from inside the network; clamd PONG | PASS |
| T-INT-03 every published port bound to `127.0.0.1`; Keycloak management port not published | PASS |
| T-INT-04 Keycloak discovery issuer, client-credentials token signed by a published RS256 key, wrong secret → 401 | PASS |
| T-INT-05 clean upload: staging → read back → scan → promote under GOVERNANCE lock → audit row (as `abhilekh_app`); app cannot delete the version | PASS |
| T-INT-06 EICAR: rejected, staging object removed, nothing in evidence, audited `DENIED`/`MALWARE_DETECTED` | PASS |
| T-INT-07 macro document: stored with `preview=blocked`, not malware | PASS |
| T-INT-08 ClamAV stopped: upload fails closed (nothing promoted, staging cleaned); recovers after restart | PASS |
| T-INT-09 object store stopped: upload errors, with no false success; after restart, data intact | PASS |
| T-INT-10 restart PostgreSQL, Keycloak, ClamAV: Keycloak data (2 realms, 2 users, 16 clients, 90 roles), audit rows and signature version identical | PASS |
| T-INT-11 dev database has exactly the baseline migration (`_prisma_migrations`, `audit_events`) | PASS. Since Phase 5 (2026-12-05): exactly the repository's migrations, tables `_prisma_migrations`, `audit_events`, `auth_sessions`, `users`; PASS. Since Phase 7 (2026-12-09): the expected list is the 14 Phase 4–7 tables (the Phase 6 tables `departments`, `department_memberships`, `department_membership_history`, `roles`, `user_role_assignments` and the five case tables were added); PASS after the dev migration to Phase 7 (`DEV_DATABASE_PHASE7_MIGRATION.md`) |
| T-INT-12 no value from `.env` or `.env.eval` appears in any file Git would commit; both files are ignored | PASS |

## 6. Non-destructive operation

- No volume, database, container or project file was deleted. Docker was only told to `stop`, `start`, `restart`, `kill` (evaluation containers only) and `up`.
- Existing data was checked before and after:
  - Keycloak counts are unchanged (2/2/16/90);
  - `abhilekh` gained only the baseline migration.
- **Test data:**
  - Audit rows written by the tests are in `abhilekh_test` only.
  - Synthetic objects are in the dev buckets and the evaluation volumes.
- New volumes: `abhilekh_clamav_db`, `abhilekh_objectstore_data`, plus the four evaluation volumes. They are kept until the product owner has reviewed the results.
- `.env` gained the object-store keys and scan settings (appended; nothing was changed or removed).
