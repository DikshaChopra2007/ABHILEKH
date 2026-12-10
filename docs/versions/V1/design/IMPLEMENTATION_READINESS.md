# ABHILEKH V1 — Implementation Readiness Report

**Date:** 2026-12-03 (revision 2, after the product-owner decisions on Q-01…Q-06)
**Scope:** V1 — Case and Document Management only
**Verdict:** ❌ **NOT READY FOR IMPLEMENTATION.**

- Five of the six original Blockers are **resolved** (Q-01…Q-05).
- **Q-06 is only partly resolved.** The direction is approved (Option D: a maintained S3-compatible provider), but **no provider has been selected yet**. Provider selection remains a **Blocker** for the object-store parts of Phase 3 and for Phase 8.
- One new **High** decision (**Q-33**, amending the "MinIO" wording in the requirement documents) and five new **Medium** decisions (Q-30, Q-31, Q-32, Q-34, Q-35) arose from the approved answers.

Implementation must not begin until the product owner approves this revised design **and** the remaining blocker is closed, or explicitly scoped as described in §10.

### Revision 3 (2026-12-04): infrastructure implemented and verified

| | Status |
|---|---|
| **Implemented and verified** (automated tests run 2026-12-04; INFRASTRUCTURE_VERIFICATION.md) | **PostgreSQL 17.12:** roles, `abhilekh_test`, `abhilekh_shadow`, maintenance-DB hardening. **Prisma 7.10.1:** configuration, baseline `audit_events` migration with hand-written SQL, drift check, T-DB-01…12 run as the real `abhilekh_app`. **Keycloak 26.8.2.** **ClamAV 1.4.7:** fail closed, incomplete scans rejected, macros flagged with preview blocked, definition-freshness thresholds, T-SCAN. **Object store:** T-STORE evaluation of SeaweedFS and RustFS, every test passed. **V1 storage implementation** (`storage/`, provisional SeaweedFS):
  - idempotent provisioning of the evidence and staging buckets, versioning, GOVERNANCE lock, staging expiry and the app, ops and backup identities;
  - provider-neutral `EvidenceStore` API with atomic overwrite refusal and pinned reads;
  - recovery behaviour;
  - 22 tests (U-01…05, T-OBJ-01…16), including the ClamAV workflow. **Integration:** T-INT-01…12 (networks, loopback ports, upload → scan → promote → audit, failure handling, persistence across restarts, no secrets in Git) |
| **Implemented but not fully verified** | Staging-bucket **expiry** (configured and read back; the actual expiry needs at least 24 h, so a 48-hour soak is required). ClamAV's own macro heuristic (no real VBA sample used; the structural detector is verified). ClamAV behaviour on oversized embedded objects other than ZIP members (§3.3 residual risk) |
| **Pending approval** | **Q-06 provider: SeaweedFS 4.56 recommended** (OBJECT_STORE_EVALUATION.md; it runs provisionally). Legal review of ClamAV distribution and signature-database terms (THIRD_PARTY_LICENSES.md). Approval of this revised design. Q-07, Q-09, Q-18 (retention period; dev uses 1 day), Q-26, Q-33, Q-30…Q-32, Q-35 |
| **Deferred** | `objectstore-init` as a Compose one-shot (a host script until Q-06 is approved). Production hardening: TLS, `internal: true` network, encrypted volumes, WAL archiving (Q-25, Q-26). Multi-node object store. Backend and frontend services |

**Infrastructure verdict:** ✅ **Ready for backend development**, Phases 4–7 (foundation, auth, authorization, cases), which need only PostgreSQL and Keycloak plus the verified audit table.

- **Phase 8 (documents)** may be built against the provisional S3 endpoint through the mandatory S3 abstraction. Its storage configuration is final only after the **Q-06 approval**.
- **Before production:** conditions C-1…C-7 of the evaluation and the ⚖ legal review.

---

## 1. Final architecture summary

ABHILEKH V1 is a **NestJS modular monolith** behind a **Next.js BFF**:

- **Keycloak (OIDC, Authorization Code + PKCE)** authenticates users.
  - The backend is a pure resource server. It validates access tokens on every request and maps the token `sub` to an application user.
  - It **re-resolves that user's status, roles and memberships from PostgreSQL on every request**. Keycloak roles are never trusted for authorization.
- **Authorization is layered and deny-by-default:**
  1. authentication;
  2. a role capability (platform- or department-scoped);
  3. department scope;
  4. case membership with a case role, including the approved cross-department pairings re-validated on every access (Q-02);
  5. case and document state (Q-04, Q-32);
  6. a per-document, **mandatorily expiring** grant for court users (Q-03).

  No role grants blanket case access. Super Admin has no case access. Department Admin sees case metadata and manages cases, but gets no preview or download unless separately a member. Auditor gets no document content access.
- **Document bytes live in an S3-compatible object store; metadata lives in PostgreSQL.**
  - The provider is selected by evaluation (Q-06, DOCUMENT_STORAGE_DESIGN §13). The unmaintained MinIO community image is not used in production.
  - Uploads stream through the backend into a self-cleaning **staging** bucket, where they are validated and optionally scanned.
  - They are then server-side-copied into a versioned, Object-Lock-protected **evidence** bucket.
  - Metadata is committed last, in one short transaction.
  - The application has **no delete permission** on evidence. Every version is a new immutable object and an immutable DB row with its SHA-256.
- **Encryption at rest (Q-05):** volume-level encryption in production; object-store SSE with a development-only static key in development (synthetic data only); centralized key management in V2. Its limitations are documented in DOCUMENT_STORAGE_DESIGN §10.
- **Audit** goes to an append-only PostgreSQL table.
  - It is written in the same transaction as each change, and fail-closed for document content access.
  - It is protected by grants and triggers, but **not described as immutable**; tamper evidence is V2.
  - Grant expiry is recorded by an in-process sweep (AD-16).
- **No Redis, BullMQ, AI, blockchain or collaboration components** in V1.

## 2. Final technology decisions

| Concern | Decision | Status |
|---|---|---|
| Architecture | Modular monolith (AD-01) | Approved direction |
| Backend | Node.js 24 LTS, NestJS 11, TypeScript strict, Express | Approved direction; versions pinned at Phase 4 |
| ORM | **Prisma 7.10.1** (exact pin) + `@prisma/adapter-pg`; spike done (Q-28) | **Implemented and verified** |
| Database | PostgreSQL **17.12** (pinned by digest) | **Implemented and verified** |
| Identity | Keycloak 26.x, OIDC Auth Code + PKCE, BFF (Q-10) | Approved direction; BFF pending |
| Object storage | S3-compatible store via the S3 API (AWS SDK v3); provider-neutral design | Direction approved (Q-06 Option D). **Evaluated: SeaweedFS 4.56 recommended, awaiting approval**; it runs provisionally |
| Encryption at rest | Production: volume-level (Option C). Development: object-store SSE with a development-only static key where supported, synthetic data only (Option A). V2: centralized key management (Option B) | **Approved (Q-05)** |
| Malware scanning | ClamAV **1.4.7** LTS (GPLv2, separate process), synchronous; required outside local dev; `scan` profile | **Approved (Q-08, Q-34); implemented and verified**. ⚖ Legal review of distribution and definition terms before release |
| Scheduled work | `@nestjs/schedule`, in-process (grant-expiry sweep, AD-16) | New, proposed |
| Cache and queues | None in V1 | Pending confirmation (Q-23) |
| Validation, config, logging | class-validator, zod, pino | Libraries only |
| Upload parsing | busboy (streaming) | Library only |
| Token validation | `jose` | Library only |
| File type detection | `file-type` + custom ZIP/CFB checks | Library only |
| Testing | Jest, Supertest; object-store conformance suite (T-STORE) | Approved. **B-06 accepted deviation (2026-12-07):** the backend uses `node:test` (Supertest allowed under it); no Jest migration in Phase 6 |
| Containers | Docker, Docker Compose, pinned tags + digests | Approved direction |

## 3. Document inventory and revision log

| Document | Status | Changes in revision 2 |
|---|---|---|
| SYSTEM_ARCHITECTURE.md | Revised | Provider-neutral object store; AD-16 (grant-expiry sweep); V2 ABAC note updated |
| DATABASE_DESIGN.md | Revised | `document_access_grants`: `expires_at` and `reason` NOT NULL, `revoke_reason`, `expiry_recorded_at`, new CHECKs, partial unique index, sweep index, column-level UPDATE grant, invariant I-14; provider-neutral storage columns |
| BACKEND_DESIGN.md | Revised | Creator-is-lead transaction; grant create, revoke, expiry sweep and member-removal transactions; `GrantExpirySweeper`; `GRANT_*` config; provider-neutral wording |
| API_DESIGN.md | Revised | `leadUserId` removed (400 if sent); court `documentCount`; reopen needs DA + reason; member removal allowed on closed cases and revokes grants; grants need `expiresAt`, `GrantDto.state`, new error codes; still 64 endpoints |
| AUTHORIZATION_DESIGN.md | Revised; Q-01…Q-04 **approved** | Approved matrices and clarifications; split grant permissions; Q-32 state gating; policy pseudo-code checks expiry |
| DOCUMENT_STORAGE_DESIGN.md | Rewritten | Provider-neutral; §10 encryption decided, with limitations and approved claim wording; §13 provider selection criteria, candidates and evaluation spike |
| AUDIT_AND_SECURITY_DESIGN.md | Revised | `document.grant_expired` (SYSTEM actor); DENIED `GRANT_EXPIRED`/`GRANT_REVOKED`; §5 encryption decided |
| INFRASTRUCTURE_DESIGN.md | Rewritten | Generic `objectstore` services; `OBJECTSTORE_*` admin variables; `GRANT_*` variables; ClamAV licence note; all production volumes encrypted |
| TESTING_STRATEGY.md | Revised | T-AUTHZ-22 (approved pairings), T-AUTHZ-24…26, T-CASE-01b, 13, 14, T-GRANT-01…11, §7.6 T-STORE-01…12; provider-neutral wording |
| TRACEABILITY_MATRIX.md | Revised | New tests mapped; NFR-SEC-002 decided; DOC-006 linked to Q-33; gaps 6 and 7 added |
| This report | Rewritten | — |

**Existing product documents (PRD, SCOPE, REQUIREMENTS, IMPLEMENTATION_PLAN) were not modified.** No code, Prisma schema, migration, package, container or service was created.

## 4. Requirement coverage

| Metric | Result |
|---|---|
| V1 requirement IDs in REQUIREMENTS.md | 99 |
| IDs with an identified design location | **99 / 99** |
| IDs with planned backend tests | **95 / 99** (NFR-UX-002 partial) |
| IDs without backend tests | NFR-PERF-004 (needs workload, Q-29); NFR-UX-001, -003, -004 (frontend phases) |
| IDs whose design depends on an unresolved Blocker | DOC-006, DOC-016, DOC-018 and NFR-SEC-004 (object-store parts) depend on the **Q-06 provider selection** |
| IDs whose wording conflicts with an approved decision | DOC-006 names MinIO (**Q-33**) |

## 5. Findings in the existing source documentation

| ID | Severity | Finding | Resolution |
|---|---|---|---|
| F-01 | Low | The PRD is tracked as `docs/product/prd.md`, but PRD §13, the brief and the plan refer to `PRD.md` | Q-22 |
| F-02 | Low | IMPLEMENTATION_PLAN §2 places architecture docs elsewhere and lists files that do not exist | Q-22 |
| F-03 | Medium | PRD Module 1 includes participating departments, deadlines, case type and notes; SCOPE does not | SCOPE governs. Q-02 is now approved as individual pairings only; Q-20 |
| F-04 | Medium | PRD Module 2 lists audio, video and resumable uploads; SCOPE limits formats | SCOPE governs (Q-07, Q-08) |
| F-05 | High | Court Authority had no sharing requirement | **Resolved by Q-03** (RESTRICTED_VIEWER + expiring per-document grants) |
| F-06 | Medium | The plan lists "Configure Redis" | Q-23 (AD-16 confirms no queue is needed for grant expiry) |
| F-07 | Medium | Case categories, priorities and reference format undefined | Q-12, Q-13 |
| F-08 | High | NFR-SEC-002 versus "key management is V2" | **Resolved by Q-05** (Option C in production) |
| F-09 | Medium | NFR-PERF-004 workload undefined | Q-29 |
| F-10 | Low | "Acceptance result" column can only be filled during implementation | Phases 5–14 |
| F-11 | Medium | Deletion attempts auditable but no deletion capability defined | Q-21 |
| **F-12** | **High** | DOC-006, SCOPE and the PRD name **"MinIO"** as the object store. Q-06 Option D rules out the MinIO community image, and the selected provider may not be MinIO | **Q-33**: the product owner to approve amending the wording to "S3-compatible object storage". Not edited without approval |

## 6. Security review findings

| ID | Severity | Finding | Status |
|---|---|---|---|
| S-01 | Blocker → closed | Encryption at rest had no approved mechanism | **Resolved (Q-05).** Residual risk: volume encryption does not protect against a compromised running host, and there is no centralized key management. Documented in DOCUMENT_STORAGE_DESIGN §10; claim wording restricted |
| S-02 | **Blocker** | The MinIO community image is unmaintained | **Direction resolved (Q-06 Option D); provider not yet selected.** Selection by the evaluation spike (DOCUMENT_STORAGE_DESIGN §13.4) |
| S-03 | High | Access tokens remain valid ≤ 5 min after logout or compromise | Accepted risk, pending sign-off |
| S-04 | High | Without ClamAV, macro-bearing DOC files reach users | **Resolved:** Q-08/Q-34 approved; scanning required outside local dev; macro documents flagged, never previewed (verified) |
| S-05 | High | *(New, 2026-12-04)* ClamAV 1.4.7 silently skips oversized ZIP members and answers OK | **Mitigated:** measured archive limits before scanning (INFRASTRUCTURE_VERIFICATION §3.3); a regression marker test watches the upstream behaviour |
| S-06 | Medium | *(New, 2026-12-04)* `abhilekh_app` could connect to the `postgres` maintenance database (PUBLIC default) | **Resolved:** CONNECT revoked from PUBLIC on `postgres`/`template1` (T-DB-10) |
| S-05 | High | Audit and evidence are not protected from privileged operators (DB superuser, governance bypass) | Documented honestly (Q-18; V2 tamper evidence) |
| S-06 | Medium | Failed Keycloak logins not in `audit_events` | Q-11 |
| S-07 | Medium | In-memory rate limiting needs a single backend instance | Accepted for V1 (AD-11). AD-16 is safe across instances (`SKIP LOCKED`) |
| S-08 | Medium | Department Admins see case metadata | **Accepted by Q-01** (metadata only, no content) |
| S-09 | Low | Inline PDF preview needs PDF.js with scripting off | Frontend design item |
| S-10 | Low | Swagger exposure in production | Disabled or protected (BE §15) |
| **S-11** | Medium | Expiry audit events lag up to one sweep interval (default 300 s) | Access is enforced at request time (`expires_at > now()`), so the lag affects only when the audit record appears, never access. Accepted |
| **S-12** | Medium | Court sharing cannot start after a case is CLOSED (consequence of Q-32) | Needs confirmation (Q-32) |
| **S-13** | Low | A candidate provider's Object Lock or policy semantics may differ from AWS S3 | Mitigated by the T-STORE conformance suite, kept in CI |

## 7. Database design review findings

| ID | Severity | Finding | Status |
|---|---|---|---|
| D-01 | High | Integrity features beyond what Prisma's schema expresses (partial indexes with `NULLS NOT DISTINCT`, CHECKs, deferred FK, triggers, column grants) | **Spike done (Q-28):** all preserved, except that an *undeclared* plain-column unique index is dropped. Rule: declare it with `@@unique(map:)`. Column-withheld defaults replaced by a trigger (DATABASE_DESIGN §6) |
| D-02 | Medium | `audit_events` volume unknown | BRIN + keyset now; partition later |
| D-03 | Medium | Department membership history only in audit | Accepted |
| D-04 | Low | Case row lock serializes uploads within one case | Accepted |
| D-05 | Low | UUID v4 index locality | Accepted |
| D-06 | Low | "Exactly one lead" partly app-enforced | T-CASE-07 |
| **D-07** | Low | `document_access_grants` now has two terminal states (revoked, expiry recorded), kept mutually exclusive by CHECK; re-grant depends on the creating transaction recording the old expiry first | Covered by T-GRANT-07, T-GRANT-08 |

Entity relationships were rechecked after the grant-table changes. Every FK uses RESTRICT, there are no cascades, audit has no FKs, and no table stores binaries.

## 8. Decision register

### 8.1 Resolved (product owner, 2026-12-03)

| ID | Decision | Recorded in |
|---|---|---|
| Q-01 | Matrices approved with clarifications: SUPER_ADMIN has no case access; DEPARTMENT_ADMIN sees metadata and manages, with no preview or download unless a member; only INVESTIGATING_OFFICER creates cases and **always** becomes lead; CONTRIBUTOR uploads and versions only own documents; REVIEWER reads, previews and downloads only | AZ §6, §7.1; API §7; TS T-CASE-01/01b, T-AUTHZ-17/18/26 |
| Q-02 | Individual cross-department pairings only (FORENSIC_EXPERT→CONTRIBUTOR, PROSECUTOR→REVIEWER, COURT_AUTHORITY→RESTRICTED_VIEWER), re-validated on every access | AZ §6.3; TS T-AUTHZ-22/24 |
| Q-03 | RESTRICTED_VIEWER + per-document grants naming one individual and one document; expiry mandatory; authorized investigators can revoke; creation, expiry and revocation audited; unshared documents and their metadata invisible to court users | AZ §7.1; DB §4.16; API §12; AS §2.2; TS T-GRANT, T-AUTHZ-09/25 |
| Q-04 | State machine approved; archive only CLOSED; reopen by owning-department DEPARTMENT_ADMIN with mandatory reason → UNDER_INVESTIGATION, audited; CLOSED/archived read-only with members keeping view and download; ARCHIVED stays a flag | AZ §7.2, §8; API §7, §8; TS T-CASE-11/13/14 |
| Q-05 | Option C in production, A in development, B in V2; limitations documented; no claim of centralized key management in V1 | ST §10; AS §5; INF |
| Q-06 (direction) | Option D preferred; no unmaintained MinIO community image in production; no self-built MinIO; commercial AIStor may be evaluated; S3 abstraction kept; AGPLv3 only after licence review | ST §13; SA AD-05; INF |

### 8.1a Resolved (product owner, 2026-12-05, Phase 5 review)

| ID | Decision | Recorded in |
|---|---|---|
| Q-16 | Initial credential setup:<ul><li>**Development:** an administrator sets a temporary password, and the user must change it at first sign-in (`UPDATE_PASSWORD`).</li><li>**Production:** a secure, expiring Keycloak password-setup email ("execute actions", `UPDATE_PASSWORD`). This depends on SMTP configuration.</li></ul>ABHILEKH never stores or sees passwords | AZ §3; `backend/README.md` (users CLI); PROJECT_STATUS §8 (BL-P5-12) |
| Q-27 | Keycloak self-service:<ul><li>Users may manage their **own passwords and one-time codes (OTP)**.</li><li>**Names and email addresses are administrator-managed**; usernames cannot be edited.</li></ul>Implemented in the realm user profile (`infra/keycloak/user-profile.json`) | AZ §2.1; `infra/README.md` |

### 8.1b Resolved (product owner, 2026-12-06 and 2026-12-07, Phase 6 design; recorded in M0)

Full wording, effects and the remaining decisions: [PHASE_6_FINAL_DESIGN_PROPOSAL.md](PHASE_6_FINAL_DESIGN_PROPOSAL.md) §0–§0e and §14.

| ID | Decision | Recorded in |
|---|---|---|
| **Q-15** | **Only users holding the platform-level `AUDITOR` role may read audit records. Super Admins and Department Admins get no automatic audit-reading permission.** The audit-reading API is Phase 9; Phase 6 defines the role and `audit:read`. Clarification (2026-12-07): BL-P5-01 may read audit records internally for identity re-sync, granting no user audit reading | AZ §5, §6.1, §12; AS §2.6, §2.6a; API §14; TRACEABILITY AUD-008 |
| **Q-17 / D-4** | Multiple simultaneous ACTIVE department memberships per user are allowed; a role in one department never grants anything in another | AZ §5, §2.4; DB §4.5 |
| D-1, D-2b, D-3, D-5, D-5a, D-6, D-8, D-8a, D-10, D-11, D-13 (with conditions), D-14, D-15, D-16, D-17, D-18, D-19 (scope condition), D-20 | Phase 6 administrative matrix and its amendments, department and membership model, history table, deactivation cascade, primary department | AZ §3, §6; DB §4.2–§4.7, §4.5a; API §3, §4, §6 |
| D-7 (D-7a, D-7b, D-7c), D-12, D-12a, D-12b, P-14 | CLI-only Super Admin bootstrap; Phase 5 backlog allocation; `sid` required; retry identity matching; DA account-wide actions | AZ §2.3, §3, §6.4; BE §9; API §1.2, §4 |
| R-1…R-12, R-11a | Remaining Phase 6 design rules (scope, P-12, P-13, P-15, department deactivation effects, permission catalogue, anti-escalation rules 1–4, 8, 9, 15) | AZ §6.1, §6.2, §6.5; AS §2.8 |
| D-9 | MFA synchronisation **deferred** to the separate security milestone SEC-MFA | AZ §2.1; TRACEABILITY AUTH-009 |
| D-21, R-13 | **Deferred:** PENDING_PROVISIONING users can't be deactivated, and their memberships and roles can't be ended or revoked (409 `NOT_ACTIVE`) | AZ §6.2 rule 14; API §4, §6 |
| M0b | Final schema and migration design, revision 2, with guards G-1…G-3 | DB status, §4.4–§4.7, §5 |
| Test isolation | Option B isolated test stack, design revision 2 | TS §2; PHASE_6_TEST_ISOLATION_DESIGN.md |
| **C13-12** | **Phase 6 implementation plan approved (2026-12-07)**, with boundaries: milestones M0–M8 in order with a review stop after each and at the M1 Part A/B boundary; isolated test environment only; no development-database change without separate approval; no deletion of data or volumes; approval before each test-stack start, reset or stop; no commit or push without explicit approval | Proposal §0e, §12 |
| **B-06** | **Accepted deviation:** `node:test` remains the backend test runner; Supertest allowed under it; no Jest migration in Phase 6 | TS header; BE header |

### 8.1c Resolved (product owner, 2026-12-10, Phase 8 M0)

Full wording and the milestone plan: [PHASE_8_M0_READINESS.md](../PHASE_8_M0_READINESS.md) §4–§5. The Phase 8 M1–M7 plan is approved; **each milestone still needs its own detailed scope review before it starts and explicit acceptance after it ends.**

| ID | Decision | Recorded in |
|---|---|---|
| **Q-06 (selection) / P8 D-1** | Phase 8 is developed and tested on the provisional **SeaweedFS 4.56** development store through the provider-neutral `EvidenceStore`. **The production provider remains undecided**, and conditions C-1…C-7 stay open | ST §13.5; PHASE_8_M0 §4 |
| **Q-07 / D-2** | Formats PDF, JPEG, PNG, DOCX, DOC; `UPLOAD_MAX_BYTES` 100 MiB; minimum 1 byte; DOC accepted, attachment only; DOCX containing `vbaProject.bin` rejected (415) | ST §2–§3 |
| **Q-09 / D-3** | Inline preview only for PDF, JPEG, PNG; DOC/DOCX attachment only; macro-flagged files never inline | ST §9; API §11 |
| **Q-14 / D-4** | Duplicate SHA-256 in the same case: warn (`duplicateWarnings`, audit `duplicateOf`), never block | ST §7; API §9 |
| **Q-21 / D-5** | No document or version deletion in V1; `DELETE /documents/{id}` → 405 `DOCUMENT_DELETION_NOT_PERMITTED`, audited `document.delete_attempt` | DB §4.14; API §9 |
| **Q-30, Q-31, Q-35 / D-6** | LEAD creates court grants; LEAD and INVESTIGATOR revoke. `expiresAt` required, ≥ now + 1 h and ≤ now + `GRANT_MAX_DAYS` (90). Renewal is a new grant (no extension endpoint). A grant covers the whole document, all versions including later ones | AZ §7.1; DB §4.16; API §12 |
| **Q-18 / D-7** | **Development only:** keep the provisioned GOVERNANCE default retention of 1 day. **Production retention period remains undecided** (records policy) | ST §5 |
| **D-8** | Real object-store and ClamAV tests use the running **development** object store and ClamAV (Option A), with conditions: (1) a dedicated test-only object key prefix; (2) synthetic test files only; (3) never real investigation documents; (4) test-created object identifiers recorded; (5) Object Lock and all storage permissions preserved; no retention bypass or weakened security to clean up test objects. Fast e2e suites keep the existing stubs | PHASE_8_M0 §4 |
| **D-9** | New libraries `busboy`, `file-type`, `@nestjs/schedule` approved, **provided** exact pinned versions, Node.js compatibility, ESM/CommonJS compatibility and dependency constraints are verified before installation | PHASE_8_M0 §4 |
| **D-10** | No integrity-verification API or new audit action in V1 (re-hash verification is V2; tests re-hash). The operator reconciliation script (ST §8) is deferred to Phase 10; commit failures after promotion are logged `ORPHAN_EVIDENCE_OBJECT` and audited FAILURE | ST §7–§8 |
| **D-11** | `429 UPLOAD_CONCURRENCY_LIMIT`: at most **4 concurrent uploads per process** and **2 per user**. These are **process-local** limits (not shared between instances) | API §9; BE config `UPLOAD_*` |
| **D-12** | Phase 7 has its own commit before Phase 8 implementation begins. **Satisfied:** commit `069a037` (2026-12-09) | PROJECT_STATUS |

**Phase 8 M1 schema decisions (2026-12-10; [PHASE_8_M1_SCHEMA_DESIGN.md](PHASE_8_M1_SCHEMA_DESIGN.md) §11).** These are answered, and **the revised M1 design (revision 2) was approved on 2026-12-10** with two implementation conditions, then implemented on the isolated test databases ([PHASE_8_M1_REPORT.md](../PHASE_8_M1_REPORT.md)); the original wording follows:

| ID | Decision | Recorded in |
|---|---|---|
| **M1-D1** | Add `document_versions.macro_present` (macro-flagged files are never previewed, D-3) | M1 design §2.3 |
| **M1-D2** | `document_versions.storage_object_version_id` is NOT NULL (reads are pinned to it) | M1 design §2.3 |
| **M1-D3 (modified)** | Manual grant revocation **remains possible while the owning department is INACTIVE**, for an otherwise authorized actor; it is not blocked by department inactivity alone. Authorization (LEAD or INVESTIGATOR, Q-30) and audit stay mandatory. Expiry continues independently. M6 consequence: `DocumentPolicy` exempts `document.grant:revoke` from the C-9 / U-1 read-only rule | M1 design §4 GD-6, §11 |
| **M1-D4 (with clarification)** | The database enforces the allowed format **metadata** (extension and detected MIME pair). File signature, structure and content validation remain the ingestion service's responsibility | M1 design §2.3 |
| **M1-D5** | Seed 9 document categories. Only OTHER is a system category and can never be deactivated. References to inactive categories on existing documents are preserved | M1 design §2.1 |
| **M1-D6** | GD-9: a removed RESTRICTED_VIEWER may not keep an open grant at commit | M1 design §4 |
| **M1-D7** | Case history gets the 5 designed `DOCUMENT_*` events. Grant, preview and download activity stays in the audit trail only | M1 design §2.5 |

**Not decided by these answers:** Q-33 (MinIO wording; Phase 8 reads "MinIO" in the plan as "the S3-compatible object store", PHASE_8_M0 §3 X-1), Q-26, Q-25, the production provider and production retention.

### 8.2 Open

**Blocker** = must be decided before the affected phase starts.

| ID | Severity | Question | Proposed answer | Blocks |
|---|---|---|---|---|
| Q-06 (selection) | **Blocker for Phase 8 only** | Which S3-compatible provider? | **Resolved 2026-12-10 (§8.1c, Phase 8 D-1: development on provisional SeaweedFS; **production provider still open**).** **Evaluation done (2026-12-04).** **Recommend SeaweedFS 4.56** with conditions C-1…C-7; RustFS 1.0.7 as the alternative (OBJECT_STORE_EVALUATION.md). Awaiting approval | P8, production |
| **Q-33** | **High** | Amend "MinIO" in DOC-006, SCOPE and the PRD to "S3-compatible object storage" | Approve the wording change as a separate docs commit; no requirement meaning changes otherwise | Requirement consistency; before P8 acceptance |
| Q-26 | **High** (raised from Medium) | Production deployment target, TLS topology **and data-residency rules** | Single host or VM with Compose behind a TLS reverse proxy. Data residency now decides whether managed S3 is a candidate for Q-06 | Q-06 shortlist, P14 |
| Q-07 | High | Maximum upload size; accept `.doc`? | **Resolved 2026-12-10 (§8.1c, Phase 8 D-2).** 100 MiB; accept DOC, attachment only | P8 |
| Q-08 | High | Include ClamAV scanning? | **Approved and implemented**: required in CI, staging and production; fail closed; macro flagging; freshness thresholds | — |
| Q-09 | High | Preview scope | **Resolved 2026-12-10 (§8.1c, Phase 8 D-3).** PDF, JPEG, PNG inline only | P8 |
| Q-10 | High | Frontend token handling | Next.js BFF, tokens server-side | Frontend |
| Q-18 | High | Object Lock mode and retention | **Resolved 2026-12-10 (§8.1c, Phase 8 D-7: **development only**; production retention open).** GOVERNANCE; retention by records policy | P3 |
| **Q-30** | Medium | Who may revoke court grants ("authorized investigators")? | **Resolved 2026-12-10 (§8.1c, Phase 8 D-6).** LEAD_INVESTIGATOR and INVESTIGATOR revoke; only LEAD creates | P8 |
| **Q-31** | Medium | Maximum grant duration and renewal | **Resolved 2026-12-10 (§8.1c, Phase 8 D-6).** ≤ 90 days (`GRANT_MAX_DAYS`), minimum lead time 1 h; renewal = new grant after the old one ends; no extension endpoint | P8 |
| **Q-32** | Medium | Closed/archived cases: allow access-reducing actions (remove member, revoke grant) and block access-expanding ones (add member, create grant)? | Yes. Consequence: court sharing must happen before closure, or the case is reopened (S-12) | P7, P8 |
| **Q-34** | Medium | Accept ClamAV under GPLv2 (separate process, no linking)? | **Approved**; licence texts preserved, record in THIRD_PARTY_LICENSES.md; ⚖ distribution and definition terms flagged for legal review before release | Release |
| **Q-35** | Medium | Grant scope: whole document (all versions, including new ones) or pinned to one version? | **Resolved 2026-12-10 (§8.1c, Phase 8 D-6).** Whole document | P8 |
| Q-11 | Medium | Authentication audit approach | As proposed | P5 |
| Q-12 | Medium | Case reference format | `<DEPTCODE>-<YYYY>-<NNNNNN>` | P7 |
| Q-13 | Medium | Case categories and priorities | Product owner to provide list | P7 seed |
| Q-14 | Medium | Duplicate files | **Resolved 2026-12-10 (§8.1c, Phase 8 D-4).** Warn, same-case | P8 |
| Q-21 | Medium | Document deletion | **Resolved 2026-12-10 (§8.1c, Phase 8 D-5).** None in V1 | P8 |
| Q-23 | Medium | No Redis/BullMQ in V1 | Confirm | P3 |
| Q-25 | Medium | Backup RPO/RTO | Set by operations | P10 |
| Q-28 | Medium | Prisma version and drift spike | **Approved and done**: Prisma 7.10.1, owner and app roles, shadow and test DBs, T-DB suite | — |
| Q-29 | Medium | Performance workload | Product owner to define | P10 |
| Q-19 | Low | Display per-case document number | Yes | — |
| Q-20 | Low | Case deadline field | Exclude | — |
| Q-22 | Low | Rename `prd.md`; update plan paths | Yes, separate commit | — |
| Q-24 | Low | Audit writer and authorization core built earlier | Approve (§10) | — |

## 9. Assumptions requiring approval

Each is labelled [ASSUMPTION] where it appears:

- Business timezone `Asia/Kolkata` (case reference year).
- Token lifetimes: access 5 min, SSO idle 30 min, max 10 h.
- Brute-force lockout after 5 failures.
- Keycloak event retention 90 days.
- MFA mandatory for SUPER_ADMIN, DEPARTMENT_ADMIN and AUDITOR (implementation deferred to the separate security milestone SEC-MFA, D-9; until then sign-in is password-only, including for the initial Super Admin).
- Rate-limit values (AUDIT_AND_SECURITY_DESIGN §9).
- Upload request timeout 15 min; concurrency limits 2 per user and 8 globally.
- Audit query window ≤ 93 days per request.
- DB connection pool 10.
- `designation` and `service_number` as user profile fields (AUTH-008).
- Resource limits for the 16 GB dev machine (about 3 GiB without ClamAV, about 5 GiB with it; the object-store share depends on the selected provider).
- **New:** grant-expiry sweep interval 300 s (`GRANT_EXPIRY_SWEEP_SECONDS`), batch size 100.
- **New:** grant minimum lead time 1 h; maximum 90 days (Q-31).
- **New:** `@nestjs/schedule` for the in-process sweep; no external scheduler.
- **New:** development data is **synthetic only**; real case data never enters development environments, because development encryption (Q-05 Option A) uses a static key and offers no real protection.

## 10. Recommended implementation sequence

| Step | Plan phase | Work | Gate |
|---|---|---|---|
| 0 | — | Product owner approves this revised design and answers Q-30…Q-35 and Q-26 | **This review** |
| 1 | — | **Object-store evaluation spike** (needs explicit approval; runs candidate containers locally): desk review → shortlist → T-STORE-01…12 → `OBJECT_STORE_EVALUATION.md` → recommendation | Product owner selects provider → **Q-06 closed** |
| 2 | P3 | Compose (postgres + roles init, keycloak + realm import, selected object store + init, optional clamav), `.env.example`, health checks | All services healthy; T-STORE suite green in CI |
| 3 | P2/P3 | Prisma spike (Q-28), then schema + baseline migration, SQL hardening, reference seed, T-DB-01…05 | Grants and triggers proven |
| 4 | P4 | Nest foundation incl. audit writer, transaction runner, `@nestjs/schedule` wiring | Foundation tests green |
| 5 | P5 | Auth: JWT guard, actor resolver, `/me`, logout, Keycloak admin adapter, provisioning saga | T-AUTH green |
| 6 | P6 | Authorization core, departments, memberships, roles, categories | T-AUTHZ admin + T-DEPT green |
| 7 | P7 | Cases: creator-is-lead, members with approved pairings, lifecycle incl. Q-32 gating | T-CASE + case T-AUTHZ green |
| 8 | P8 | Documents: storage adapter, upload/version pipeline, streaming, grants + expiry sweep, reconciliation | T-DOC, T-GRANT, T-FAIL-01…05 green |
| 9 | P9 | Audit query API, access history, log-redaction tests | T-AUD green |
| 10 | P10 | Negative sweep, failure suite, performance (after Q-29), restore drill, security scans | All MUST backend tests green |
| 11 | P11–P14 | Frontend → E2E → release (production volume encryption verified on the release checklist) | Per plan |

**Optional partial start (only if the product owner wants it):** steps 3–7 do not touch the object store and could proceed in parallel with step 1, provided the Compose stack initially runs without the object-store service. This report does **not** recommend starting them until the revised design is approved; the choice is the product owner's.

## 11. Consistency check (revision 2)

| Check | Result |
|---|---|
| "MinIO" remaining in design docs | Only in historical or decision context: AD-05 (excluded image), ST §13 (excluded candidates), INF (not used), TRACEABILITY DOC-006 and gap 6 (Q-33). No component, service, variable or test refers to MinIO |
| Q-03 "if accepted" / "optional expiry" wording | Removed everywhere; expiry mandatory in AZ, DB, API, BE, TS |
| `leadUserId` | API §7 rejects it in the create body (400); it remains only as a list filter for the lead; TS T-CASE-01b; AZ §7.1 states creator-is-lead; BE §9 transaction updated |
| Grant permissions | `document.grant:create` / `:revoke` / `:read` consistent across AZ §7.1, API §12, TS T-GRANT-04/05 |
| Grant error codes | `EXPIRY_REQUIRED` (400), `EXPIRY_OUT_OF_RANGE`, `GRANTEE_NOT_RESTRICTED_VIEWER` (422), `GRANT_ALREADY_ACTIVE`, `GRANT_ALREADY_REVOKED`, `GRANT_ALREADY_EXPIRED` (409) aligned between API §12, BE §9 and TS |
| Grant audit actions | `document.grant_create`, `document.grant_revoke`, `document.grant_expired` (SYSTEM) aligned between AS §2.2, BE §9, API §12, TS |
| Closed-case gating (Q-32) | AZ §7.2, API §7/§8/§12, BE §9, TS T-CASE-13 consistent |
| Encryption claim wording | Identical in ST §10 and AS §5; no doc claims centralized key management in V1 |
| Audit immutability claim | Unchanged: "not cryptographically tamper-evident or immutable" (AS header) |
| New Q-IDs | Q-30…Q-35 defined here; referenced consistently in AZ, API, DB, BE, INF, TS, TRACEABILITY |
| Requirement docs edited | None (PRD, SCOPE, REQUIREMENTS unchanged; Q-33 pending) |

## 12. Readiness status

| Area | Status |
|---|---|
| Architecture | ✅ Ready, pending approval of revision 2 |
| Database model | ✅ Ready, pending approval; Q-28 spike **done**; Q-35 may change one CHECK/column if "pinned version" is chosen |
| Backend design | ✅ Ready, pending approval |
| API contract | ✅ Ready, pending approval (64 endpoints) |
| Authorization | ✅ **Approved** (Q-01…Q-04); Q-30, Q-32, Q-35 confirm interpretations |
| Storage and integrity | ⚠️ Evaluated; **Q-06 approval pending** (SeaweedFS recommended); Q-18 retention open |
| Security | ✅ Q-05, Q-08, Q-34 resolved; S-05/S-06 mitigated; ⚖ ClamAV legal review before release |
| Infrastructure | ✅ **Implemented and verified (revision 3)**; provider final after Q-06 approval; production items deferred (Q-25, Q-26) |
| Testing strategy | ✅ Ready, pending approval; T-STORE suite defines the provider acceptance bar |
| Requirement wording | ⚠️ Q-33 (High) — DOC-006 names MinIO |

**Overall: NOT READY** (as of revision 3; see the Phase 8 update below).

- **Update 2026-12-10 (Phase 8, M0):** Q-07, Q-09, Q-14, Q-21, Q-30, Q-31, Q-35, and Q-06/Q-18 for development only, are resolved (§8.1c). The Phase 8 M1–M7 plan is approved milestone by milestone. **Phase 8 is ready to start M1** after its detailed scope review. Still open: the production provider (Q-06), production retention (Q-18), Q-33, Q-26, Q-25.

- **Remaining blocker:** the **Q-06 provider approval**, which affects Phase 8 only. The evaluation is complete (revision 3).
- **High items to settle before the phases they affect:** Q-33, Q-26, Q-07, Q-08, Q-09, Q-16, Q-18 (and Q-10 before the frontend). (Q-15 resolved 2026-12-06, §8.1b.)
- **Update 2026-12-07 (Phase 6, M0):** Q-15 and Q-17 are resolved (§8.1b), and the Phase 6 implementation plan (C13-12) is approved. Phase 6 proceeds one milestone at a time; Q-06 still affects Phase 8 only.
- **Medium items from the approved decisions:** Q-30, Q-31, Q-32, Q-34, Q-35. Each has a proposed answer that the design already implements; a different answer needs only local edits.

Implementation begins only after the product owner approves this revised design and Q-06 is closed (or the partial start in §10 is explicitly approved).
