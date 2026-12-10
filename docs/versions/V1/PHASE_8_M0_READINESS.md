# Phase 8 (Document and Evidence Management) — M0 readiness and milestone plan

**Status:** **PLAN APPROVED, 2026-12-10**, with decisions D-1…D-12 as recorded in §4 and the implementation controls in §4a. Approval of the plan does **not** approve each milestone: every milestone gets a detailed scope review before it starts and explicit acceptance after it ends. **No Phase 8 code, schema or configuration has been written.** Final readiness: §7.

**Sources read:**
- `IMPLEMENTATION_PLAN.md` §10;
- the design documents:
  - `DOCUMENT_STORAGE_DESIGN.md` (whole);
  - `DATABASE_DESIGN.md` §4.8, §4.13–4.16;
  - `AUTHORIZATION_DESIGN.md` §7;
  - `API_DESIGN.md` §9–§13;
  - `AUDIT_AND_SECURITY_DESIGN.md` (document actions);
  - `TESTING_STRATEGY.md` §7.3, §7.3a, §7.4;
  - `SYSTEM_ARCHITECTURE.md` AD-08 and AD-16;
  - `BACKEND_DESIGN.md` (configuration);
  - `IMPLEMENTATION_READINESS.md` (decision register);
  - `OBJECT_STORE_EVALUATION.md` and `INFRASTRUCTURE_VERIFICATION.md` §3 and §4A;
- the Phase 7 reports;
- the code in `storage/`, `tools/scan-conformance/`, `backend/src/platform/{storage,config,health}` and `backend/src/security/authorization/`.

## 1. What already exists (reused, not rebuilt)

| Area | Existing implementation | Phase 8 use |
|---|---|---|
| Object storage | `storage/` package (`abhilekh-storage`). `EvidenceStore` exposes `stage` (streaming, byte cap, SHA-256), `openStaged` (ranged reads), `discardStaged`, `promote` (conditional copy `If-None-Match: *`, GOVERNANCE retention confirmed), `openEvidence` (pinned to the object version), `verifyEvidence` and `retention`. Verified by T-OBJ-01…16 against the dev store | The backend's only path to the object store. No S3 client in the backend |
| Storage wiring | `backend/src/platform/storage/storage.module.ts` provides `EVIDENCE_STORE` | Injected into the document module |
| Buckets, identities, Object Lock, lifecycle | Provisioned and verified in the dev object store (SeaweedFS 4.56, Compose profile `storage`, provisional) | Unchanged. No infrastructure change is planned |
| Malware scanning | ClamAV 1.4.7 (Compose profile `scan`). Reference implementation in `tools/scan-conformance/src`: clamd client, scan policy, macro detection, ZIP limits. Verified (INFRA_VERIFICATION §3) | Ported to backend TypeScript; the rules are not redesigned |
| Configuration | `SCAN_MODE` (default `required`; must be `required` in production), `CLAMAV_HOST/PORT`, `SCAN_TIMEOUT_MS`, `S3_*` | Extended with the design's `UPLOAD_*` and `GRANT_*` settings |
| Health | Readiness checks the object store and clamd (when required) | Unchanged |
| Permissions | `permissions.ts` and `case-role-matrix.ts` already hold every document permission and the §7.1 case-role grid, including `document:delete-attempt` | Used as they are |
| Case policy, guard, audit, history | `caseAccess`/`decideCase`, `PermissionGuard` (`caseParam`), `AuditService` (`record`, `recordOutsideTransaction`, `withDenialAudit`), `case_events` | Reused. A `DocumentPolicy` is added on top of `caseAccess` (AZ §7.3) |
| Test infrastructure | Isolated PostgreSQL and Keycloak. Backend e2e tests use **S3 and clamd stubs** (`test/support/stubs.ts`). Real storage and ClamAV tests (`storage/test`) run against the **development** object store and ClamAV | See decision D-8 |

**Not present:** document tables, document module and routes, a multipart parser, file-type detection, or a scheduler.

## 2. Phase 8 scope (from the approved designs)

| Area | Requirements | Design |
|---|---|---|
| Schema | `document_categories` (seeded), `documents`, `document_versions` (immutable), `document_access_grants` (column grants), enums, deferred composite FK, per-case document number. `case_events` CHECK widened with `DOCUMENT_*` types | DB §4.13–4.16; PHASE_7_M1_SCHEMA_DESIGN (`case_events` types) |
| Upload and versions | DOC-001…009, 015…020 | ST §2–§8; API §9–§10 |
| Metadata, listing, search, archive and restore, delete attempt | DOC-010, DOC-013, Q-21 | API §9 |
| Preview and download | DOC-011, 012, 014; AUD-005 | ST §9; API §11 |
| Court grants and expiry sweep | Q-03, Q-30, Q-31, Q-35, AD-16 | DB §4.16; AZ §7.1; API §12 |
| Access history | PRD §2.3 | API §13 |
| Document categories API | DOC-009 | API (GET/POST/PATCH `/document-categories`) |
| Phase 7 hooks left for Phase 8 | `CaseDto.documentCount` (RESTRICTED_VIEWER: granted documents only); revoke an RV's grants when they are removed from a case | PHASE_7_M0 §3 |
| Audit actions (catalogue) | `document.upload`, `document.version_create`, `document.metadata_update`, `document.archive`, `document.restore`, `document.preview`, `document.download`, `document.read` (DENIED only), `document.delete_attempt`, `document.grant_create`, `document.grant_revoke`, `document.grant_expired` | AUDIT §2 |

**Out of scope:**
- Phase 9: the audit-reading API.
- V2:
  - blockchain anchoring;
  - independent integrity verification;
  - KMS (Key Management Service, for encryption keys).
- Presigned URLs: not allowed, AD-08 / DOC-014. All access is backend-mediated.
- A quarantine bucket: the design rejects the file and deletes it from staging, with the staging lifecycle rule as backstop.
- Production storage hardening: Q-26, conditions C-1…C-7.
- Frontend.

## 3. Conflicts found

| # | Conflict | Impact | Proposed resolution |
|---|---|---|---|
| X-1 | `IMPLEMENTATION_PLAN.md` §10 says "Configure MinIO buckets" and "MinIO integration"; DOC-006 also names MinIO. Q-06 Option D excludes the MinIO community image. The project runs the provider-neutral store on SeaweedFS | Wording only; no code depends on MinIO | Q-33: read "MinIO" as "the S3-compatible object store". Buckets are already configured, so no bucket work is planned |
| X-2 | The Phase 8 request mentions "short-lived signed URLs" as an option | AD-08 and DOC-014 forbid presigned URLs | Follow the design: stream through the backend only |
| X-3 | The request lists "integrity verification" and "quarantine" as audited operations | The V1 design has no verification endpoint, no audit action for it, and no quarantine | D-10 below. No new audit action without your approval |
| X-4 | `DOCUMENT_STORAGE_DESIGN.md`, `API_DESIGN.md` and most storage decisions are still PROPOSED | Phase 8 would implement proposals | D-1…D-7 below |

## 4. Decisions (answered 2026-12-10)

Each row shows the design's proposal and recommendation, as presented, followed by **your decision**. The decision register is `design/IMPLEMENTATION_READINESS.md` §8.1c.

| # | Your decision (2026-12-10) |
|---|---|
| D-1 | **Approved.** Production provider still undecided |
| D-2 | **Approved** |
| D-3 | **Approved** |
| D-4 | **Approved** |
| D-5 | **Approved** |
| D-6 | **Approved** |
| D-7 | **Approved for development only.** Production retention remains undecided |
| D-8 | **Option A approved**, with conditions: (1) a dedicated test-only object key prefix; (2) synthetic test files only; (3) never real investigation documents; (4) test-created object identifiers recorded; (5) Object Lock and all existing storage permissions preserved; no retention bypass and no weakened security to clean up test objects |
| D-9 | **Approved, provided** the exact pinned versions, Node.js compatibility, ESM/CommonJS compatibility and dependency constraints are verified **before installation** (to be shown in the M2 scope review; `file-type` is ESM-only, and the backend compiles with `module: nodenext`) |
| D-10 | **Approved** |
| D-11 | **Approved:** 4 concurrent uploads per process, 2 per user. **These are process-local limits:** with several backend instances, each enforces its own counters |
| D-12 | **Approved and satisfied:** Phase 7 is committed as `069a037` (2026-12-09; the 14 inventoried files, nothing staged or left over). The commit is local, one ahead of `origin/main`; pushing is yours |

The original proposal table follows for reference.

| # | Question | Proposal / recommendation | Blocks |
|---|---|---|---|
| D-1 | **Q-06 provider.** Phase 8 is built on the provider-neutral `EvidenceStore`. May it be developed and tested against the provisional SeaweedFS 4.56 dev store, while the production provider decision stays open? | **Yes.** The code stays provider-neutral; production conditions C-1…C-7 remain open | M2 onwards |
| D-2 | **Q-07 formats and size.** PDF, JPEG, PNG, DOCX, DOC; 100 MiB; at least 1 byte. DOC accepted as attachment only. DOCX containing `vbaProject.bin` rejected (415) | **Approve as proposed** | M2 |
| D-3 | **Q-09 preview.** Inline only for PDF, JPEG and PNG; DOC/DOCX attachment only; macro-flagged files are never inline | **Approve** | M5 |
| D-4 | **Q-14 duplicates.** Same SHA-256 in the same case: warn (`duplicateWarnings`), never block | **Approve** | M3 |
| D-5 | **Q-21 deletion.** No document or version deletion in V1; `DELETE /documents/{id}` → 405, audited | **Approve** | M4 |
| D-6 | **Q-30 / Q-31 / Q-35 grants.** LEAD creates. LEAD and INVESTIGATOR revoke. Expiry required, between now + 1 h and now + `GRANT_MAX_DAYS` (90). Renewal is a new grant. A grant covers all versions, including later ones | **Approve** | M6 |
| D-7 | **Q-18 retention.** Dev keeps the provisioned 1-day GOVERNANCE retention; the production period comes from a records policy | **Approve for dev**; production remains open (not a Phase 8 blocker) | — |
| D-8 | **Real storage and ClamAV tests** (the isolated test stack has neither) | **Option A (recommended):** use the running dev object store and dev ClamAV, with the app identity and a test-only key prefix, exactly as the `storage/` tests already do. No infrastructure change. Synthetic evidence objects stay locked for 1 day; the app cannot delete them (by design). **Option B:** add a test object store and a test ClamAV to `docker-compose.test.yml` (infrastructure change; about 2.5 GiB more memory). Under both options, fast e2e suites keep the existing stubs | M2 (real-scanner tests), M3 |
| D-9 | **New libraries:** `busboy` (streaming multipart; already a transitive dependency of `@nestjs/platform-express`), `file-type` (named by ST §2 for signature detection) and `@nestjs/schedule` (named by AD-16 for the grant-expiry sweep). All are pinned; no new service | **Approve** | M2 (busboy, file-type), M6 (schedule) |
| D-10 | **Integrity verification and reconciliation.** The design stores the SHA-256 at upload, sends it as `X-Content-SHA256` on download and pins reads to the object version. Re-hash verification is V2. An operator reconciliation report (orphans and missing objects) is in ST §8 | **Recommend:** (a) no verification API or new audit action in V1; T-DOC-07/08 re-hash in tests. (b) Defer the reconciliation script to Phase 10 (it needs the ops identity and an operator runbook). Commit failures after the copy are logged as `ORPHAN_EVIDENCE_OBJECT` and audited FAILURE, as designed | — |
| D-11 | **Upload concurrency (429 `UPLOAD_CONCURRENCY_LIMIT`).** No value is defined | **Recommend** `UPLOAD_MAX_CONCURRENT` = 4 per process, plus 2 per user | M3 |
| D-12 | **Phase 7 work is not committed yet.** Phase 8 would sit on top of it | **Recommend committing Phase 7 first** (inventory already prepared), so each phase has its own commit | Before M1 |

## 4a. Implementation controls (2026-12-10)

- The M1–M7 plan is approved, but **each milestone needs its own approval**. Before each one, its detailed scope and any schema or design change is presented; after it, work stops for your review and explicit acceptance.
- M1 migrations run **only** against the isolated test databases. The development database is neither migrated nor modified.
- No change to Docker, WSL, Keycloak, storage infrastructure, the architecture or production configuration without separate approval.
- No Git operation (stage, commit, push, reset, discard): you handle Git.
- All existing data and security controls are preserved.

## 5. Milestone plan

Each milestone: implement, test on the isolated stack, report, then stop for your acceptance. Real-storage and real-scanner tests follow D-8.

### M1 — Database foundation
- **Objective:** the document schema, with the database enforcing what it can.
- **Scope:** one migration on the isolated test database only:
  - **Enums:** `document_status`, `scan_status`.
  - **`document_categories`:** seeded with FIR, INVESTIGATION_REPORT, WITNESS_STATEMENT, FORENSIC_REPORT, CHARGE_SHEET, COURT_ORDER, LEGAL_NOTICE, EVIDENCE_RECORD and OTHER.
  - **`documents`:** the deferred composite FK to its current version; `case_id` immutable.
  - **`document_versions`:** an immutability trigger; the unique storage key.
  - **`document_access_grants`:** column-level UPDATE grant; the "ends exactly once" CHECKs.
  - **`case_events`:** the CHECK widened with `DOCUMENT_*` types.
  - **Guard triggers (defence in depth, like G-4…G-7):**
    - no document or version insert on a CLOSED or archived case, or on an ARCHIVED document;
    - a grant only for an effective RESTRICTED_VIEWER of the same case.
  - **Grants:** `abhilekh_app` gets INSERT/SELECT; UPDATE only on the allowed columns; no DELETE or TRUNCATE anywhere.
  - **Prisma models** for the new tables.
- **Dependencies:** Phase 7 schema.
- **Tests:** new T-DB-5x tests:
  - constraints and immutability;
  - the deferred FK (a document without a current version can't commit);
  - grants;
  - guard grids;
  - concurrent document numbers;
  - bypass attempts by the runtime role.

  Plus migration atomicity (M-4, before apply), drift, migration-diff, and Phase 4–7 regression.
- **Files:**
  - `database/prisma/schema.prisma`;
  - `database/prisma/migrations/<ts>_documents/`;
  - `database/test/08-phase8-schema.test.ts`;
  - a design note `design/PHASE_8_M1_SCHEMA_DESIGN.md`, for your review before the migration is written.
- **Accept when:** all T-DB pass; drift is empty; the dev database is untouched.

### M2 — Ingestion pipeline core (no HTTP)
- **Objective:** validation and scanning as tested services.
- **Scope:**
  - **`FileValidator`** (V3–V7):
    - filename NFC normalization and sanitization;
    - the allow-list;
    - signature check with `file-type` on the first 64 KiB;
    - ZIP central-directory, OLE2/CFB and PNG structural checks, through ranged staged reads.
  - **`MalwareScanner`** (ported from scan-conformance):
    - clamd INSTREAM;
    - definition freshness (warn after 24 h, reject after 72 h);
    - macro detection;
    - measured ZIP limits;
    - the result mapping (ACCEPT, ACCEPT_NO_PREVIEW, REJECT_MALWARE, SCAN_INCOMPLETE, UNAVAILABLE).

    Fails closed when `SCAN_MODE=required`.
  - **Streaming multipart parser** (busboy): fields first, one file, field limits.
- **Security:** never trusts the client's filename or MIME type; nothing is decompressed for validation; bounded memory.
- **Tests:**
  - unit tests with crafted fixtures: a renamed EXE, PNG bytes as JPG, a DOCM renamed to DOCX, a zip bomb, an encrypted ZIP, empty and oversize files, path-traversal and control-character filenames;
  - real-ClamAV tests (D-8): EICAR, a macro DOC/DOCX, scanner down → UNAVAILABLE, stale definitions.
- **Files:** `backend/src/modules/documents/ingestion/*`, `backend/test/unit/document-*.test.ts`, `backend/test/integration/scan-*.test.ts`.

### M3 — Upload and version creation
- **Objective:** `POST /cases/{caseId}/documents` and `POST /documents/{documentId}/versions`.
- **Scope:**
  - **`DocumentPolicy`** (AZ §7.3), including the contributor-own-documents rule.
  - **The ST §4 lifecycle:**
    1. read-only authorization;
    2. stage (streamed, SHA-256);
    3. validate;
    4. scan;
    5. promote with a conditional copy;
    6. one transaction: lock the case (and the document), re-check policy and writability (and `expectedCurrentVersionNumber`), insert rows, update the counters, write `case_events` and the SUCCESS audit row;
    7. best-effort staging delete.
  - **Duplicate warnings** (D-4).
  - **Failure audits:** FAILURE with `reason_code` from V3 onwards.
  - **Orphan logging** when the commit fails after the copy.
  - **Upload concurrency limit** (D-11).
  - **Document categories API** (GET for any ACTIVE user; POST/PATCH need `category:manage`).
- **Security:** case-level authorization before the body is read; case state re-checked under lock; storage keys contain only UUIDs; no client-controlled path.
- **Tests:**
  - e2e with stubs:
    - the persona × state matrix for upload and version creation;
    - every 4xx/5xx code in API §9–§10;
    - two concurrent versions → one 201 and one 409;
    - concurrent document numbers;
    - audit failure → full rollback.
  - real storage and ClamAV (D-8): T-DOC-01, 02, 08, 10, 14; storage down → 503 with nothing committed.

### M4 — Metadata, listing, search, archive and restore, delete attempt
- **Scope:**
  - routes:
    - `GET /cases/{caseId}/documents`;
    - `GET /documents` (cross-case search);
    - `GET` and `PATCH /documents/{id}` (with `If-Match`);
    - `POST .../archive` and `.../restore`;
    - `DELETE /documents/{id}` → 405, audited;
    - `GET .../versions` and `.../versions/{versionId}`;
  - the SQL authorization predicate applied before count and paging;
  - `CaseDto.documentCount` (RESTRICTED_VIEWER: granted documents only).
- **Tests:** T-DOC-03, 04, 05, 11; listing equals item access for every persona; IDOR (a foreign version id → 404).

### M5 — Preview, download and access history
- **Scope:**
  - **Content routes:** `GET /documents/{id}/content` and `.../versions/{versionId}/content`.
    - The audit row is written **before** any byte; audit unavailable → 503 with zero bytes.
    - Reads are pinned to the object version.
    - Response headers per ST §9; `X-Content-SHA256`; no `Range`.
    - Inline only per D-3.
    - Bounded retries of idempotent reads (C-4).
  - **Access history:** `GET /documents/{id}/access-history`, for the LEAD only.
- **Tests:**
  - T-DOC-06, 07, T-AUD-03;
  - unauthorized preview and download for every persona and case state;
  - closed and archived cases still readable by members;
  - storage failure before the first byte → 503.

### M6 — Court Authority grants
- **Scope:**
  - **Grant routes:** create, list and revoke grants.
  - **RESTRICTED_VIEWER access:** limited to live grants in listing, count, search and content. An expired grant → 404 plus a DENIED `GRANT_EXPIRED` row.
  - **Expiry sweep:** `@nestjs/schedule`, `FOR UPDATE SKIP LOCKED`, SYSTEM actor (AD-16).
  - **Phase 7 hook:** removing an RV revokes their grants in the same transaction (`MEMBER_REMOVED`). This is a small change to `case-members.service.ts`.
- **Tests:** T-GRANT-01…11, including a concurrent sweep.

### M7 — Phase 8 verification and reports
- **Scope:**
  - a document authorization matrix:
    - personas: every case role, DA, cross-department, SA, AUDITOR, revoked, deactivated;
    - every document route;
    - states: open, closed and archived case; active and archived document; live and expired grant;
  - T-DOC-12: the app's storage credentials cannot delete, bypass retention or list evidence;
  - T-DOC-13: memory bound on a large streamed upload;
  - restart durability: accepted evidence is readable after an app restart;
  - T-AUD-07: a log and audit canary scan;
  - full regression, sequentially: database, unit, Phase 5–8 e2e, real Keycloak, SA isolation;
  - updates to API_DESIGN, TRACEABILITY, PROJECT_STATUS, the storage and security docs, and the Phase 8 report.

## 6. Resource and environment notes

- Already running: dev object store and dev ClamAV (healthy), test PostgreSQL and test Keycloak. Option D-8 A needs no new container.
- The development database is not touched. The Phase 8 migration goes to the isolated test databases only. A dev migration would need your separate approval, as in Phases 6 and 7.
- No Docker, WSL, Keycloak or storage-configuration change is planned.

## 7. Final readiness status (2026-12-10)

| Item | Status |
|---|---|
| Phase 7 committed (D-12 prerequisite) | ✅ `069a037`; working tree otherwise clean (only this report untracked, plus the decision-register update) |
| Phase 8 plan | ✅ Approved (M1–M7), milestone by milestone |
| Decisions D-1…D-12 | ✅ Answered; recorded here and in the decision register §8.1c |
| Blocking open questions for M1 | None |
| Still open, not blocking Phase 8 development | Production provider (Q-06), production retention (Q-18), Q-33 wording, Q-26, Q-25 |
| Phase 7 formal closure | ✅ Recorded 2026-12-10: you accepted the Phase 7 audit as the official M6/M7 closure; Phase 7 complete (PROJECT_STATUS, CLAUDE.md, PHASE_7_AUDIT_REPORT §11) |
| Infrastructure for M1 | Test PostgreSQL running (database-only work; no storage or ClamAV needed) |

**Verdict: READY to present the detailed M1 (database foundation) scope.** M1 has not started.
