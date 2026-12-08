# ABHILEKH V1 — Testing Strategy

**Status:** REVISED 2026-12-03 after approval of Q-01–Q-06 — awaiting approval of the revised design.
**Tools:** Jest and Supertest (approved). No additional test frameworks are introduced for the backend.
**B-06, accepted deviation (product owner, 2026-12-07; recorded in M0):** the backend keeps the existing **`node:test`** runner (tests compiled with `tsc` and run by `node:test` on the compiled output, `backend/README.md` B-06) for Phase 6, for compatibility with Phase 5. **Supertest may be used for HTTP integration tests under `node:test`**, without changing the runner; it is added as a pinned dev dependency only in the milestone that first needs it. **The project is not migrated to Jest in Phase 6.** Where this document says "Jest" (spies, scripts), read the `node:test` equivalent (`node:test` mocks).
**Phase 6 (M0, 2026-12-07):** the Phase 6 test plan, personas and per-milestone tests are in [PHASE_6_FINAL_DESIGN_PROPOSAL.md](PHASE_6_FINAL_DESIGN_PROPOSAL.md) §13. Tests that need cases, documents or the audit API (T-AUTHZ-02…07, the case part of 08, 10–12, 17–19, 21, 22, 24–26) are scheduled in Phases 7–9, not Phase 6. **R-11a (approved 2026-12-07):** an administrative HTTP/API request to add a membership or grant a role to a `PENDING_PROVISIONING` user returns `409 NOT_ACTIVE`, changes nothing and writes a denial audit row (tested in M5, M6 and M7, also for a Super Admin caller); the two exceptions — provisioning TX1 for the user it creates, and the Super Admin bootstrap's single grant — are tested separately, retry adds nothing, and a code check confirms there is no bypass flag. Ending a membership or revoking a role of a PENDING user also returns `409 NOT_ACTIVE` (R-13 deferred under D-21). MFA tests move to the separate security milestone SEC-MFA (D-9). Playwright (PRD §7) belongs to the frontend phases and is outside this document's backend scope.
**Priority order:** negative authorization tests come first, then data-integrity tests (versioning, transactions, storage consistency), then the functional happy paths.

---

## 1. Test levels

| Level | Scope | Infrastructure | Runs |
|---|---|---|---|
| **Unit** | Pure logic: permission matrix, policies, state machine, eligibility rules, file signature and structure detectors, filename sanitizer, metadata sanitizer, reference formatter, error mapper, config schema | None (mocks for ports) | Every commit |
| **Database** | Constraints, triggers, grants, partial indexes, deferred FK, migrations from zero, drift | Real PostgreSQL (`abhilekh_test`) | Every commit |
| **Integration** | Services + Prisma + the S3-compatible object store (test buckets; development image per DOCUMENT_STORAGE_DESIGN §13) + stubbed JWKS + stubbed Keycloak Admin (local HTTP stub) + optional ClamAV | Compose `test` profile | Every commit (ClamAV tests in nightly runs) |
| **API** | Full Nest app over HTTP with Supertest. Every endpoint: success, validation, authorization (negative), error format | Same as integration | Every commit |
| **End-to-end (backend)** | Workflows A–F against **real Keycloak** (test realm), PostgreSQL, the object store | Full compose | Nightly + before release |
| **Failure / recovery** | Fault injection (storage, DB, IdP, scanner), restore drill | Full compose | Nightly + before release |
| **Security** | Token attacks, IDOR sweep, upload attacks, dependency and secret scans, ZAP baseline | Mixed | CI + before release |

## 2. Test infrastructure

- **Tokens in automated tests:** the test harness generates an RSA key pair at startup and serves a JWKS from a local HTTP stub. The backend's `OIDC_ISSUER` points at the stub. A `TokenFactory` mints tokens with any claims, including deliberately broken ones. Production code paths are unchanged; only configuration differs.
- **Real Keycloak e2e:** a **separate test realm** (`abhilekh-test`) with a test-only client that has Direct Access Grants enabled, so scripts can obtain tokens without a browser. This client **must never exist in the `abhilekh` realm**. A configuration test asserts that the production realm export has no client with direct access grants.
- **Data:** factories create users, departments, memberships, roles, cases and documents. Between suites the DB is reset with `TRUNCATE ... RESTART IDENTITY` using **owner** credentials (the app role cannot truncate, by design). Each suite uses unique bucket prefixes.
- **Fault injection:** port adapters (`ObjectStoragePort`, `MalwareScannerPort`, `IdentityProviderPort`) are swapped in tests for fault-injecting decorators (fail on call N, fail mid-stream, delay). For DB-commit failure, a Jest spy on `TransactionRunner` throws after the storage copy.
- **Phase 6 isolated test environment (design APPROVED 2026-12-07; created and in use, see §13):** Phase 6 database, migration and backend-integration tests run only on a separate test stack: Compose project `abhilekh-test` with its own PostgreSQL server (`127.0.0.1:5433`; databases `abhilekh_phase6_migration_test` and shadow `abhilekh_phase6_migration_shadow`) and its own Keycloak (`127.0.0.1:8081`, realm `abhilekh-test`, test-only secrets). Test processes load `.env.test`, never the root `.env`, and run a preflight (server marker, database allow-list, explicit Prisma URLs, issuer) before any operation. Real-Keycloak tests (B-KC) create and delete users only in `abhilekh-test`; nothing is created in or deleted from the development realm. Resets of the test database happen only with an explicit per-run opt-in and the product owner's go-ahead; the `TRUNCATE` reset above applies only on the test server. The backend's object-store and ClamAV readiness checks run against in-process protocol stubs (`SCAN_MODE` stays `required`), so no test contacts the development object store or ClamAV. The test stack is started only through a launcher that refuses when memory is insufficient. Runner: `node:test` (B-06, accepted deviation, proposal §12.2). Design: [PHASE_6_TEST_ISOLATION_DESIGN.md](PHASE_6_TEST_ISOLATION_DESIGN.md).
- **Coverage gates [proposal]:** 80% lines overall; **95% lines/branches for `security/authorization` and `security/audit`**; 100% of permission-matrix cells asserted.

## 3. Unit tests (highlights)

| ID | Test | Req |
|---|---|---|
| T-UNIT-01 | `PERMISSION_MATRIX` and `CASE_ROLE_MATRIX`: every cell asserted against AUTHORIZATION_DESIGN tables (generated table-driven tests) | RBAC-003, NFR-SEC-004 |
| T-UNIT-02 | Policies return `NotVisible` / `Forbidden` / `Allow` correctly for every case state × case role × action | RBAC-004/005/007 |
| T-UNIT-03 | Case state machine: every allowed and disallowed transition | CASE-008, CASE-015 |
| T-UNIT-04 | Eligibility rules (same department, cross-department, revoked role, ended membership, inactive department) | CASE-010, DEPT-005 |
| T-UNIT-05 | File detectors: PDF, JPEG, PNG, DOCX (valid, DOCM, zip bomb ratio, missing entries), DOC (CFB, non-Word CFB) | DOC-005 |
| T-UNIT-06 | Filename sanitizer (control characters, path separators, RTL override, overlong, Unicode NFC) and Content-Disposition encoding | DOC-011/012 |
| T-UNIT-07 | Audit metadata sanitizer drops non-allow-listed keys, truncates, never emits token-like strings | AUD-009 |
| T-UNIT-08 | Config schema rejects missing or placeholder secrets in production | NFR-SEC-003, NFR-MAINT-005 |
| T-UNIT-09 | Error mapper: Prisma, S3 and IdP errors → safe problem details | API-003, API-007 |

## 4. Database tests

**Phase 6 (design APPROVED 2026-12-07; implemented, results in §13):** these tests run against `abhilekh_phase6_migration_test` on the isolated test server (§2), not against `abhilekh_test`. Drift checks use the test server's shadow database, not `abhilekh_shadow`.

| ID | Test | Req |
|---|---|---|
| T-DB-01 | Migrations apply from an empty DB, and `prisma migrate diff` shows no drift (including the hand-written SQL objects) | NFR-MAINT-003 |
| T-DB-02 | As `abhilekh_app`: DELETE on every table fails; TRUNCATE fails; UPDATE on `audit_events`, `case_events` and `document_versions` fails; INSERT of `audit_events.occurred_at` fails | AUD-007, DOC-016, NFR-SEC-004 |
| T-DB-03 | Triggers block UPDATE/DELETE on append-only tables even as owner; `keycloak_subject` and `departments.code` are immutable | AUD-007, AUTH-003 |
| T-DB-04 | Constraints: user ACTIVE without subject rejected; platform role with department rejected; department role without membership rejected; second active lead rejected; second active membership in the same case rejected; archived non-CLOSED case rejected; malformed sha256 rejected | RBAC-002, CASE-009, CASE-015, DOC-015 |
| T-DB-05 | Deferred FK: committing a document without its current version fails; a current version belonging to another document fails | DOC-017, DOC-018 |
| T-DB-06 | `EXPLAIN` on the key queries (actor resolution, case list with membership predicate, document list, audit by document) uses the intended indexes on a seeded volume (10 k cases, 100 k documents, 1 M audit rows) | NFR-PERF-001 |
| T-DB-07 | Concurrent reference generation: 50 parallel case creations in the same department and year produce 50 unique, gap-free numbers | CASE-002, CASE-017 |

## 5. Authorization tests (highest priority)

### 5.1 Negative authorization sweep (generated)

For **every** endpoint in API_DESIGN, an automatically generated suite runs the request as each persona in the fixture below and asserts the expected status from the matrix (200/201/204 vs 403/404). Any route missing from the expectation table fails the suite. **T-AUTHZ-01** (RBAC-003, RBAC-007, API-004).

**Fixture (two departments, D1 and D2; cases C1 owned by D1, C2 owned by D2):**

| Persona | Setup |
|---|---|
| SA | SUPER_ADMIN |
| AUD | AUDITOR |
| DA1 | DEPARTMENT_ADMIN @D1 |
| DA2 | DEPARTMENT_ADMIN @D2 |
| IO1-lead | INVESTIGATING_OFFICER @D1, lead of C1 |
| IO1-other | INVESTIGATING_OFFICER @D1, not on C1 |
| PO1-member | POLICE_OFFICER @D1, CONTRIBUTOR on C1 |
| FE-x | FORENSIC_EXPERT @D2, CONTRIBUTOR on C1 (cross-department) |
| PR-x | PROSECUTOR @D2, REVIEWER on C1 |
| CA-x | COURT_AUTHORITY @D2, RESTRICTED_VIEWER on C1 with an unexpired grant on document Doc-A only (Q-03, approved) |
| IO2 | INVESTIGATING_OFFICER @D2, lead of C2 |
| DEACT | deactivated ex-member of C1 |
| REMOVED | removed member of C1 |
| NOROLE | ACTIVE user with no roles |
| UNPROV | valid token, unknown `sub` |

### 5.2 Targeted negative tests

| ID | Scenario | Expected | Req |
|---|---|---|---|
| T-AUTHZ-02 | IO2 requests `GET /cases/{C1}` | 404, audit DENIED `NOT_CASE_MEMBER` | RBAC-004, CASE-012 |
| T-AUTHZ-03 | IO2 lists `/cases`; C1 is absent and `total` excludes it | 200 without C1 | CASE-012 |
| T-AUTHZ-04 | IO2 requests `/documents/{Doc-in-C1}/content` | 404 + audit | DOC-014, RBAC-005 |
| T-AUTHZ-05 | IO1-lead requests `/documents/{DocC1}/versions/{versionOfDocC2}/content` (mixed IDs) | 404 | DOC-014 |
| T-AUTHZ-06 | PO1-member removed from C1 **after** listing documents → content request | 404 | RBAC-005 |
| T-AUTHZ-07 | PO1-member's POLICE_OFFICER role revoked → still an active `case_members` row → content request | 404 (ineffective membership) | RBAC-007 |
| T-AUTHZ-08 | D1 deactivated → IO1-lead can still **read** C1 documents (read-only, D-3: no upload, version, modification or new assignment through D1); cannot create a case in D1; DA1 cannot add members to D1 or act as DA there. Admin part: Phase 6; case part: Phase 7 | as stated | DEPT-006, D-3 |
| T-AUTHZ-09 | CA-x requests Doc-B (no grant) metadata or content; grant expired; grant revoked | 404 | Q-03 |
| T-AUTHZ-10 | DA1 requests `/documents/{DocC1}/content` (not a member) | 403 (case visible as metadata, content not permitted) | least privilege |
| T-AUTHZ-11 | SA requests `/cases/{C1}` and C1 documents | 404 | SCOPE §3 |
| T-AUTHZ-12 | AUD requests case or document content | 404 | least privilege |
| T-AUTHZ-13 | DA1 grants DEPARTMENT_ADMIN; grants a role in D2; edits DA2 or SA; changes own roles | 403 each | RBAC-006 |
| T-AUTHZ-14 | Revoke the last SUPER_ADMIN; deactivate self | 409 / 403 | RBAC-006 |
| T-AUTHZ-15 | Token carries forged `realm_access.roles: ["SUPER_ADMIN"]` for NOROLE | 403 everywhere admin | RBAC-003 |
| T-AUTHZ-16 | Mass assignment: body includes `status`, `createdBy`, `referenceNumber`, `sha256`, `storageKey`, `caseId` | 400 (forbidden properties) | API-002 |
| T-AUTHZ-17 | REVIEWER (PR-x) attempts upload, metadata edit, archive | 403 | CASE-010 matrix |
| T-AUTHZ-18 | CONTRIBUTOR creates a version of another member's document | 403 | Q-01 matrix |
| T-AUTHZ-19 | Upload to CLOSED or archived case; version on archived document | 409 `CASE_READ_ONLY` / `DOCUMENT_ARCHIVED` | Q-04 |
| T-AUTHZ-20 | Route-coverage test: every route has `@Public` or `@RequirePermission`; the public set equals {health live, health ready} | pass | RBAC-007 |
| T-AUTHZ-21 | Non-auditor (including SA and DA, Q-15) calls `/audit-events` (Phase 9) | 403 | AUD-008 |
| T-AUTHZ-22 | Eligibility: IO2 (D2) assigned as INVESTIGATOR on C1 → 422; FE-x as CONTRIBUTOR, PR-x as REVIEWER, CA-x as RESTRICTED_VIEWER → 201; FE-x as REVIEWER, PR-x as CONTRIBUTOR, CA-x as CONTRIBUTOR → 422 | as stated | Q-02 (approved pairings), CASE-010 |
| T-AUTHZ-24 | Cross-department member whose department role is revoked after assignment → next request to the case → 404 (pairing re-validated on every access) | 404 | Q-02 |
| T-AUTHZ-25 | CA-x lists C1 documents, searches by a title only Doc-B has, and reads `CaseDto.documentCount` → only granted, unexpired documents appear and are counted; Doc-B metadata never appears | as stated | Q-03 |
| T-AUTHZ-26 | DA1 (not a member) previews or downloads a C1 document → 403; reads C1 metadata → 200 | as stated | Q-01 |
| T-AUTHZ-23 | Enumeration: random UUIDs for case, document and version → 404 identical to the forbidden case (same body shape and timing class) | pass | DOC-014 |

## 6. Authentication tests

| ID | Scenario | Expected | Req |
|---|---|---|---|
| T-AUTH-01 | Valid token → `/me` | 200 with profile and department | AUTH-001, AUTH-002, AUTH-008 |
| T-AUTH-02 | Expired token; `nbf` in the future | 401 | AUTH-006 |
| T-AUTH-03 | Wrong `iss`; wrong `aud`; `azp` not allowed | 401 | AUTH-006 |
| T-AUTH-04 | `alg: none`; HS256 signed with the public key as secret; unknown `kid`; tampered payload | 401 | AUTH-006 |
| T-AUTH-05 | ID token or refresh token presented as bearer (`typ` ≠ Bearer) | 401 | AUTH-006 |
| T-AUTH-06 | No token on a protected route | 401 | API-004 |
| T-AUTH-07 | Unknown `sub` | 403 `USER_NOT_PROVISIONED` + audit | AUTH-003 |
| T-AUTH-08 | Token whose email matches an existing user but whose `sub` differs | 403 (no linking by email) | AUTH-003 |
| T-AUTH-09 | User deactivated while holding a valid token → next request | 403 `USER_NOT_ACTIVE`; IdP disable called | AUTH-004, AUTH-007 |
| T-AUTH-10 | Reactivation (SA only) restores sign-in but **no** membership, role or primary department (D-15, D-8a) | as stated | AUTH-004 |
| T-AUTH-11 | `POST /auth/logout` → same token reused | 403 `SESSION_ENDED`; `auth.logout` audited | AUTH-005 |
| T-AUTH-12 | Provisioning: IdP failure leaves PENDING; retry is idempotent (finds the existing IdP user by attribute) | as stated | AUTH-003 |
| T-AUTH-13 | Real Keycloak e2e: login through the test realm; brute-force lockout after N failures; OTP required for MFA group members (**OTP part moved to SEC-MFA, D-9**) | pass | AUTH-001, AUTH-009 |
| T-AUTH-14 | JWKS unavailable with an empty cache → 503, never 200 | fail closed | NFR-REL-003 |

## 7. Department, case, document, versioning, audit and API tests

### 7.1 Departments and users

| ID | Scenario | Req |
|---|---|---|
| T-DEPT-01 | SA creates and updates a department; duplicate code or name → 409; code is immutable | DEPT-001, DEPT-002 |
| T-DEPT-02 | Add and end membership; ending revokes department roles and clears the primary department; affected case assignments returned | DEPT-003 |
| T-DEPT-03 | DA1 provisions new users into D1 and updates users of D1 only (P-14); D2 → 403/404; **no DA deactivates any user (403, D-8)** | DEPT-004, DEPT-005 |
| T-DEPT-04 | Deactivating a department keeps memberships and role rows (and, from Phase 7, cases, documents and versions; row counts unchanged), blocks new memberships, grants and cases (409 `DEPARTMENT_INACTIVE`), and removes DA powers there | DEPT-006 |
| T-USER-01 | Provision user: rows, Keycloak create called with the correct attribute, audit events | AUTH-003, DEPT-003 |
| T-USER-02 | Role grant and revoke produce audit with before and after | RBAC-002, RBAC-008 |

### 7.2 Cases

| ID | Scenario | Req |
|---|---|---|
| T-CASE-01 | IO1 creates a case in D1 → 201, status NEW, reference format, creator is automatically `LEAD_INVESTIGATOR` (only membership row), history and audit present | CASE-001…005, Q-01 |
| T-CASE-01b | Body contains `leadUserId` (any value) → 400 forbidden property; no case created | Q-01 |
| T-CASE-02 | PO, FE, PR, CA, SA, AUD cannot create cases; IO1 cannot create in D2 | CASE-001 |
| T-CASE-03 | Validation: missing title, overlong fields, inactive category | CASE-003 |
| T-CASE-04 | Fault injection after the lead insert → full rollback (no case, counter unchanged, no audit SUCCESS) | CASE-017 |
| T-CASE-05 | Update with `If-Match`: stale → 412; missing → 428 | CASE-007 |
| T-CASE-06 | Status transitions valid and invalid; concurrent transitions → exactly one succeeds | CASE-008 |
| T-CASE-07 | Add several members; change role (old row closed, new row inserted); remove; cannot remove the lead; swap lead atomically | CASE-009, CASE-010 |
| T-CASE-08 | Concurrent add of the same user → one 201, one 409 | CASE-010 |
| T-CASE-09 | Every assignment change appears in `case_events` and `audit_events` | CASE-011, CASE-014 |
| T-CASE-10 | Search, filter, sort, paginate: each filter, invalid sort → 400, limit > 100 → 400 | CASE-013, API-005 |
| T-CASE-11 | Archive (only CLOSED), reopen (DA only, reason required) | CASE-015 |
| T-CASE-12 | After archiving: documents and objects unchanged and still downloadable by members | CASE-016 |
| T-CASE-13 | On a CLOSED case and on an archived case: add member, change role, create grant, upload, edit metadata → 409 `CASE_READ_ONLY`; remove member → 204 and revoke grant → 200, both audited; members still view and download | Q-04, Q-32 |
| T-CASE-14 | Reopen by DA of another department → 403/404; by DA1 without reason → 422 `REASON_REQUIRED`; with reason → status UNDER_INVESTIGATION, `case.reopen` audit with reason | Q-04 |

### 7.3 Documents, files and versions

| ID | Scenario | Req |
|---|---|---|
| T-DOC-01 | Upload a valid PDF, JPEG, PNG, DOCX and DOC → 201; object present in evidence at the expected key pattern; metadata, hash and size correct; no binary in PostgreSQL (no bytea columns) | DOC-001…008 |
| T-DOC-02 | Invalid uploads: `.exe` renamed `.pdf`; PNG bytes with `.jpg`; declared MIME conflicts; empty file; over limit; DOCM renamed DOCX; zip-bomb-ratio DOCX; two files; field after file; SVG; HTML | DOC-005 |
| T-DOC-03 | Document IDs and version IDs are UUIDs and unique; document numbers sequential per case under concurrency | DOC-002 |
| T-DOC-04 | Category required and active; a new category works without a migration | DOC-009 |
| T-DOC-05 | Metadata view and list filters (category, uploader, date range, status, q) and pagination | DOC-010, DOC-013 |
| T-DOC-06 | Preview inline PDF/JPEG/PNG with CSP sandbox and nosniff headers; DOCX inline → 415; `filename*` encoding | DOC-011 |
| T-DOC-07 | Download: bytes' SHA-256 equals the stored hash and the `X-Content-SHA256` header | DOC-012 |
| T-DOC-08 | Version 2 upload: version 1 row and object byte-identical afterwards (hash re-computed); new key; `current_version_id` → v2; v1 still downloadable | DOC-015, DOC-016, DOC-017 |
| T-DOC-09 | Stale `expectedCurrentVersionNumber` → 409; two concurrent version uploads → one 201, one 409; numbers never duplicated | DOC-017 |
| T-DOC-10 | Duplicate upload of the same bytes in the same case → 201 with `duplicateWarnings` | DOC-019 |
| T-DOC-11 | `DELETE /documents/{id}` → 405 + `document.delete_attempt` audit | PRD §2.3 |
| T-DOC-12 | With the app's object-store credentials: DeleteObject, PutObjectRetention with bypass, ListBucket on evidence → AccessDenied | DOC-016, NFR-SEC-005 |
| T-DOC-13 | 200 MiB streamed upload (limit raised in test): backend RSS growth stays below a bound (e.g. < 64 MiB) | NFR-PERF-003 |
| T-DOC-14 | With `SCAN_MODE=required`: EICAR → 422 and nothing in evidence; scanner down → 503 | DOC-020 |

### 7.3a Court document grants (Q-03, approved)

| ID | Scenario | Req |
|---|---|---|
| T-GRANT-01 | LEAD creates a grant without `expiresAt` → 400 `EXPIRY_REQUIRED`; with `expiresAt` < now + 1 h or > now + `GRANT_MAX_DAYS` → 422 `EXPIRY_OUT_OF_RANGE`; without reason → 422 | Q-03, Q-31 |
| T-GRANT-02 | Valid grant → 201; `document.grant_create` audit records grantee, document, expiry and reason; CA-x can preview and download Doc-A only | Q-03 |
| T-GRANT-03 | Grant to a user who is not an active `RESTRICTED_VIEWER` member of the case → 422 `GRANTEE_NOT_RESTRICTED_VIEWER`; duplicate open grant → 409 `GRANT_ALREADY_ACTIVE`; grant on an archived document → 409 `DOCUMENT_ARCHIVED` | Q-03 |
| T-GRANT-04 | CONTRIBUTOR, REVIEWER, RESTRICTED_VIEWER, DA (non-member) attempt create or revoke → 403 (or 404 where the case is invisible); INVESTIGATOR creates → 403 | Q-03, Q-30 |
| T-GRANT-05 | LEAD revokes → 200 + `document.grant_revoke`; INVESTIGATOR revokes → 200; second revoke → 409 `GRANT_ALREADY_REVOKED`; revoke of an expired grant → 409 `GRANT_ALREADY_EXPIRED`; CA-x then gets 404 and a DENIED `GRANT_REVOKED` audit | Q-03, Q-30 |
| T-GRANT-06 | Clock moved past `expires_at` (sweep not yet run) → CA-x gets 404 and DENIED `GRANT_EXPIRED` audit | Q-03, AD-16 |
| T-GRANT-07 | Sweep run twice and concurrently from two app instances → exactly one `document.grant_expired` (actor SYSTEM) per expired grant; `expiry_recorded_at` set once | AD-16 |
| T-GRANT-08 | Re-grant after expiry before the sweep ran → the create transaction records the old expiry first, then inserts → 201; both events in audit order | Q-03 |
| T-GRANT-09 | Remove CA-x from the case → all CA-x grants in that case revoked with `MEMBER_REMOVED`, one audit per grant | Q-03 |
| T-GRANT-10 | Route-coverage test confirms no route can change `expiresAt` (no PATCH/PUT on grants); DB: app role cannot UPDATE `expires_at`, `document_id`, `grantee_user_id` (column grants) | Q-03, I-14 |
| T-GRANT-11 | Grant covers all versions of the document, including versions uploaded after the grant (scope per Q-35 proposal) | Q-35 |

### 7.4 Audit

| ID | Scenario | Req |
|---|---|---|
| T-AUD-01 | For every action in the catalogue (AUDIT_AND_SECURITY_DESIGN §2.2), triggering it yields exactly one event with correct actor, action, resource, outcome and context | AUD-001, AUD-002, AUD-004, NFR-SEC-006 |
| T-AUD-02 | `occurred_at` comes from the DB; it cannot be supplied | AUD-003 |
| T-AUD-03 | Preview and download produce events; with the audit insert forced to fail → 503 and zero bytes sent | AUD-005 |
| T-AUD-04 | Denials (403/404) audited with reason codes; 401 floods are aggregated (100 bad tokens from one IP → 1–2 rows) | AUD-006 |
| T-AUD-05 | Covered by T-DB-02/03, plus: there are no mutating audit endpoints (route-table check) | AUD-007 |
| T-AUD-06 | `/audit-events` filters and cursor pagination; `audit.query` audited | AUD-008 |
| T-AUD-07 | Log and audit capture scan: after a full test run, search the captured application logs and the `audit_events` table for the test tokens, client secrets, object-store keys and a canary string embedded in an uploaded document → zero matches | AUD-009 |

### 7.5 API conventions

| ID | Scenario | Req |
|---|---|---|
| T-API-01 | Generated OpenAPI matches the API_DESIGN route inventory (route, method, permission tag) | API-001, API-006 |
| T-API-02 | Unknown properties and query parameters → 400; length limits; invalid UUIDs → 400 before DB access | API-002 |
| T-API-03 | Every error status returns `application/problem+json` with `code` and `requestId` | API-003 |
| T-API-04 | Forced internal error (Prisma, S3) → 500/503 body has no stack, SQL, bucket name or hostname | API-007 |
| T-API-05 | Every list endpoint rejects `limit` > max and has a default | API-005, NFR-PERF-002 |

### 7.6 Object-store conformance suite (DOCUMENT_STORAGE_DESIGN §13)

Runs against any candidate provider during the Q-06 evaluation spike, then permanently in CI against the selected provider. Uses the backend's real S3 client configuration and the identities of DOCUMENT_STORAGE_DESIGN §6. A failure of any test maps to a must-have criterion and disqualifies a candidate.

| ID | Scenario | Criterion |
|---|---|---|
| T-STORE-01 | PutObject, GetObject, HeadObject, ListObjectsV2 on staging via AWS SDK v3 with the configured endpoint and path style | M1 |
| T-STORE-02 | Multipart upload of 200 MiB in parts; abort; list parts | M1 |
| T-STORE-03 | Server-side CopyObject staging → evidence returns a `VersionId`; GetObject with that `VersionId` and with a byte range returns the right bytes | M1, M2 |
| T-STORE-04 | Overwrite the same evidence key → a new version ID; the old version is still readable by ID and byte-identical | M2 |
| T-STORE-05 | Evidence bucket created with Object Lock; bucket default retention GOVERNANCE applied to new versions without per-request headers | M3 |
| T-STORE-06 | Ops identity without bypass: DeleteObject on a locked version → AccessDenied; with `s3:BypassGovernanceRetention` and the bypass header → allowed | M3 |
| T-STORE-07 | App identity on evidence: DeleteObject, DeleteObject with bypass header, PutObjectRetention, ListObjects → AccessDenied; PutObject/CopyObject/GetObject → allowed | M4 |
| T-STORE-08 | App identity on staging: put, get, delete allowed; no access to any other bucket | M4 |
| T-STORE-09 | Staging lifecycle: expiration of objects and abort of incomplete multipart uploads configured and reported by GetBucketLifecycleConfiguration (expiry effect verified with a shortened rule where the provider supports it) | M5 |
| T-STORE-10 | Replication or backup to a second target preserves all versions and version-to-content mapping | M9 |
| T-STORE-11 | `x-amz-checksum-sha256` on PutObject: wrong checksum rejected; correct checksum accepted (scored, not disqualifying) | S1 |
| T-STORE-12 | Container restart: all objects, versions and retention settings survive; health endpoint reports ready | M8, S5 |

## 8. Security tests

| ID | Test | Req |
|---|---|---|
| T-SEC-01 | Token attack suite (T-AUTH-02…05) | AUTH-006 |
| T-SEC-02 | IDOR sweep (T-AUTHZ-01 generated suite + T-AUTHZ-02…06, 23) | DOC-014, RBAC-004/005 |
| T-SEC-03 | Upload attack suite (T-DOC-02, 14) | DOC-005, DOC-020 |
| T-SEC-04 | `npm audit` / OSV scan with no high or critical findings unaccepted; `gitleaks` with no findings | NFR-SEC-003 |
| T-SEC-05 | Rate limits: exceeding each bucket → 429 | PRD §4.4 |
| T-SEC-06 | Security headers on API and content responses | DOC-011 |
| T-SEC-07 | OWASP ZAP baseline scan against a staging deployment (pre-release) | NFR-SEC-* |
| T-SEC-08 | Production configuration check: TLS on the proxy, HSTS, Keycloak HTTPS issuer, bucket encryption status, encrypted volumes (deployment checklist, evidence attached to the release) | NFR-SEC-001, NFR-SEC-002 |
| T-SEC-09 | Production realm export: no direct-access-grant client, PKCE required, registration off | AUTH-001 |

## 9. Failure and recovery tests

| ID | Fault | Expected | Req |
|---|---|---|---|
| T-FAIL-01 | Storage error mid-stream (staging) | 503; no DB rows; multipart aborted; audit FAILURE | DOC-018, NFR-REL-002 |
| T-FAIL-02 | Validation rejection after staging | 415; staging object removed; no rows | DOC-018 |
| T-FAIL-03 | Copy to evidence fails | 503; no rows; nothing in evidence | DOC-018 |
| T-FAIL-04 | DB commit fails after copy | 503; no rows; orphan logged; reconciliation reports exactly that object | DOC-018, NFR-REL-002 |
| T-FAIL-05 | Client disconnects mid-upload | Multipart aborted; no rows | NFR-REL-002 |
| T-FAIL-06 | DB down | Readiness fails; API 503; no storage writes | NFR-REL-003 |
| T-FAIL-07 | Object store down | Uploads and downloads 503 before any byte; metadata endpoints OK | NFR-REL-003 |
| T-FAIL-08 | Keycloak Admin down during provision and deactivate | PENDING + retry works; deactivation effective in the DB with `idpSyncPending` | NFR-REL-003, AUTH-007 |
| T-FAIL-09 | Backup → wipe → restore drill: DB restored, evidence restored, reconciliation reports 0 missing, sample hashes match | NFR-REL-004 |
| T-FAIL-10 | Transaction retry: forced serialization failure retried once then succeeds; not retried for other errors | NFR-REL-001 |

## 10. End-to-end workflows (backend)

| ID | Workflow (SCOPE §4) | Steps | Req |
|---|---|---|---|
| T-E2E-A | User access | Bootstrap SA → create D1 → provision DA1 → DA1 provisions IO1 → IO1 logs in (test realm) → `/me` | AUTH-*, DEPT-* |
| T-E2E-B | Create case | IO1 creates C1 → history and audit present | CASE-001…005, 014, 017 |
| T-E2E-C | Assign members | IO1 adds PO1 (CONTRIBUTOR) and PR-x (REVIEWER, cross-department) | CASE-009…011 |
| T-E2E-D | Upload | PO1 uploads a PDF → appears in the list | DOC-001…009 |
| T-E2E-E | Retrieve | PR-x previews and downloads → access history shows both | DOC-011, 012, AUD-005 |
| T-E2E-F | New version | IO1 uploads v2 → v1 preserved, v2 current | DOC-015…017 |
| T-E2E-G | Negative | IO2 (D2) cannot see any of the above; SA cannot read documents; AUD reads the full trail | CASE-012, DOC-014, AUD-008 |

## 11. Non-functional coverage not provided by the backend

| Requirement | Status |
|---|---|
| NFR-UX-001…004 | **Frontend phases (11–13).** The backend supports them through consistent problem details, field-level errors and pagination metadata. Their tests (Playwright) will be specified with the frontend design. Recorded as a known, intended gap in TRACEABILITY_MATRIX |
| NFR-PERF-004 | Needs an agreed V1 test workload, which the sources do not define (**Q-29**). A load test (Jest-driven script with concurrent Supertest agents, or `autocannon` as a dev dependency if approved) is planned for Phase 10 once the workload is agreed |
| NFR-MAINT-001/002/004 | CI checks: boundary lint (T-MAINT-01), `tsc --strict` (T-MAINT-02), coverage gates (T-MAINT-04) |

## 12. CI pipeline (proposed order)

1. Lint (boundaries, no unsafe raw SQL) and typecheck (strict).
2. Unit tests.
3. Start the compose `test` profile → migrations → DB tests → integration and API tests (including the authorization sweep).
4. OpenAPI contract check.
5. Dependency and secret scans.
6. **Nightly:** e2e with real Keycloak, ClamAV tests, failure suite, performance smoke.
7. **Pre-release:** restore drill, ZAP baseline, production configuration checklist.

## 13. Phase 6 actual results (final verification, 2026-12-07)

Every suite runs through the launcher, `node tools/test-stack/test-stack.mjs run <suite>`. The launcher keeps the complete, unfiltered output in the git-ignored folder `tools/test-stack/logs/<suite>-<timestamp>.log`. Runner: `node:test`; Node v24.15.0.

| Suite | Target | Result |
|---|---|---|
| `database-typecheck`, `backend-typecheck` | — | PASSED |
| `backend-unit` | none | **50/50 PASSED** (T-AUTHZ-U01…U21, U22a–d PENDING-no-bypass code checks, B-AUD-U01…U09 audit metadata limits incl. Unicode) |
| `database` | `abhilekh_phase6_migration_test` | **32 PASSED, 1 SKIPPED** (GATE-3 atomicity: proved before the migration was applied; not repeatable without a reset) |
| `database-drift`, `database-migrate-status` | test shadow / test DB | PASSED (no difference; up to date) |
| `backend-e2e` (full; real test Keycloak, realm `abhilekh-test`) | `abhilekh_phase6_migration_test` | **112/112 PASSED** (2026-12-08, after the Unicode fix; includes T-DEPT-E02b…E02f) |
| `sa-isolation-migrate-status` | `abhilekh_phase6_sa_isolation_test` | PASSED |
| `backend-e2e-sa-isolation` (real test Keycloak) | `abhilekh_phase6_sa_isolation_test` | **9/9 PASSED** |

**What the full `backend-e2e` run includes:**
- Phase 5 regression: B-AUTH-01…13 and 08b, B-E2E-01…11, B-DEP-01…08, B-RES-01…06.
- Real Keycloak: B-KC-01…10, plus the new B-KC6-01…06:
  - email saga and conflict;
  - credential reset without SMTP, and against a disabled account;
  - D-12b on the real attribute search;
  - re-sync after drift;
  - BL-P5-09 outage;
  - BL-P5-11 CLI.
- Phase 6 suites: T-AUTHZ-E01…E06, T-AUTHZ-20, T-MATRIX-E (9 personas × 21 routes), T-DEPT-E01…E09, T-USER-E01…E09, T-ROLE-E01/E02.
- Final-verification acceptance tests T-ACC-01…08:
  - D-15 `membership_end` rows;
  - unaudited state conflicts;
  - BL-P5-10;
  - `idpSyncPending`;
  - credential-reset mapping;
  - the MULTI persona;
  - primary-department neutrality;
  - `total` equals the pageable rows.

**Isolated Super Admin database (`abhilekh_phase6_sa_isolation_test`):** this is a separate database on the same test server (port 5433, `cluster_name=abhilekh-test`). It is created only by `test-stack.mjs create-sa-isolation-db --confirm`, migrated through the guarded `sa-isolation-migrate-deploy`, and kept between runs. Before each test it is neutralised: every live user is deactivated through the G-2-compliant path. Nothing is dropped or truncated. Tests T-SA-01…09 cover:
- bootstrap success;
- an ACTIVE or PENDING Super Admin blocking a second bootstrap;
- an existing username or email being refused;
- concurrent bootstraps;
- a Keycloak failure leaving a recoverable PENDING user, then retry;
- no secret in the CLI output;
- the last Super Admin protected;
- mutual deactivation and mutual revocation races, 6 rounds each, with exactly one success. Every loser is refused by the lock: 409 `LAST_SUPER_ADMIN`.

**Not run:**
- the credential-reset **success** path, which needs SMTP (BL-P5-12, Phase 10);
- the tests scheduled for Phases 7–9 (see the note at the top of this document).
