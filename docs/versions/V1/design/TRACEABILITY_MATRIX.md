# ABHILEKH V1 — Requirements Traceability Matrix

**Status:** REVISED 2026-12-03 after approval of Q-01–Q-06 — design-stage traceability. The "Acceptance result" column required by REQUIREMENTS §11 is added during implementation, when tests exist and pass.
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
| AUTH-004 | MUST | Activate and deactivate flow (AZ §3) | users, auth_sessions | users, idp | `POST /users/{id}/deactivate`, `/activate` | DB status authoritative, Keycloak disable + logout | T-AUTH-09, 10 | P5 |
| AUTH-005 | MUST | Logout endpoint + ended-session rejection + RP-initiated logout (AZ §3) | auth_sessions | auth, idp | `POST /auth/logout` | `sid` denylist via `auth_sessions`; 5-minute access tokens | T-AUTH-11 | P5 |
| AUTH-006 | MUST | Token validation rules (AZ §2.3) | — | auth | all | alg allow-list, typ check | T-AUTH-02…05, T-SEC-01 | P5 |
| AUTH-007 | MUST | Per-request actor re-resolution (AZ §2.4, §10) | users | auth | all | No authorization caching | T-AUTH-09, T-FAIL-08 | P5 |
| AUTH-008 | MUST | Profile fields + memberships (DB §4.2, §4.5) | users, department_memberships, departments | users, auth | `GET /me`, `GET /users/{id}` | — | T-AUTH-01 | P5 |
| AUTH-009 | SHOULD | Keycloak OTP conditional flow, `mfa-required` group sync (AZ §2.1) | — | idp, users | (role grant triggers group sync) | MFA for admin roles | T-AUTH-13 | P3, P5 |

## 2. Department management

| Req | Pri | Architecture / design | DB entities | Module | API endpoint(s) | Security control | Tests | Phase |
|---|---|---|---|---|---|---|---|---|
| DEPT-001 | MUST | Department admin by SA (AZ §6.1) | departments | departments | `POST /departments` | `department:create` (SA only) | T-DEPT-01, T-AUTHZ-01 | P6 |
| DEPT-002 | MUST | Update; code immutable (DB §4.4) | departments | departments | `PATCH /departments/{id}` | `department:update`, If-Match | T-DEPT-01 | P6 |
| DEPT-003 | MUST | Memberships (DB §4.5) | department_memberships, user_role_assignments | departments | `/departments/{id}/memberships` (GET/POST/end) | `department.member:manage` scoped | T-DEPT-02, T-USER-01 | P6 |
| DEPT-004 | MUST | DEPARTMENT_ADMIN role, department-scoped (AZ §5, §6) | user_role_assignments, roles | authz, users | `/users*`, `/departments/{id}/memberships*` | Scope check D | T-DEPT-03, T-AUTHZ-13 | P6 |
| DEPT-005 | MUST | Department layer in PolicyService; eligibility (AZ §4, §6.3) | department_memberships, case_members | authz | all admin routes, case member routes | Scoped permissions, SQL predicates | T-DEPT-03, T-AUTHZ-01, 08, 22 | P6 |
| DEPT-006 | MUST | Deactivation keeps data (DB §4.4, AD-13) | departments, cases | departments | `POST /departments/{id}/deactivate` | No DELETE grant | T-DEPT-04, T-AUTHZ-08 | P6 |

## 3. Roles and authorization

| Req | Pri | Architecture / design | DB entities | Module | API endpoint(s) | Security control | Tests | Phase |
|---|---|---|---|---|---|---|---|---|
| RBAC-001 | MUST | 8 seeded roles + startup consistency check (DB §4.6, AZ §5) | roles | ref, authz | `GET /roles` | — | T-DB-01, T-UNIT-01 | P6 |
| RBAC-002 | MUST | Scoped role assignments (DB §4.7) | user_role_assignments | users | `/users/{id}/role-assignments*` | Composite FKs, CHECKs | T-USER-02, T-DB-04 | P6 |
| RBAC-003 | MUST | Global guards + PERMISSION_MATRIX (AZ §9) | — | authz | all | Deny by default; token roles ignored | T-UNIT-01, T-AUTHZ-01, 15, 20 | P6 |
| RBAC-004 | MUST | CasePolicy before returning case data (AZ §7) | case_members, cases | authz, cases | `/cases/{id}*` | 404 for not visible | T-AUTHZ-02, 03, 11 | P7 |
| RBAC-005 | MUST | DocumentPolicy re-evaluated per operation (AZ §7.3) | case_members, documents, document_versions, document_access_grants | authz, documents | `/documents/{id}/content`, `/versions/{vid}/content` | Version↔document check | T-AUTHZ-04…07, 09, 10, 25, 26, T-GRANT-01…11 | P8 |
| RBAC-006 | MUST | Anti-escalation rules (AZ §6.2) | user_role_assignments | users, authz | role-assignment endpoints | Self-modification ban, last SA | T-AUTHZ-13, 14 | P6 |
| RBAC-007 | MUST | Deny by default (AZ §4, §9) | — | authz | all | Route-coverage test | T-AUTHZ-01, 07, 20 | P6 |
| RBAC-008 | MUST | `role.assign` / `role.revoke` audit (AS §2.2) | audit_events | users, audit | role-assignment endpoints | Same-transaction audit | T-USER-02, T-AUD-01 | P6 |

## 4. Case management

| Req | Pri | Architecture / design | DB entities | Module | API endpoint(s) | Security control | Tests | Phase |
|---|---|---|---|---|---|---|---|---|
| CASE-001 | MUST | `case:create` for IO in department; creator is always lead (AZ §7.1, Q-01) | cases, case_members | cases | `POST /cases` | Department-scoped permission; `leadUserId` rejected | T-CASE-01, 01b, 02 | P7 |
| CASE-002 | MUST | Reference sequences (DB §4.10) | cases, case_reference_sequences | cases | `POST /cases` | Unique constraint + row lock | T-DB-07, T-CASE-01 | P7 |
| CASE-003 | MUST | Case columns + DTO validation (DB §4.9) | cases, case_categories | cases | `POST/PATCH /cases` | Validation | T-CASE-03 | P7 |
| CASE-004 | MUST | `owning_department_id` NOT NULL, immutable | cases | cases | `POST /cases` | — | T-CASE-01, 02 | P7 |
| CASE-005 | MUST | `created_by` NOT NULL | cases | cases | `POST /cases` | Server-set field | T-CASE-01, T-AUTHZ-16 | P7 |
| CASE-006 | MUST | `GET /cases/{id}` + policy | cases | cases | `GET /cases/{id}` | CasePolicy | T-AUTHZ-02, T-E2E-B | P7 |
| CASE-007 | MUST | PATCH with optimistic lock (BE §9) | cases, case_events | cases | `PATCH /cases/{id}` | `case:update`, If-Match | T-CASE-05 | P7 |
| CASE-008 | MUST | Enums + state machine (AZ §8) | cases | cases | `PATCH /cases/{id}`, `POST /cases/{id}/status` | State gating | T-UNIT-03, T-CASE-06 | P7 |
| CASE-009 | MUST | `case_members` (DB §4.11) | case_members | cases | `/cases/{id}/members` | Partial unique indexes | T-CASE-07, T-DB-04 | P7 |
| CASE-010 | MUST | Member management + eligibility (AZ §6.3) | case_members | cases, authz | `POST/PATCH /cases/{id}/members*`, `/lead`, `/eligible-members` | `case.member:manage`, eligibility | T-CASE-07, 08, 13, T-AUTHZ-17, 22, 24 | P7 |
| CASE-011 | MUST | Closed-row history + events + audit | case_members, case_events, audit_events | cases, audit | member endpoints | Same-transaction audit | T-CASE-09 | P7 |
| CASE-012 | MUST | SQL authorization predicate (AZ §9) | case_members, cases, document_access_grants | cases, authz | `GET /cases` | Predicate before count; court users' `documentCount` counts granted documents only | T-AUTHZ-03, 25, T-E2E-G | P7 |
| CASE-013 | MUST | Filters, sort allow-list, trigram index (API §7) | cases | cases | `GET /cases` | Allow-listed sort | T-CASE-10 | P7 |
| CASE-014 | MUST | `case_events` (DB §4.12) | case_events | cases | `GET /cases/{id}/history` | `case.history:read` | T-CASE-09 | P7 |
| CASE-015 | MUST | Archive and reopen (AZ §7.2, §8) | cases | cases | `POST /cases/{id}/archive`, `/reopen` | DA-only reopen with reason (Q-04); access-reducing actions only on closed cases (Q-32) | T-CASE-11, 13, 14, T-UNIT-03 | P7 |
| CASE-016 | MUST | Archive flag only; Object Lock (AD-06, AD-13) | cases, documents, document_versions | cases | `POST /cases/{id}/archive` | No DELETE grant; no app delete on evidence | T-CASE-12 | P7 |
| CASE-017 | MUST | One transaction (BE §9) | cases, case_reference_sequences, case_members, case_events, audit_events | cases, database | `POST /cases`, member endpoints | — | T-CASE-04, T-DB-07 | P7 |

## 5. Document management

| Req | Pri | Architecture / design | DB entities | Module | API endpoint(s) | Security control | Tests | Phase |
|---|---|---|---|---|---|---|---|---|
| DOC-001 | MUST | Upload pipeline (ST §4) | documents, document_versions | documents, storage | `POST /cases/{id}/documents` | `document:upload`, case writable | T-DOC-01, T-AUTHZ-17, 19 | P8 |
| DOC-002 | MUST | UUID Document ID + per-case number (DB §4.14) | documents | documents | upload | Server-generated | T-DOC-03 | P8 |
| DOC-003 | MUST | `case_id` NOT NULL, immutable; case from route | documents | documents | upload | Route-bound case | T-DOC-01, T-AUTHZ-16 | P8 |
| DOC-004 | MUST | Allow-list (ST §2) | document_versions | documents | upload | — | T-DOC-01 | P8 |
| DOC-005 | MUST | Validation pipeline V3–V7 (ST §3) | — | documents | upload, version upload | Signature + structure checks | T-UNIT-05, T-DOC-02 | P8 |
| DOC-006 | MUST | Evidence bucket in an S3-compatible object store (ST §5, §13). Requirement text names MinIO; amendment pending **Q-33** | document_versions (references only) | storage | upload | Least-privilege object-store policy | T-DOC-01, T-DOC-12, T-STORE-01…12 | P3, P8 |
| DOC-007 | MUST | Metadata tables (DB §4.14–4.15) | documents, document_versions | documents | upload | — | T-DOC-01 | P8 |
| DOC-008 | MUST | `uploaded_by`, `uploaded_at`, `created_by` | documents, document_versions | documents | upload | Server-set | T-DOC-01 | P8 |
| DOC-009 | MUST | `document_categories` (DB §4.8) | document_categories, documents | ref, documents | `/document-categories*`, upload, PATCH | `category:manage` | T-DOC-04 | P6, P8 |
| DOC-010 | MUST | Metadata endpoints + policy | documents, document_versions | documents | `GET /documents/{id}`, `/versions*` | DocumentPolicy | T-DOC-05, T-AUTHZ-01 | P8 |
| DOC-011 | MUST | Inline preview for PDF/JPEG/PNG (ST §9; Q-09) | document_versions | documents | `GET .../content?disposition=inline` | CSP sandbox, nosniff | T-DOC-06, T-SEC-06 | P8 |
| DOC-012 | MUST | Streamed download (ST §9) | document_versions | documents, storage | `GET .../content?disposition=attachment` | Authorize + audit first | T-DOC-07 | P8 |
| DOC-013 | MUST | Listing filters + pagination (API §9) | documents | documents | `GET /cases/{id}/documents`, `GET /documents` | SQL predicate | T-DOC-05 | P8 |
| DOC-014 | MUST | DocumentPolicy, 404 semantics, no presigned URLs (AD-08) | — | documents, authz | content routes | IDOR controls (AZ §11) | T-AUTHZ-04, 05, 09, 23, 25, T-SEC-02 | P8 |
| DOC-015 | MUST | `document_versions` (DB §4.15) | document_versions | documents | `GET/POST /documents/{id}/versions` | Immutable rows | T-DOC-08, T-DB-04 | P8 |
| DOC-016 | MUST | New key per version; immutability; Object Lock (ST §7, §12) | document_versions | documents, storage | version upload | Trigger + grants; no app delete | T-DOC-08, T-DOC-12, T-DB-02, T-STORE-04…07 | P8 |
| DOC-017 | MUST | `current_version_id` deferred FK; expected-version check (DB §4.14) | documents | documents | version upload | Row lock + 409 | T-DOC-08, 09, T-DB-05 | P8 |
| DOC-018 | MUST | Stage → validate → copy → commit (ST §4, §8) | documents, document_versions | documents, storage | upload, version upload | DB commit last | T-FAIL-01…05, T-DB-05 | P8 |
| DOC-019 | SHOULD | SHA-256 + duplicate warning (ST §7; Q-14) | document_versions (sha256 index) | documents | upload response `duplicateWarnings` | — | T-DOC-10 | P8 |
| DOC-020 | SHOULD | ClamAV synchronous scan, fail closed (ST §3; Q-08) | document_versions.scan_* | scan, documents | upload | `SCAN_MODE=required` | T-DOC-14 | P8 |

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
| AUD-008 | MUST | AUDITOR-only read; queries audited (Q-15) | audit_events | audit | `GET /audit-events*` | `audit:read` | T-AUTHZ-21, T-AUD-06 | P9 |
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
