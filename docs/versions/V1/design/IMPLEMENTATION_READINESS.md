# ABHILEKH V1 — Implementation Readiness Report

**Date:** 2026-12-03
**Scope:** V1 — Case and Document Management only
**Verdict:** ❌ **NOT READY FOR IMPLEMENTATION.** Six Blocker decisions are unresolved (§8). The design is complete enough that, once those decisions are made, implementation can start without further architectural work beyond the small updates each answer requires.

---

## 1. Final architecture summary

ABHILEKH V1 is a **NestJS modular monolith** behind a **Next.js BFF**:

- **Keycloak (OIDC, Authorization Code + PKCE)** authenticates users. The backend is a pure resource server. It validates access tokens on every request, maps the token `sub` to an application user, and **re-resolves that user's status, roles and memberships from PostgreSQL on every request**. Keycloak roles are never trusted for authorization.
- **Authorization is layered and deny-by-default:**
  1. authentication;
  2. a role capability (platform- or department-scoped);
  3. department scope;
  4. case membership with a case role;
  5. case and document state;
  6. a per-document grant (for court users).

  No role grants blanket case access. Admin and auditor roles grant **no** document content access.
- **Document bytes live in MinIO, metadata in PostgreSQL.** Uploads stream through the backend into a self-cleaning **staging** bucket, where they are validated and optionally scanned. They are then server-side-copied into a versioned, Object-Lock-protected **evidence** bucket. Metadata is committed last, in one short transaction. The application has **no delete permission** on evidence, and every version is a new immutable object and an immutable DB row with its SHA-256.
- **Audit** goes to an append-only PostgreSQL table. It is written in the same transaction as each change, and fail-closed for document content access. It is protected by grants and triggers, but **not described as immutable** (tamper evidence is V2).
- **No Redis, BullMQ, AI, blockchain or collaboration components** in V1.

## 2. Final technology decisions (proposed)

| Concern | Decision | Status |
|---|---|---|
| Architecture | Modular monolith (AD-01) | Approved direction |
| Backend | Node.js 24 LTS, NestJS 11, TypeScript strict, Express | Approved direction; versions pinned at Phase 4 |
| ORM | Prisma; major version confirmed by spike (Q-28) | Approved direction |
| Database | PostgreSQL 17 (≥ 15 required) | Approved direction; patch pinned at Phase 3 |
| Identity | Keycloak 26.x, OIDC Auth Code + PKCE, BFF (Q-10) | Approved direction; BFF pending |
| Object storage | MinIO via the S3 API (AWS SDK v3) | **Distribution and licensing unresolved (Q-06)** |
| Malware scanning | ClamAV, synchronous, optional profile | Pending (Q-08) |
| Cache and queues | None in V1 | Pending confirmation (Q-23) |
| Validation, config, logging | class-validator, zod, pino | Libraries only |
| Upload parsing | busboy (streaming) | Library only |
| Token validation | `jose` | Library only |
| File type detection | `file-type` + custom ZIP/CFB checks | Library only |
| Testing | Jest, Supertest | Approved |
| Containers | Docker, Docker Compose, pinned tags + digests | Approved direction |

## 3. Document inventory

| Document | Path | Status |
|---|---|---|
| System architecture | `docs/versions/V1/design/SYSTEM_ARCHITECTURE.md` | Proposed |
| Database design | `docs/versions/V1/design/DATABASE_DESIGN.md` | Proposed |
| Backend design | `docs/versions/V1/design/BACKEND_DESIGN.md` | Proposed |
| API design | `docs/versions/V1/design/API_DESIGN.md` | Proposed |
| Authorization design | `docs/versions/V1/design/AUTHORIZATION_DESIGN.md` | Proposed — matrix needs approval |
| Document storage design | `docs/versions/V1/design/DOCUMENT_STORAGE_DESIGN.md` | Proposed |
| Audit and security design | `docs/versions/V1/design/AUDIT_AND_SECURITY_DESIGN.md` | Proposed |
| Infrastructure design | `docs/versions/V1/design/INFRASTRUCTURE_DESIGN.md` | Proposed |
| Testing strategy | `docs/versions/V1/design/TESTING_STRATEGY.md` | Proposed |
| Traceability matrix | `docs/versions/V1/design/TRACEABILITY_MATRIX.md` | Proposed |
| This report | `docs/versions/V1/design/IMPLEMENTATION_READINESS.md` | — |

**Existing documents were not modified.** No code, Prisma schema, migration, package, container or service was created.

## 4. Requirement coverage

| Metric | Result |
|---|---|
| V1 requirement IDs in REQUIREMENTS.md | 99 |
| IDs with an identified design location | **99 / 99** |
| IDs with planned backend tests | **95 / 99** (NFR-UX-002 partial) |
| IDs without backend tests | NFR-PERF-004 (needs workload, Q-29); NFR-UX-001, -003, -004 (frontend phases) |
| IDs whose design depends on an unresolved Blocker | NFR-SEC-002 (Q-05); the authorization-matrix-dependent IDs RBAC-003…005, CASE-010, CASE-015, DOC-010…014 (Q-01…Q-04) |

## 5. Findings in the existing source documentation

| ID | Severity | Finding | Proposed resolution |
|---|---|---|---|
| F-01 | Low | The PRD is tracked as `docs/product/prd.md`, but PRD §13, the user brief and the plan refer to `docs/product/PRD.md`. Windows hides the difference; Linux CI and links will break | Rename with `git mv` after approval (Q-22) |
| F-02 | Low | IMPLEMENTATION_PLAN §2 places architecture docs in `docs/architecture/` (SYSTEM_ARCHITECTURE, DATABASE_SCHEMA, ER_DIAGRAM, API_DESIGN) and security in `docs/security/`, and lists `TECH_STACK.md`. This task specified `docs/versions/V1/design/`. CLAUDE.md, AGENTS.md and README.md (listed in the plan) do not exist | Treat `design/` as authoritative for V1 and update the plan's structure section after approval (Q-22). Technology decisions live in §2 here and SYSTEM_ARCHITECTURE §3 rather than a separate TECH_STACK.md |
| F-03 | Medium | PRD Module 1 (V1) includes "assign participating departments", deadlines, case type and case notes. SCOPE (the V1 authority) does not list them | SCOPE governs. Excluded; see Q-02 and Q-20 |
| F-04 | Medium | PRD Module 2 lists audio and video, multiple and resumable uploads, and malware scanning. SCOPE limits formats to PDF/DOC/DOCX/JPEG/PNG; REQUIREMENTS makes scanning a SHOULD | SCOPE governs (Q-07, Q-08) |
| F-05 | High | The Court Authority role ("access to explicitly shared records") has no corresponding sharing requirement in V1 | Q-03 |
| F-06 | Medium | IMPLEMENTATION_PLAN Phase 3 lists "Configure Redis", but no V1 requirement needs it | Q-23 |
| F-07 | Medium | Case categories, priority values and case-reference format are not defined anywhere | Q-12, Q-13 |
| F-08 | High | NFR-SEC-002 (encryption at rest, MUST) conflicts with "Advanced encryption and key management" being V2 scope; no V1 mechanism is defined | Q-05 |
| F-09 | Medium | NFR-PERF-004 references an "agreed V1 test workload" that is not defined | Q-29 |
| F-10 | Low | REQUIREMENTS §11 requires an "acceptance result" per requirement; this can only be filled in during implementation | Column added to the matrix during Phases 5–14 |
| F-11 | Medium | The PRD lists "document deletion attempts" as auditable, but no requirement defines a deletion capability or retention rules | No deletion in V1; attempts audited (Q-21) |

## 6. Security review findings (design self-review)

| ID | Severity | Finding | Status |
|---|---|---|---|
| S-01 | Blocker | Encryption at rest has no approved mechanism | Open (Q-05) |
| S-02 | Blocker | The MinIO community distribution may no longer receive published images or security updates (status must be verified) | Open (Q-06) |
| S-03 | High | Access tokens remain valid ≤ 5 min after logout or compromise; mitigated by re-resolving the user each request and by the `sid` denylist. A token stolen before logout still lives ≤ 5 min | Accepted risk, pending sign-off |
| S-04 | High | Without ClamAV (Q-08), uploaded DOC files with macros reach users as downloads | Open; recommend `SCAN_MODE=required` |
| S-05 | High | Audit and evidence are protected from the application but not from privileged operators (DB superuser, MinIO governance bypass). This must not be overstated | Documented honestly; COMPLIANCE mode and V2 tamper evidence are options (Q-18) |
| S-06 | Medium | Failed Keycloak logins are not in `audit_events` (Keycloak event store only) | Q-11 |
| S-07 | Medium | In-memory rate limiting only works with a single backend instance | Accepted for V1 (AD-11) |
| S-08 | Medium | Department Admins can see case metadata (titles may be sensitive) | Q-01 |
| S-09 | Low | Inline PDF preview relies on browser PDF handling plus a CSP sandbox; the frontend must use PDF.js with scripting off | Frontend design item |
| S-10 | Low | Swagger exposure in production | Disabled or protected (BE §15) |

No design-level issue was found in: token validation, the deny-by-default mechanism, IDOR handling, storage key construction, the absence of presigned URLs, the DB role separation, or secret handling.

## 7. Database design review findings

| ID | Severity | Finding | Status |
|---|---|---|---|
| D-01 | High | Several integrity features (partial unique indexes, CHECKs, deferred FK, triggers, column grants) are outside what Prisma's schema expresses. Migration drift handling must be proven before the first real migration | Spike (Q-28) at the start of Phase 2/3 |
| D-02 | Medium | `audit_events` will be the largest table, and no volume estimate exists; partitioning is deferred | BRIN + keyset now; partition when volume is known |
| D-03 | Medium | `department_memberships` keeps one row per user–department pair; its history lives only in `audit_events` | Accepted trade-off (DB §4.5) |
| D-04 | Low | `cases.document_counter` row lock serializes uploads within one case (milliseconds) | Accepted |
| D-05 | Low | UUID v4 keys have poorer index locality than UUID v7 | Accepted at V1 scale; PostgreSQL 18 `uuidv7()` is a later option |
| D-06 | Low | "Exactly one lead" is enforced partly by the application (the DB enforces at most one) | Covered by tests T-CASE-07 |

Entity relationships were checked:

- Every FK uses RESTRICT.
- No cascading delete exists.
- The circular `documents` ↔ `document_versions` relation is resolved by the deferred composite FK.
- Department roles require a membership (composite FK).
- Audit has deliberately no FKs.
- No table stores document binaries.

## 8. Unresolved questions (decision register)

**Blocker** = must be decided before the affected phase starts. Answering Q-01…Q-06 unblocks implementation.

| ID | Severity | Question | Proposed answer | Blocks |
|---|---|---|---|---|
| Q-01 | **Blocker** | Approve the permission matrices (AUTHORIZATION_DESIGN §6.1, §7.1). Specifically: should Super Admins be denied case and document access? Should Department Admins see case metadata only, manage assignments and reopen? Should only Investigating Officers create cases (creator becomes lead)? Should Contributors version only their own documents? Should Reviewers be able to download? | As proposed | P6–P8 |
| Q-02 | **Blocker** | Can users from other departments join a case? | Yes, per person, only as Forensic Expert (CONTRIBUTOR), Prosecutor (REVIEWER) or Court Authority (RESTRICTED_VIEWER). No department-wide participation in V1 | P7 |
| Q-03 | **Blocker** | How does Court Authority get "explicitly shared" access in V1? | `RESTRICTED_VIEWER` case role + per-document `document_access_grants` (with optional expiry). Alternative: defer Court Authority functionality to a later release | P2 schema, P7, P8 |
| Q-04 | **Blocker** | Case lifecycle | Transitions as in AUTHORIZATION_DESIGN §8; archive only from CLOSED; CLOSED and archived cases are read-only; reopen by the owning department's admin with a reason | P7 |
| Q-05 | **Blocker** | Encryption-at-rest mechanism for NFR-SEC-002 | Production: encrypted volumes for PostgreSQL and MinIO + encrypted backups. Dev: MinIO SSE with a static key. KES/KMS in V2 | P3, release |
| Q-06 | **Blocker** | MinIO distribution and licensing | Verify the current status. Choose a pinned last community image (risk accepted), a source build, a commercial edition, or an alternative S3-compatible store with Object Lock | P3 |
| Q-07 | High | Maximum upload size; accept legacy `.doc`? | 100 MiB; accept DOC (required by SCOPE), always served as an attachment | P8 |
| Q-08 | High | Include ClamAV scanning (DOC-020, SHOULD)? | Yes, `SCAN_MODE=required` outside local dev, fail closed | P3, P8 |
| Q-09 | High | Preview scope (DOC-011) | Inline preview for PDF, JPEG and PNG only; DOC/DOCX download only (no conversion service in V1) | P8 |
| Q-10 | High | Frontend token handling | Next.js BFF, confidential client, tokens server-side only | Frontend phases (not backend) |
| Q-15 | High | Audit read access | AUDITOR only (platform-scoped); Super Admins and Department Admins cannot read audit records in V1 | P9 |
| Q-16 | High | Initial credential setup for provisioned users | Keycloak "execute actions" email (requires SMTP); fallback: admin-set temporary password + forced change | P5 |
| Q-18 | High | Object Lock mode and retention period for evidence | GOVERNANCE mode; retention period set by legal/records policy (e.g. 10 years, needs confirmation). COMPLIANCE mode is irreversible, so not recommended without legal advice | P3 |
| Q-11 | Medium | Authentication audit approach; successful metadata reads not audited | Observed-session login and explicit logout in `audit_events`; failed logins in Keycloak events; metadata reads not audited | P5 |
| Q-12 | Medium | Case reference format | `<DEPTCODE>-<YYYY>-<NNNNNN>`, per department per calendar year (Asia/Kolkata), gap-free | P7 |
| Q-13 | Medium | Case category list and priority values | Provide the official list; priorities LOW/MEDIUM/HIGH/CRITICAL | P7 seed |
| Q-14 | Medium | Duplicate files | Warn, don't block; same-case scope | P8 |
| Q-17 | Medium | More than one active department membership per user? | Allowed by the schema; recommend allowing it (needed for cross-role staff) | P6 |
| Q-21 | Medium | Document deletion | None in V1; archive and restore only; mistaken uploads are archived with a reason | P8 |
| Q-23 | Medium | Confirm no Redis/BullMQ in V1 (the plan lists Redis) | Confirm. Add when async jobs or multiple instances are needed | P3 |
| Q-25 | Medium | Backup RPO/RTO, reconciliation schedule | Daily dumps + WAL archiving; daily reconciliation; RPO/RTO set by operations | P10 |
| Q-26 | Medium | Production deployment target and TLS topology | Single host or VM with Compose behind a TLS reverse proxy; separate Keycloak DB instance | P14 |
| Q-27 | Medium | Keycloak self-service | Users manage only their password and OTP; profile and email are admin-managed | P3 |
| Q-28 | Medium | Prisma major version and the SQL-feature drift spike | Latest stable major at Phase 3; spike before the first migration | P2/P3 |
| Q-29 | Medium | V1 performance workload (NFR-PERF-004) | Product owner to define, e.g. concurrent users, case and document volumes, file-size mix | P10 |
| Q-19 | Low | Per-case document number displayed to users | Yes, as designed | — |
| Q-20 | Low | Case deadline / target date field (PRD yes, SCOPE no) | Exclude from V1 | — |
| Q-22 | Low | Rename `prd.md` → `PRD.md`; update the plan's doc paths | Yes, as a separate docs commit | — |
| Q-24 | Low | Sequence deviation: audit writer and authorization core built earlier than plan Phases 6 and 9 | Approve (§10) | — |

## 9. Assumptions requiring approval

Each is labelled [ASSUMPTION] where it appears:

- Business timezone `Asia/Kolkata` (case reference year).
- Token lifetimes: access 5 min, SSO idle 30 min, max 10 h.
- Brute-force lockout after 5 failures.
- Keycloak event retention 90 days.
- MFA mandatory for SUPER_ADMIN, DEPARTMENT_ADMIN and AUDITOR.
- Rate-limit values (AUDIT_AND_SECURITY_DESIGN §9).
- Upload request timeout 15 min; concurrency limits 2 per user and 8 globally.
- Audit query window ≤ 93 days per request.
- DB connection pool 10.
- `designation` and `service_number` as user profile fields (AUTH-008).
- Resource limits for the 16 GB dev machine.

## 10. Recommended implementation sequence

Aligned with IMPLEMENTATION_PLAN, with two justified deviations: the audit writer and authorization core come earlier, because every module depends on them.

| Step | Plan phase | Work | Gate |
|---|---|---|---|
| 0 | — | Answer Q-01…Q-06 (+ Highs relevant to the next phase); update design docs; approve | **This review** |
| 1 | P3 | Q-06 resolution → Compose (postgres + roles init, keycloak + realm import, minio + init, optional clamav), `.env.example`, health checks | All services healthy; Object Lock verified |
| 2 | P2/P3 | **Prisma spike (Q-28)**, then the Prisma schema + baseline migration (identity, org, audit tables), SQL hardening, reference seed, DB tests T-DB-01…05 | Grants and triggers proven |
| 3 | P4 | Nest foundation: config, logging, problem errors, validation, request context, Prisma/transaction runner, health, Swagger, **audit writer**, route-coverage test skeleton | Foundation tests green |
| 4 | P5 | Auth: JWT guard, actor resolver, `/me`, logout, `auth_sessions`, Keycloak admin adapter, provisioning saga, bootstrap CLI | T-AUTH suite green |
| 5 | P6 | Authorization core (matrix, guards, policies), departments, memberships, roles, categories | T-AUTHZ admin portion + T-DEPT green |
| 6 | P7 | Migration 2 (cases); case service, members, lead, lifecycle, history, search | T-CASE + case T-AUTHZ green |
| 7 | P8 | Migration 3 (documents); storage adapter, inspection, scanner, upload/version pipeline, content streaming, grants (Q-03), reconciliation script | T-DOC + T-FAIL-01…05 green |
| 8 | P9 | Audit query API, access history, flood control, log-redaction tests | T-AUD green |
| 9 | P10 | Full negative sweep, failure suite, performance (after Q-29), restore drill, security scans, API contract | All MUST backend tests green |
| 10 | P11–P14 | Frontend design → frontend → E2E → release | Per plan |

## 11. Final review gate results

| Check | Result |
|---|---|
| All design documents re-read for consistency | Done. Fixed: the Department Admin document-content outcome (403, not 404) aligned between AUTHORIZATION_DESIGN §7.3 and TESTING T-AUTHZ-10; the implicit `self:*`, `reference:read` and `document:delete-attempt` permissions defined; the upload transaction lock changed from `FOR SHARE` to `FOR UPDATE` to avoid an upgrade deadlock; the MinIO app policy given the Object Lock configuration read used by the startup check |
| Checked against PRD, SCOPE, REQUIREMENTS | Done (§5 findings F-01…F-11) |
| Contradictions between design documents | None remaining. Q-ID references are consistent across all files |
| Entity relationships and authorization boundaries | Checked (§7; AUTHORIZATION_DESIGN §11) |
| Storage/PostgreSQL consistency | Addressed (DOCUMENT_STORAGE_DESIGN §4, §8, §11) |
| Original evidence preservation | Explicit (DOCUMENT_STORAGE_DESIGN §12; DATABASE_DESIGN I-9…I-13) |
| V2–V7 features kept out of V1 | Confirmed: no blockchain, OCR/AI/RAG, collaboration, legal hold, workflow or integration components. Extension points only (SYSTEM_ARCHITECTURE §13) |
| Requirement design and test coverage | 99/99 designed; 95/99 with planned backend tests; gaps listed (§4) |

## 12. Readiness status

| Area | Status |
|---|---|
| Architecture (modules, flows, boundaries) | ✅ Ready, pending approval |
| Database model | ✅ Ready, pending approval; ⚠️ Q-03 changes one table and one enum value; Q-28 spike required |
| Backend design | ✅ Ready, pending approval |
| API contract | ✅ Ready, pending approval; ⚠️ depends on Q-01…Q-04 for permission tags |
| Authorization | ❌ **Blocked** on Q-01, Q-02, Q-03, Q-04 (product decisions) |
| Storage and integrity | ⚠️ Ready except Q-06 (store distribution), Q-18 (retention) |
| Security | ❌ **Blocked** on Q-05 (NFR-SEC-002) |
| Infrastructure | ❌ **Blocked** on Q-06 (image source) |
| Testing strategy | ✅ Ready, pending approval |

**Overall: NOT READY.** Remaining blockers: **Q-01, Q-02, Q-03, Q-04, Q-05, Q-06.** After they are answered and the Highs needed for each phase are settled (Q-07, Q-08, Q-09, Q-15, Q-16, Q-18 before their phases; Q-10 before the frontend), the documents need only small edits, and implementation can begin at Step 1 of §10.
