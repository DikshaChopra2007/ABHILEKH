# ABHILEKH V1 — Requirements Traceability Matrix

**Status:** REVISED 2026-12-03 after approval of Q-01–Q-06 — design-stage traceability. The "Acceptance result" column required by REQUIREMENTS §11 is added during implementation, when tests exist and pass.
**Phase 8 M1 (2026-12-10):** the database-level tests of the document schema (T-DB-50…66, [PHASE_8_M1_REPORT.md](../PHASE_8_M1_REPORT.md)) are added to the DOC rows they cover. The API, storage and end-to-end tests of those rows arrive with M2–M7; no DOC row is complete yet.

**Phase 6 (M0, 2026-12-07):** rows updated for the approved Phase 6 decisions ([PHASE_6_FINAL_DESIGN_PROPOSAL.md](PHASE_6_FINAL_DESIGN_PROPOSAL.md) §0–§0e): AUTH-004 (D-8, D-8a, D-15), AUTH-008 (D-14, D-20), AUTH-009 (D-9 → SEC-MFA), DEPT-003 and RBAC-008 (membership history, D-6), DEPT-005 (tests split P6/P7), DEPT-006 (D-3, D-17), DOC-009 (D-16), RBAC-006 (rules 1–15), AUD-008 (Q-15). Phase 6 per-milestone tests: proposal §13.2.
**Source:** every requirement ID in `docs/versions/V1/REQUIREMENTS.md` (99 IDs). None are omitted.

**Phase numbers** refer to `IMPLEMENTATION_PLAN.md`:

| Phase | Content |
|---|---|
| P3 | Infrastructure |
| P4 | Backend foundation |
| P5 | Authentication and users |
| P6 | Departments and authorization |
| P7 | Cases |
| P8 | Documents |
| P9 | Audit |
| P10 | Stabilization |
| P11–13 | Frontend |
| P14 | Release |

The audit **writer** is built in P4/P5 under the recommended sequence (IMPLEMENTATION_READINESS §9). P9 then adds the audit query API and hardening.

**Abbreviations:**

| Kind | Abbreviation → document |
|---|---|
| Docs | SA = SYSTEM_ARCHITECTURE · DB = DATABASE_DESIGN · BE = BACKEND_DESIGN · API = API_DESIGN · AZ = AUTHORIZATION_DESIGN · ST = DOCUMENT_STORAGE_DESIGN · AS = AUDIT_AND_SECURITY_DESIGN · INF = INFRASTRUCTURE_DESIGN · TS = TESTING_STRATEGY |
| Modules | `auth`, `authz` (authorization), `audit`, `users`, `departments`, `cases`, `documents`, `storage`, `scan` (malware-scan), `idp` (identity-provider), `ref` (reference-data), `common`, `database`, `config` |

---

## 1. Authentication and user management

| Req | Pri | Architecture / design | DB entities | Module | API endpoint(s) | Security control | Tests | Phase |
|---|---|---|---|---|---|---|---|---|
| AUTH-001 | MUST | Keycloak OIDC, BFF Auth Code + PKCE (AZ §2.1–2.2, SA §6) | — | auth (+ frontend BFF) | all protected routes | PKCE, no implicit or password grant | T-AUTH-01, T-AUTH-13, T-SEC-09, T-E2E-A | P3, P5 |
| AUTH-002 | MUST | JwtAuthGuard + JWKS (AZ §2.3) | — | auth | all protected routes | Signature, iss, aud, azp, typ, exp checks | T-AUTH-01…05 | P5 |
| AUTH-003 | MUST | ActorResolver, mapping by `sub` only; provisioning saga (AZ §2.4, §3) | users | auth, users, idp | `POST /users`, `/users/{id}/provisioning/retry`, `/me` | No email-based linking; immutable subject | T-AUTH-07, 08, 12; T-USER-01; T-DB-03 | P5 |
| AUTH-004 | MUST | Activate and deactivate flow (AZ §3) | users, auth_sessions | users, idp | `POST /users/{id}/deactivate`, `/activate` | DB status authoritative, Keycloak disable + logout. **Phase 6:** SA only (D-8, D-8a); deactivation ends all memberships and revokes all roles, reactivation restores nothing (D-15); PENDING users unchanged (D-21 deferred) | T-AUTH-09, 10; Phase 6 M5, M7 tests (proposal §13.2) | P5 (service, CLI), P6 (HTTP API, D-15 cascade) |
| AUTH-005 | MUST | Logout endpoint + ended-session rejection + RP-initiated logout (AZ §3) | auth_sessions | auth, idp | `POST /auth/logout` | `sid` denylist via `auth_sessions`; 5-minute access tokens | T-AUTH-11 | P5 |
| AUTH-006 | MUST | Token validation rules (AZ §2.3) | — | auth | all | alg allow-list, typ check | T-AUTH-02…05, T-SEC-01 | P5 |
| AUTH-007 | MUST | Per-request actor re-resolution (AZ §2.4, §10) | users | auth | all | No authorization caching | T-AUTH-09, T-FAIL-08 | P5 |
| AUTH-008 | MUST | Profile fields + memberships (DB §4.2, §4.5) | users, department_memberships, departments | users, auth | `GET /me`, `GET /users/{id}`, `PATCH /me` (P6) | Primary department is a display default only (D-14); changed by the user or an SA, never by a DA (D-20); DA view limited to own departments (D-18) | T-AUTH-01; M7 D-20 tests | P5, P6 |
| AUTH-009 | SHOULD | Keycloak OTP conditional flow, `mfa-required` group sync (AZ §2.1) | — | idp, users | (role grant triggers group sync) | MFA for admin roles | T-AUTH-13 | P3 (OTP available); **group sync and conditional flow: separate security milestone SEC-MFA (D-9, approved to defer 2026-12-06), not Phase 6** |

## 2. Department management

| Req | Pri | Architecture / design | DB entities | Module | API endpoint(s) | Security control | Tests | Phase |
|---|---|---|---|---|---|---|---|---|
| DEPT-001 | MUST | Department admin by SA (AZ §6.1) | departments | departments | `POST /departments` | `department:create` (SA only) | T-DEPT-01, T-AUTHZ-01 | P6 |
| DEPT-002 | MUST | Update; code immutable (DB §4.4) | departments | departments | `PATCH /departments/{id}` | `department:update`, If-Match | T-DEPT-01 | P6 |
| DEPT-003 | MUST | Memberships (DB §4.5); several ACTIVE memberships per user (D-4); history in `department_membership_history` (DB §4.5a, D-6) | department_memberships, department_membership_history, user_role_assignments | departments | `/departments/{id}/memberships` (GET/POST/end) | `department.member:read` / `:manage` scoped; add-existing and reinstate SA only (D-5, D-5a); mandatory end reason (D-8); PENDING targets 409 (R-11a, D-21) | T-DEPT-02, T-USER-01; M1 history tests | P6 |
| DEPT-004 | MUST | DEPARTMENT_ADMIN role, department-scoped (AZ §5, §6) | user_role_assignments, roles | authz, users | `/users*`, `/departments/{id}/memberships*` | Scope check D | T-DEPT-03, T-AUTHZ-13 | P6 |
| DEPT-005 | MUST | Department layer in PolicyService; eligibility (AZ §4, §6.3) | department_memberships, case_members | authz | all admin routes, case member routes | Scoped permissions, SQL predicates; one named department per check (P-13) | P6: T-DEPT-03, T-AUTHZ-01, 08 (admin part), eligibility unit tests (D-11). P7: T-AUTHZ-08 (case part), 22 | P6, P7 |
| DEPT-006 | MUST | Deactivation keeps data (DB §4.4, AD-13) | departments, cases | departments | `POST /departments/{id}/deactivate` | No DELETE grant; 409 `DEPARTMENT_INACTIVE` (D-17); case members keep read-only access (D-3, from P7) | T-DEPT-04, T-AUTHZ-08 | P6 |

## 3. Roles and authorization

| Req | Pri | Architecture / design | DB entities | Module | API endpoint(s) | Security control | Tests | Phase |
|---|---|---|---|---|---|---|---|---|
| RBAC-001 | MUST | 8 seeded roles + startup consistency check (DB §4.6, AZ §5) | roles | ref, authz | `GET /roles` | — | T-DB-01, T-UNIT-01 | P6 |
| RBAC-002 | MUST | Scoped role assignments (DB §4.7) | user_role_assignments | users | `/users/{id}/role-assignments*` | Composite FKs, CHECKs | T-USER-02, T-DB-04 | P6 |
| RBAC-003 | MUST | Global guards + PERMISSION_MATRIX (AZ §9) | — | authz | all | Deny by default; token roles ignored | T-UNIT-01, T-AUTHZ-01, 15, 20 | P6 |
| RBAC-004 | MUST | CasePolicy before returning case data (AZ §7) | case_members, cases | authz, cases | `/cases/{id}*` | 404 for not visible | T-AUTHZ-02, 03, 11; T-MATRIX-C (P7 M4: 12 personas × every case route × open/closed/archived/inactive-department, exact status and code); T-GUARD-U1…U5 | P7 |
| RBAC-005 | MUST | DocumentPolicy re-evaluated per operation (AZ §7.3) | case_members, documents, document_versions, document_access_grants | authz, documents | `/documents/{id}/content`, `/versions/{vid}/content` | Version↔document check | T-AUTHZ-04…07, 09, 10, 25, 26, T-GRANT-01…11 | P8 |
| RBAC-006 | MUST | Anti-escalation rules (AZ §6.2) | user_role_assignments | users, authz | role-assignment endpoints; bootstrap CLI (D-7) | AZ §6.2 rules 1–15: self-modification ban, DA grants operational roles only, protected administrators, last SA under one advisory lock, P-14, PENDING targets refused (R-11a); bootstrap CLI-only | T-AUTHZ-13, 14; M5–M7 tests (proposal §13.2) | P6 |
| RBAC-007 | MUST | Deny by default (AZ §4, §9) | — | authz | all | Route-coverage test | T-AUTHZ-01, 07, 20; case routes: T-MATRIX-C, T-AUTHZ-07 (case part), T-GUARD-U1…U5 (P7 M4); FU-M4-1 (P-11: in-flight update completes, next request refused) | P6 |
| RBAC-008 | MUST | `role.assign` / `role.revoke` audit (AS §2.2) | audit_events | users, audit | role-assignment endpoints | Same-transaction audit; department-role changes also written to `department_membership_history` (D-6) | T-USER-02, T-AUD-01; M1 history tests | P6 |

## 4. Case management

| Req | Pri | Architecture / design | DB entities | Module | API endpoint(s) | Security control | Tests | Phase |
|---|---|---|---|---|---|---|---|---|
| CASE-001 | MUST | `case:create` for IO in department; creator is always lead (AZ §7.1, Q-01) | cases, case_members | cases | `POST /cases` | Department-scoped permission; `leadUserId` rejected | T-CASE-01, 01b, 02 | P7 |
| CASE-002 | MUST | Reference sequences (DB §4.10) | cases, case_reference_sequences | cases | `POST /cases` | Unique constraint + row lock | T-DB-07, T-CASE-01 | P7 |
| CASE-003 | MUST | Case columns + DTO validation (DB §4.9) | cases, case_categories | cases | `POST/PATCH /cases` | Validation | T-CASE-03 | P7 |
| CASE-004 | MUST | `owning_department_id` NOT NULL, immutable | cases | cases | `POST /cases` | — | T-CASE-01, 02 | P7 |
| CASE-005 | MUST | `created_by` NOT NULL | cases | cases | `POST /cases` | Server-set field | T-CASE-01, T-AUTHZ-16 | P7 |
| CASE-006 | MUST | `GET /cases/{id}` + policy | cases | cases | `GET /cases/{id}` | CasePolicy | T-AUTHZ-02, T-E2E-B, T-MATRIX-C (response keys per persona) | P7 |
| CASE-007 | MUST | PATCH with optimistic lock (BE §9) | cases, case_events | cases | `PATCH /cases/{id}` | `case:update`, If-Match | T-CASE-05; refused on CLOSED/archived: T-CASE-11b, T-MATRIX-C (P7 M5) | P7 |
| CASE-008 | MUST | Enums + state machine (AZ §8) | cases | cases | `PATCH /cases/{id}`, `POST /cases/{id}/status` | State gating | T-UNIT-03, T-CASE-06a…e (P7 M5: all 11 Q-04 transitions, the other 14 pairs, `expectedStatus`, concurrency), T-MATRIX-C | P7 |
| CASE-009 | MUST | `case_members` (DB §4.11) | case_members | cases | `/cases/{id}/members` | Partial unique indexes | T-CASE-07, T-DB-04 | P7 |
| CASE-010 | MUST | Member management + eligibility (AZ §6.3) | case_members | cases, authz | `POST/PATCH /cases/{id}/members*`, `/lead`, `/eligible-members` | `case.member:manage`, eligibility | T-CASE-07, 08, 13, T-AUTHZ-17, 22, 24; T-CASE-F4a–F4d, T-CASE-F5a–F5c, T-CASE-F6, T-CASE-SEC01, T-CASE-SEC02 | P7 |
| CASE-011 | MUST | Closed-row history + events + audit | case_members, case_events, audit_events | cases, audit | member endpoints | Same-transaction audit | T-CASE-09 | P7 |
| CASE-012 | MUST | SQL authorization predicate (AZ §9) | case_members, cases, document_access_grants | cases, authz | `GET /cases` | Predicate before count; court users' `documentCount` counts granted documents only | T-AUTHZ-03, 25, T-E2E-G, T-MATRIX-C (listed exactly for the personas `GET /cases/{id}` admits) | P7 |
| CASE-013 | MUST | Filters, sort allow-list, trigram index (API §7) | cases | cases | `GET /cases` | Allow-listed sort | T-CASE-10 | P7 |
| CASE-014 | MUST | `case_events` (DB §4.12) | case_events | cases | `GET /cases/{id}/history` | `case.history:read` | T-CASE-09; lifecycle events: CASE-014 test in phase7-lifecycle (P7 M5) | P7 |
| CASE-015 | MUST | Archive and reopen (AZ §7.2, §8) | cases | cases | `POST /cases/{id}/archive`, `/reopen` | DA-only reopen with reason (Q-04); access-reducing actions only on closed cases (Q-32) | T-CASE-11a…c, 13, 14, 14b, C-9 lifecycle test, T-MATRIX-C (P7 M5), T-UNIT-03 | P7 |
| CASE-016 | MUST | Archive flag only; Object Lock (AD-06, AD-13) | cases, documents, document_versions | cases | `POST /cases/{id}/archive` | No DELETE grant; no app delete on evidence | T-CASE-11b (archived case kept and readable; no delete route: T-AUTHZ-20); T-CASE-12 (documents) in P8 | P7 |
| CASE-017 | MUST | One transaction (BE §9) | cases, case_reference_sequences, case_members, case_events, audit_events | cases, database | `POST /cases`, member endpoints | — | T-CASE-04, T-DB-07 | P7 |

## 5. Document management

| Req | Pri | Architecture / design | DB entities | Module | API endpoint(s) | Security control | Tests | Phase |
|---|---|---|---|---|---|---|---|---|
| DOC-001 | MUST | Upload pipeline (ST §4) | documents, document_versions | documents, storage | `POST /cases/{id}/documents` | `document:upload`, case writable | T-DOC-01, T-AUTHZ-17, 19 | P8 |
| DOC-002 | MUST | UUID Document ID + per-case number (DB §4.14) | documents | documents | upload | Server-generated | T-DOC-03; M1 database: T-DB-52, T-DB-60 | P8 |
| DOC-003 | MUST | `case_id` NOT NULL, immutable; case from route | documents | documents | upload | Route-bound case | T-DOC-01, T-AUTHZ-16; M1 database: T-DB-53b, T-DB-55, T-DB-65 | P8 |
| DOC-004 | MUST | Allow-list (ST §2) | document_versions | documents | upload | — | T-DOC-01; M1 database: T-DB-51 (metadata, M1-D4) | P8 |
| DOC-005 | MUST | Validation pipeline V3–V7 (ST §3) | — | documents | upload, version upload | Signature + structure checks | T-UNIT-05, T-DOC-02 | P8 |
| DOC-006 | MUST | Evidence bucket in an S3-compatible object store (ST §5, §13). Requirement text names MinIO; amendment pending **Q-33** | document_versions (references only) | storage | upload | Least-privilege object-store policy | T-DOC-01, T-DOC-12, T-STORE-01…12 | P3, P8 |
| DOC-007 | MUST | Metadata tables (DB §4.14–4.15) | documents, document_versions | documents | upload | — | T-DOC-01; M1 database: T-DB-50, T-DB-51 | P8 |
| DOC-008 | MUST | `uploaded_by`, `uploaded_at`, `created_by` | documents, document_versions | documents | upload | Server-set | T-DOC-01; M1 database: T-DB-53, T-DB-54, T-DB-56 | P8 |
| DOC-009 | MUST | `document_categories` (DB §4.8) | document_categories, documents | ref, documents | `/document-categories*`, upload, PATCH | `category:manage` | T-DOC-04; M1 database: T-DB-50, T-DB-54, T-DB-55 | P8 (**not P6:** category management deferred, D-16) |
| DOC-010 | MUST | Metadata endpoints + policy | documents, document_versions | documents | `GET /documents/{id}`, `/versions*` | DocumentPolicy | T-DOC-05, T-AUTHZ-01 | P8 |
| DOC-011 | MUST | Inline preview for PDF/JPEG/PNG (ST §9; Q-09) | document_versions | documents | `GET .../content?disposition=inline` | CSP sandbox, nosniff | T-DOC-06, T-SEC-06 | P8 |
| DOC-012 | MUST | Streamed download (ST §9) | document_versions | documents, storage | `GET .../content?disposition=attachment` | Authorize + audit first | T-DOC-07 | P8 |
| DOC-013 | MUST | Listing filters + pagination (API §9) | documents | documents | `GET /cases/{id}/documents`, `GET /documents` | SQL predicate | T-DOC-05 | P8 |
| DOC-014 | MUST | DocumentPolicy, 404 semantics, no presigned URLs (AD-08) | — | documents, authz | content routes | IDOR controls (AZ §11) | T-AUTHZ-04, 05, 09, 23, 25, T-SEC-02 | P8 |
| DOC-015 | MUST | `document_versions` (DB §4.15) | document_versions | documents | `GET/POST /documents/{id}/versions` | Immutable rows | T-DOC-08, T-DB-04; M1 database: T-DB-56, T-DB-57 | P8 |
| DOC-016 | MUST | New key per version; immutability; Object Lock (ST §7, §12) | document_versions | documents, storage | version upload | Trigger + grants; no app delete | T-DOC-08, T-DOC-12, T-DB-02, T-STORE-04…07; M1 database: T-DB-56, T-DB-57 | P8 |
| DOC-017 | MUST | `current_version_id` deferred FK; expected-version check (DB §4.14) | documents | documents | version upload | Row lock + 409 | T-DOC-08, 09, T-DB-05; M1 database: T-DB-53, T-DB-53b, T-DB-60 | P8 |
| DOC-018 | MUST | Stage → validate → copy → commit (ST §4, §8) | documents, document_versions | documents, storage | upload, version upload | DB commit last | T-FAIL-01…05, T-DB-05 | P8 |
| DOC-019 | SHOULD | SHA-256 + duplicate warning (ST §7; Q-14) | document_versions (sha256 index) | documents | upload response `duplicateWarnings` | — | T-DOC-10; M1 database: T-DB-50 (sha256 index) | P8 |
| DOC-020 | SHOULD | ClamAV synchronous scan, fail closed (ST §3; Q-08) | document_versions.scan_* | scan, documents | upload | `SCAN_MODE=required` | T-DOC-14; M1 database: T-DB-51 (scan facts) | P8 |

## 6. Audit logging

| Req | Pri | Architecture / design | DB entities | Module | API endpoint(s) | Security control | Tests | Phase |
|---|---|---|---|---|---|---|---|---|
| AUD-001 | MUST | Action catalogue (AS §2.2) | audit_events | audit + all | all mutating routes | Same-transaction write | T-AUD-01 | P4–P9 |
| AUD-002 | MUST | Actor columns (AS §2.1) | audit_events | audit | — | From RequestContext | T-AUD-01 | P4 |
| AUD-003 | MUST | `occurred_at` set by the DB | audit_events | audit | — | Column grant | T-AUD-02 | P4 |
| AUD-004 | MUST | Resource and action columns | audit_events | audit | — | — | T-AUD-01 | P4 |
| AUD-005 | MUST | Content access audit, fail closed (AS §2.7) | audit_events | documents, audit | content routes, `/documents/{id}/access-history` | 503 on audit failure | T-AUD-03, T-E2E-E | P8 |
| AUD-006 | MUST | Denial and failure logging with flood control (AS §2.4) | audit_events | audit, auth | all | Rate-limited 401 audit | T-AUD-04 | P5–P9 |
| AUD-007 | MUST | Grants + triggers + no API (AS §2.6) | audit_events | audit, database | none (by design) | No UPDATE/DELETE/TRUNCATE | T-DB-02, 03, T-AUD-05 | P4, P9 |
| AUD-008 | MUST | AUDITOR-only read; queries audited (**Q-15, approved 2026-12-06**: SA and DA get no audit reading) | audit_events | audit | `GET /audit-events*` | `audit:read` held by `AUDITOR` only | M2 matrix unit test (P6); T-AUTHZ-21, T-AUD-06 (P9) | P6 (role and permission defined), P9 (API) |
| AUD-009 | MUST | Metadata allow-list, log redaction (AS §2.5; BE §13) | audit_events | audit, common | — | Sanitizer + pino redaction | T-UNIT-07, T-AUD-07 | P4, P9 |

## 7. API

| Req | Pri | Architecture / design | DB entities | Module | API endpoint(s) | Security control | Tests | Phase |
|---|---|---|---|---|---|---|---|---|
| API-001 | MUST | REST `/api/v1` (AD-15) | — | all | all | — | T-API-01 | P4 |
| API-002 | MUST | ValidationPipe whitelist (BE §5) | — | common | all | Reject unknown fields | T-API-02, T-AUTHZ-16 | P4 |
| API-003 | MUST | RFC 9457 Problem Details (API §1.5) | — | common | all | — | T-API-03, T-UNIT-09 | P4 |
| API-004 | MUST | Global guards (AZ §9) | — | auth, authz | all | Deny by default | T-AUTH-06, T-AUTHZ-01, 20 | P5, P6 |
| API-005 | MUST | Pagination conventions (API §1.3) | — | common | all list endpoints | Max limit 100/200 | T-API-05, T-CASE-10 | P4 |
| API-006 | MUST | Swagger + contract check (BE §15) | — | all | `/api/docs` (non-production) | Disabled or protected in production | T-API-01 | P4–P10 |
| API-007 | MUST | Error mapping, no leakage (AS §8) | — | common, database | all | Generic 500 | T-API-04, T-UNIT-09 | P4 |

## 8. Non-functional

| Req | Architecture / design | Module / location | Control | Tests | Phase |
|---|---|---|---|---|---|
| NFR-SEC-001 | TLS at the proxy + internal TLS across hosts (AS §4, INF §13) | Deployment | HSTS, HTTPS issuer | T-SEC-08 | P3, P14 |
| NFR-SEC-002 | Encryption at rest — **Q-05 decided: Option C in production** (volume-level; limitations in ST §10), A in development, B in V2 | Infra | Encrypted volumes for PostgreSQL, object store, Docker data root and backups | T-SEC-08 (production checklist verification) | P3, P14 |
| NFR-SEC-003 | Env and Docker secrets; zod validation; gitleaks (AS §3) | config, infra | No tracked secrets | T-UNIT-08, T-SEC-04 | P3, P4 |
| NFR-SEC-004 | Least-privilege matrix, DB roles, object-store policies (AZ, AD-10, ST §6) | authz, infra | — | T-UNIT-01, T-DB-02, T-DOC-12, T-STORE-07, 08 | P3, P6 |
| NFR-SEC-005 | File access only through authorized streaming (AD-08) | documents | No presigned URLs | T-AUTHZ-04…10, T-DOC-12 | P8 |
| NFR-SEC-006 | Audit catalogue (AS §2.2) | audit | — | T-AUD-01 | P4–P9 |
| NFR-PERF-001 | Index design (DB §7) | database | — | T-DB-06 | P2 design, P10 |
| NFR-PERF-002 | Max page sizes, range caps (API §1.3) | common | — | T-API-05 | P4 |
| NFR-PERF-003 | Busboy streaming → S3 multipart (BE §10) | documents, storage | — | T-DOC-13 | P8 |
| NFR-PERF-004 (SHOULD) | Load test — **workload undefined (Q-29)** | — | — | Planned in Phase 10 after Q-29 | P10 |
| NFR-REL-001 | Transaction runner, row locks, optimistic locking (BE §9) | database | — | T-CASE-04, 06, 08, T-DOC-09, T-FAIL-10 | P4–P8 |
| NFR-REL-002 | Upload consistency (ST §4, §8) | documents | — | T-FAIL-01…05 | P8 |
| NFR-REL-003 | Dependency failure behaviour (BE §14) | all | Fail closed | T-FAIL-06…08, T-AUTH-14 | P10 |
| NFR-REL-004 | Backup and restore (ST §11, INF §9) | infra, runbook | Encrypted backups | T-FAIL-09 | P10, P14 |
| NFR-MAINT-001 | Module boundaries (SA §4, BE §3) | lint | — | T-MAINT-01 (boundary lint) | P4 |
| NFR-MAINT-002 | `strict: true` | tsconfig | — | T-MAINT-02 (typecheck) | P4 |
| NFR-MAINT-003 | Prisma Migrate, versioned (DB §6) | prisma | Owner-only migrations | T-DB-01 | P2/P3 onward |
| NFR-MAINT-004 | Test levels (TS §1) | test | — | T-MAINT-04 (coverage gates) | All |
| NFR-MAINT-005 | Environment-specific config (BE §12, INF §8) | config | — | T-UNIT-08 | P4 |
| NFR-UX-001 | Frontend | — | — | Frontend test plan (not yet written) | P11–13 |
| NFR-UX-002 | Frontend; backend provides field-level `errors[]` (API §1.5) | common | — | T-API-03 (backend part) | P4, P11–13 |
| NFR-UX-003 | Frontend; backend provides pagination metadata | — | — | Frontend test plan | P11–13 |
| NFR-UX-004 | Frontend; backend returns resources on success | — | — | Frontend test plan | P11–13 |

## 9. Coverage summary and gaps

| Group | IDs | Design coverage | Test coverage |
|---|---|---|---|
| AUTH | 9 | 9 | 9 |
| DEPT | 6 | 6 | 6 |
| RBAC | 8 | 8 | 8 |
| CASE | 17 | 17 | 17 |
| DOC | 20 | 20 | 20 |
| AUD | 9 | 9 | 9 |
| API | 7 | 7 | 7 |
| NFR-SEC | 6 | 6 | 6 |
| NFR-PERF | 4 | 4 | 3 (NFR-PERF-004 pending Q-29) |
| NFR-REL | 4 | 4 | 4 |
| NFR-MAINT | 5 | 5 | 5 |
| NFR-UX | 4 | Backend support only; UI design pending | 1 partial (NFR-UX-002 via T-API-03); 3 in the frontend phase |
| **Total** | **99** | **99 with a design location** | **95 with planned backend tests** (one partial); 4 pending: NFR-PERF-004, NFR-UX-001, NFR-UX-003, NFR-UX-004 |

**Explicit gaps (not silently omitted):**

1. **NFR-SEC-002** is met by volume-level encryption only (Q-05 Option C). It does not provide centralized key management (V2) and does not protect against a compromised running host; see ST §10.
2. **NFR-PERF-004** has no agreed workload (Q-29).
3. **NFR-UX-001…004** belong to frontend phases. Their designs and tests are written with the frontend design (expected gap at this stage).
4. **DOC-011** for DOC/DOCX: preview is limited to PDF/JPEG/PNG pending Q-09. If the product owner requires DOC/DOCX preview, a conversion component (a scope and technology change) is needed.
5. **PRD items with no V1 requirement ID** that were consciously **excluded**:
   - audio and video upload, resumable uploads (SCOPE limits the formats);
   - case notes, deadlines (Q-20), participating departments as a unit (Q-02);
   - document sharing beyond Q-03;
   - audit reports and export;
   - automated encrypted backups (procedure only).
6. **DOC-006** (and SCOPE / PRD wording) names MinIO; the approved direction (Q-06 Option D) is S3-compatible storage from a provider still to be selected. The requirement wording is **not** edited until the product owner approves the amendment (**Q-33**).
7. **Object-store provider not yet selected (Q-06):** T-STORE-01…12 define the acceptance bar; P3 object-store work and P8 cannot complete until a provider passes them and is approved.

## 10. Phase 6 acceptance results (final verification, 2026-12-07)

This section adds the "Acceptance result" column (REQUIREMENTS §11) for the requirements assigned to Phase 6. It records results only from tests that were actually run.
- **Logs:** `tools/test-stack/logs/` (git-ignored, complete output).
- **Run:** see TESTING_STRATEGY §13.
- **Meaning:** PASSED is green on the isolated test stack. NOT RUN (later phase) is scheduled for Phase 7–10 and is no Phase 6 gap.

| ID | Phase 6 tests run | Acceptance result |
|---|---|---|
| AUTH-003 | B-KC-01/06/07, B-KC6-03, T-USER-E01/E03, T-SA-01/04 | PASSED (P6 regression of P5; D-12b) |
| AUTH-004 | T-USER-E06, T-DEPT-E08, B-KC-04, B-KC6-05/06, T-ACC-02/03, T-SA-03/07 | PASSED |
| AUTH-008 | T-USER-E05, T-USER-E04 (D-18 `primaryDepartmentId`), T-ACC-07 | PASSED |
| DEPT-001 | T-DEPT-E01, T-DEPT-E03, T-MATRIX-E | PASSED |
| DEPT-002 | T-DEPT-E02, T-DEPT-E02b…E02f (description before/after audit; Unicode code-point validation; audit-failure rollback), B-AUD-U01…U09 | PASSED |
| DEPT-003 | T-DEPT-E04/E05/E08, T-ACC-01, T-DB Phase 6 schema tests (history, G-1…G-3) | PASSED |
| DEPT-004 | T-USER-E01/E04, T-DEPT-E05/E06, T-ACC-06/08, T-MATRIX-E | PASSED |
| DEPT-005 | T-AUTHZ-E01…E06, T-MATRIX-E, T-ACC-06 | PASSED for P6; case eligibility NOT RUN (P7) |
| DEPT-006 | T-DEPT-E07 | PASSED for P6; case and document part NOT RUN (P7/P8) |
| RBAC-001 | T-AUTHZ-U20 (startup role check), T-USER-E09 | PASSED |
| RBAC-002 | T-ROLE-E01/E02, T-DEPT-E05 | PASSED |
| RBAC-003 | T-AUTHZ-20 (every route), T-MATRIX-E (189 answers) | PASSED |
| RBAC-006 | T-ROLE-E01/E02, T-USER-E01/E02/E05/E06, T-DEPT-E06, T-AUTHZ-U22a–d, T-SA-02/03/06/07/08 | PASSED |
| RBAC-007 | T-AUTHZ-20, T-AUTHZ-E03, T-MATRIX-E | PASSED |
| RBAC-008 | T-ROLE-E01, T-DEPT-E05/E08, T-ACC-01 | PASSED |
| AUD-008 | T-AUTHZ-U03, T-MATRIX-E (AUDITOR refused everywhere but `/me`, `/roles`) | PASSED for P6 (role and permission); audit API NOT RUN (P9) |
| API-004 | T-AUTHZ-20, B-AUTH-01…13 | PASSED |
| NFR-SEC-004 | T-DB-07/09/10 (DB roles), T-MATRIX-E | PASSED for P6; object-store parts NOT RUN (P8) |

**Phase 6 items not verified** (see PHASE_6_FINAL_VERIFICATION_REPORT.md):
- the credential-reset success path, which needs SMTP (BL-P5-12, Phase 10);
- the open LOW decisions listed in that report.
