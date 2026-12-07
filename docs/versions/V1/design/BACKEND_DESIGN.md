# ABHILEKH V1 — Backend Design (NestJS)

**Status:** REVISED 2026-12-03 after approval of Q-01–Q-06 (Q-06 provider selection still open) — awaiting approval of the revised design. No code is created until approval.
**Runtime:** Node.js 24 LTS · NestJS 11 · TypeScript (strict) · Prisma ORM (major version confirmed in spike Q-28) · Express platform.
Versions are pinned exactly in `package.json` / lockfile at Phase 4. The exact patch versions are verified then, not assumed here.

**Implementation status (2026-12-05): Phase 4 foundation implemented and verified** (`backend/`, 33 tests; `backend/README.md`).

- **Done:** `config`, `common` (Problem Details filter, domain errors, request context and request ID, validation pipe, response headers), `database` (`PrismaService` over the `database/` package), `storage` (the `EvidenceStore` from the `storage/` package), logging, `health`.
- **Pinned versions:** NestJS 11.2.12, `@nestjs/swagger` 11.4.8, `nestjs-pino` 5.3.2, `zod` 4.6.7, `class-validator` 0.15.1. NestJS 12 exists; adopting it needs an explicit decision.
- **Deviations from this document** (reasons in `backend/README.md` B-03…B-08):
  - the Prisma schema and migrations stay in `database/`, not `backend/prisma/` (§4);
  - tests use `node:test` on `tsc` output, not jest (§4);
  - one root `.env` instead of `backend/.env.example`;
  - problem `type` values are URNs.
- **Readiness resilience (Phase 4 review):** bounded retries for transient dependency failures only, plus a logged startup grace that never reports ready early (`HEALTH_CHECK_RETRIES`, `HEALTH_STARTUP_GRACE_MS`; B-09).
- **Phase 5 (2026-12-05), authentication and users:** `security/auth` (global `JwtAuthGuard` + `ActorGuard`, `TokenVerifier` with `jose`, `ActorResolver`, `/me`, `/auth/logout`, observed sessions), a minimal `security/audit` writer, `platform/identity-provider` (Keycloak Admin adapter), `modules/users` (`UserProvisioningService`) and an operator CLI. 62 backend tests. Decisions B-13…B-24 in `backend/README.md`. Deviations: the `/users` HTTP API is deferred to Phase 6 (it needs `PermissionGuard`); `@Public` lives in `platform/common/http` so health can use it without a platform → security import.
- **Not yet built:** `PermissionGuard` and policies (§7, Phase 6), throttling, `TransactionRunner`, the audit query API, the ESLint boundary rules (§3), and all business modules.
- **Phase 6 (design approved 2026-12-06/07; implementation plan C13-12 approved 2026-12-07; recorded here in M0):** see [PHASE_6_FINAL_DESIGN_PROPOSAL.md](PHASE_6_FINAL_DESIGN_PROPOSAL.md) §9, §11, §12. In short:
  - new code under `security/authorization/` (permission catalogue with scope types, `PERMISSION_MATRIX`, `CASE_ROLE_MATRIX`, eligibility function, `PermissionGuard`, `@RequirePermission`, `AdminPolicy`, the Super Admin lock helper) and `modules/departments/`; `modules/users/` gains the HTTP API and `RoleAssignmentService`;
  - `ActorResolver` loads active grants and memberships, plus a read-only set for inactive departments (D-3); `TokenVerifier` rejects tokens without `sid` (**D-12a**); provisioning retry links an existing Keycloak account only on username **and** email match (**D-12b**);
  - **Super Admin bootstrap is a server-side CLI command only** (`npm run users -- bootstrap-super-admin`, **D-7, D-7a/b/c**), never an HTTP route;
  - the `mfa-required` group sync is **not** built in Phase 6 (D-9, SEC-MFA);
  - **tests keep `node:test`** (B-06, accepted deviation; Supertest allowed under it; no Jest migration);
  - every Phase 6 database and integration test runs on the isolated test stack ([PHASE_6_TEST_ISOLATION_DESIGN.md](PHASE_6_TEST_ISOLATION_DESIGN.md)).

---

## 1. Design goals

1. One deployable (AD-01), with module boundaries strong enough that splitting one out later would be mechanical.
2. Authorization and audit cannot be forgotten: they are enforced by global guards, by tests that enumerate routes, and by transaction helpers that require an audit entry.
3. Explicit over clever: plain services and Prisma, no generic repository layer, no CQRS, no event bus in V1.
4. Uploads and downloads are streamed. Large files never sit in memory (NFR-PERF-003).

## 2. Modules and responsibilities

| Module | Responsibility | Main providers | Exports |
|---|---|---|---|
| `config` | Load and validate environment config at startup (fail fast). Typed accessors | `AppConfigService` | config service |
| `common` | Problem Details errors, exception filter, pagination DTOs, sort parser, request-context (AsyncLocalStorage), ID validation pipes, filename sanitizer | `RequestContext`, `ProblemExceptionFilter` | utilities |
| `database` | `PrismaService` (app role), `TransactionRunner` (`runInTransaction(fn, {isolation, timeout})`), Prisma error → domain error mapping | `PrismaService`, `TransactionRunner` | both |
| `health` | `/health/live`, `/health/ready` (DB, object store, JWKS reachability; ClamAV if enabled) | `HealthController` | — |
| `auth` | JWT validation (`JwtAuthGuard`), JWKS client, `ActorResolver`, `ActorGuard`, `/me`, `/auth/logout`, `auth_sessions` handling | guards, `ActorResolver` | guards, `@CurrentActor()` |
| `authorization` | `PERMISSION_MATRIX`, `PermissionGuard`, `@RequirePermission`, `@Public`, `PolicyService` (`AdminPolicy`, `CasePolicy`, `DocumentPolicy`), `AuthorizedQueryBuilder`, eligibility evaluation | as listed | policies, decorators |
| `audit` | `AuditService.record(tx, event)` (inside a transaction), `recordOutsideTransaction(event)`, metadata sanitizer, `AuditQueryService` + `AuditController` | `AuditService` | `AuditService` |
| `identity-provider` | Keycloak Admin REST adapter: create user, find by attribute, enable/disable, logout sessions, execute-actions email, identity re-sync (BL-P5-01). (`mfa-required` group sync: SEC-MFA, D-9, not Phase 6.) Token caching for the service account | `KeycloakAdminClient` (interface `IdentityProviderPort`) | port |
| `storage` | S3 adapter (AWS SDK v3): streaming multipart upload to staging, server-side copy to evidence, get object stream, head, delete-from-staging. Bucket names from config | `ObjectStorageService` (interface `ObjectStoragePort`) | port |
| `malware-scan` | `MalwareScannerPort`: `ClamAvScanner` (clamd INSTREAM over TCP) or `DisabledScanner`, selected by config (Q-08) | scanner | port |
| `reference-data` | Roles (read, Phase 6), case categories (Phase 7), document categories (Phase 8) (CRUD-lite, no delete; D-16) | services + controllers | `CategoryLookupService` |
| `users` | Provisioning, profile management, activation and deactivation, role assignment and revocation | `UsersService`, `UserProvisioningService`, `RoleAssignmentService` | lookups |
| `departments` | Department CRUD-lite, deactivation, memberships | `DepartmentsService`, `MembershipsService` | `DepartmentLookupService` |
| `cases` | Case CRUD-lite, reference generation, status machine, archive and reopen, members and lead, case history, eligible-member search | `CasesService`, `CaseMembersService`, `CaseReferenceService`, `CaseHistoryService`, `CaseAccessService` | `CaseAccessService`, `CaseHistoryService.append(tx, …)` |
| `documents` | Upload pipeline, file inspection, document metadata, versions, content streaming, access grants (Q-03), access history, duplicate detection | `DocumentUploadService`, `FileInspectionService`, `DocumentsService`, `DocumentVersionsService`, `DocumentContentService`, `DocumentGrantsService`, `GrantExpirySweeper` (AD-16, `@nestjs/schedule` interval) | — |

**Not created in V1:** notification, workflow, search-engine, queue, AI, integrity/blockchain modules.

## 3. Dependency boundaries

The allowed imports are shown in SYSTEM_ARCHITECTURE §4. They are enforced by `eslint-plugin-boundaries` (or an equivalent `no-restricted-imports` configuration) in CI:

- `platform/*` (config, common, database, storage, identity-provider, malware-scan, health) → no imports from `modules/*`.
- `security/*` (auth, authorization, audit) → platform only (authorization reads membership tables through Prisma, read-only).
- `modules/*` → platform, security, and **only the exported services** of other modules (`cases` → `departments` lookup; `documents` → `CaseAccessService`, `CaseHistoryService`).
- Controllers never touch Prisma. Services own their tables. Cross-module writes only happen through exported service methods that accept a transaction client `tx`.

## 4. Proposed directory structure

```text
backend/
├── package.json · tsconfig.json (strict) · nest-cli.json · .eslintrc   # tests: node:test (B-06, accepted deviation; no jest.config.ts)
├── .env.example                      # no secrets
├── prisma/
│   ├── schema.prisma                 # Phase 2 output (after approval)
│   ├── migrations/                   # generated + hand-written SQL sections
│   └── seed/
│       ├── reference.seed.ts         # roles, categories — all environments, idempotent
│       └── dev.seed.ts               # synthetic demo data — development only
├── scripts/
│   ├── bootstrap-super-admin.ts      # superseded: bootstrap is the Users CLI command `bootstrap-super-admin` (D-7)
│   └── storage-reconcile.ts          # orphan report (DOCUMENT_STORAGE_DESIGN §8)
├── src/
│   ├── main.ts                       # bootstrap, security middleware, Swagger (non-prod or protected)
│   ├── app.module.ts
│   ├── platform/
│   │   ├── config/                   # env schema (zod), AppConfigService
│   │   ├── common/                   # errors/, filters/, pagination/, context/, pipes/, validation/
│   │   ├── database/                 # prisma.service.ts, transaction-runner.ts, prisma-error.mapper.ts
│   │   ├── storage/                  # object-storage.port.ts, s3-object-storage.service.ts
│   │   ├── identity-provider/        # identity-provider.port.ts, keycloak-admin.client.ts
│   │   ├── malware-scan/             # scanner.port.ts, clamav.scanner.ts, disabled.scanner.ts
│   │   └── health/
│   ├── security/
│   │   ├── auth/                     # jwt-auth.guard.ts, actor.resolver.ts, actor.guard.ts, me.controller.ts, auth.controller.ts
│   │   ├── authorization/            # permissions.ts, permission-matrix.ts, case-role-matrix.ts, permission.guard.ts,
│   │   │                             # decorators/, policies/{admin,case,document}.policy.ts, authorized-query.builder.ts
│   │   └── audit/                    # audit.service.ts, audit-actions.ts, metadata-sanitizer.ts, audit.controller.ts, dto/
│   └── modules/
│       ├── reference-data/
│       ├── users/                    # controllers/, services/, dto/
│       ├── departments/
│       ├── cases/
│       └── documents/                # upload/, inspection/, content/, versions/, grants/
└── test/
    ├── unit/ (co-located *.spec.ts is also allowed)
    ├── integration/                  # real Postgres + the selected S3-compatible object store, mocked JWKS
    ├── e2e/                          # Supertest against the full app
    └── support/                      # token factory (test JWKS), data factories, db reset (owner role)
```

## 5. Controllers, services and DTOs

**Controller rules:**

- One controller per resource (`CasesController`, `CaseMembersController`, `DocumentsController`, `DocumentVersionsController`, `DocumentContentController`, …).
- Each handler declares `@RequirePermission(...)` (or `@Public()`), Swagger annotations, typed DTOs, and `ParseUUIDPipe({version: '4'})` on every ID parameter. Invalid UUIDs return 400 before any DB access.
- Controllers map DTO → service command → response DTO. **Prisma entities are never returned directly**; response mappers choose the fields explicitly. This stops new columns, such as storage keys, from leaking.

**Validation:**

- Global `ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true, transformOptions: { enableImplicitConversion: false } })` with `class-validator`.
- Strings: `@IsString()`, `@MaxLength(n)` matching the DB limits, trimmed through `@Transform`, `@Matches` for codes.
- Enums: `@IsEnum`. IDs: `@IsUUID('4')`. Dates: ISO-8601 strings with `@IsISO8601({strict: true})`.
- List queries: `limit` 1–100 (default 20), `offset` 0–10 000 (deeper offsets → use filters), `sort` parsed against a per-endpoint allow-list.
- Multipart uploads are validated by a custom streaming parser (§10), not by `ValidationPipe`.

**Services** contain the business logic and call `PolicyService` explicitly after loading resources. Example (pseudo-code, for illustration only):

```text
updateCase(actor, caseId, dto, ifMatchVersion):
  run transaction:
    case = tx.case.findUnique(caseId)                    → null ⇒ NotVisible
    decision = casePolicy.can(actor, 'case:update', case)  → NotVisible/Forbidden ⇒ throw
    assertCaseWritable(case)                              → 409 CASE_READ_ONLY
    validate category active
    updated = tx.case.updateMany({id, rowVersion: ifMatchVersion}, {..., rowVersion: +1})
    updated.count == 0 ⇒ 412 PRECONDITION_FAILED (stale)
    caseHistory.append(tx, CASE_UPDATED, diff)
    audit.record(tx, case.update SUCCESS, {changedFields})
```

## 6. Prisma integration

- `PrismaService extends PrismaClient`, connected on module init and disconnected on shutdown (`enableShutdownHooks`). Runtime credentials: `abhilekh_app` (DATABASE_URL). Migration credentials: `abhilekh_owner` (MIGRATION_DATABASE_URL), used only by CLI scripts.
- Connection pool sized by config (default 10) [ASSUMPTION].
- `TransactionRunner.run(fn, opts)` wraps `prisma.$transaction(async tx => fn(tx), { isolationLevel: ReadCommitted, maxWait: 2000, timeout: 5000 })`. It retries **only** serialization and deadlock errors (P2034 / SQLSTATE 40001, 40P01), at most 2 times with jitter.
- Row locks: `tx.$queryRaw\`SELECT id FROM cases WHERE id = ${id} FOR UPDATE\``. Tagged templates only. **`$queryRawUnsafe` and `$executeRawUnsafe` are forbidden by lint rule.**
- Error mapping: P2002 (unique) → 409 with a domain-specific code (e.g. `CASE_MEMBER_ALREADY_ACTIVE`); P2003 (FK) → 422; P2025 (not found) → 404; check-constraint violations (P2004/raw 23514) → 422; anything else → 500 with no detail.
- Prisma query logging is disabled in production (queries can contain parameter values).

## 7. Authentication and authorization guards

Order of global guards (registered as `APP_GUARD` in this order):

1. `ThrottlerGuard`: rate limits (AUDIT_AND_SECURITY_DESIGN §9).
2. `JwtAuthGuard`: skipped for `@Public()`. Validates the token (AUTHORIZATION_DESIGN §2.3) and puts claims on the request.
3. `ActorGuard`: resolves the actor (AUTHORIZATION_DESIGN §2.4). Rejects missing or inactive users. Rejects ended sessions. Touches `last_seen_at` / `auth_sessions` (throttled, so not every request writes).
4. `PermissionGuard`: requires `@RequirePermission` metadata (deny if absent, P-12) and runs the role-layer check. When the route names a department, it also checks the permission in **that** department (P-13); otherwise `AdminPolicy` does so after loading the target (Phase 6).

`ActorGuard` admits only ACTIVE users, so `PENDING_PROVISIONING` and DEACTIVATED users never reach a Phase 6 route.

Resource checks are done in services through `PolicyService` (§5). Decorators: `@Public()`, `@RequirePermission(Permission.CaseUpdate)`, `@CurrentActor()`.

## 8. Exception handling and error format

- A single global `ProblemExceptionFilter` produces RFC 9457 `application/problem+json` (shape in API_DESIGN §1.5).
- Domain errors: `DomainError(code, httpStatus, safeDetail, fieldErrors?)`. Subclasses `NotVisibleError` (404), `ForbiddenError` (403), `ConflictError` (409), `PreconditionFailedError` (412), `ValidationError` (400/422), `PayloadTooLargeError` (413), `UnsupportedMediaError` (415), `DependencyUnavailableError` (503).
- Unknown errors → 500 `INTERNAL_ERROR` with only `requestId`. The stack trace goes to the server log, never to the response (API-007).
- `NotVisibleError` / `ForbiddenError` trigger `audit.recordOutsideTransaction(... DENIED ...)` in the filter, using context the service placed in `RequestContext` (action, resource, case and document IDs).
- Failures of mutating operations after authorization (validation of uploaded files, storage failure) are recorded as outcome `FAILURE` the same way.

## 9. Transaction management

| Operation | Transaction scope | Locks / concurrency | Notes |
|---|---|---|---|
| Create case | counter upsert → insert case → insert creator as `LEAD_INVESTIGATOR` in `case_members` → `case_events` → `audit_events` | Counter row lock (department, year) | CASE-017. The creator is always the lead (Q-01); there is no nomination input |
| Update case metadata | update with `row_version` → history → audit | Optimistic (`If-Match`) | 412 on stale |
| Status change, archive, reopen | `SELECT … FOR UPDATE` on case → validate transition from **locked** state → update → history → audit | Pessimistic | Prevents two racing transitions |
| Add, remove or change member | Lock case row (`FOR UPDATE`) → eligibility check → insert/close rows → history → audit | Pessimistic + partial unique indexes | P2002 → 409 |
| Swap lead | Lock case → close old lead row → insert new lead row (old lead becomes INVESTIGATOR unless told otherwise) → history → audit | Same | Keeps "exactly one lead" |
| Upload new document (DB part) | Lock the case with `SELECT … FOR UPDATE` → re-check policy and writability against the **locked** row → increment `document_counter` → insert document → insert version → history → audit | Case row lock (exclusive, held for milliseconds). `FOR SHARE` followed by an update is deliberately **not** used: two concurrent uploads would deadlock when upgrading the lock | Storage work happens **before** the transaction (DOCUMENT_STORAGE_DESIGN §4). Serializes against archive and close transitions, which lock the same row |
| New version (DB part) | Lock document `FOR UPDATE` → check `latest_version_number == expectedCurrentVersionNumber` (else 409 `VERSION_CONFLICT`) → insert version N+1 → update document current/latest → history → audit | Pessimistic | Never overwrites. Rejects stale clients |
| Archive or restore document | Lock document → state check → update → history → audit | Pessimistic | |
| Role assignment or revoke | **Revoking `SUPER_ADMIN`: `pg_advisory_xact_lock(SUPER_ADMIN_LOCK_KEY)` as the first statement**, then lock target user row → status checks (DEACTIVATED → 409 `USER_NOT_ACTIVE`; `PENDING_PROVISIONING` → 409 `NOT_ACTIVE`, R-11a / D-21) → anti-escalation checks (last-SA count under the advisory lock) → insert/close → history (department roles) → audit | Advisory lock (SA-reducing operations) + pessimistic | **Row locks alone are not enough:** two SAs revoking each other each lock a different row and both count two (PHASE_6_M0B_SCHEMA_DESIGN §9.4) |
| End membership | Lock membership → (PENDING target → 409 `NOT_ACTIVE`) → end (mandatory reason) → revoke department roles in that department → clear primary department → history → audit | Pessimistic | Never changes account status or other memberships (D-8) |
| Provision user | TX1 (pending + membership + roles + history + audit) → Keycloak call → TX2 (subject + ACTIVE + audit) | — | Saga with idempotent retry (AUTHORIZATION_DESIGN §3); retry links only on username **and** email match (D-12b). TX1 is one of the two narrow writers of memberships and grants for a PENDING user (R-11a) |
| Deactivate user (SA only, D-8) | **Advisory lock first**, then lock user row → last-SA check → TX (status + end sessions + **end every ACTIVE membership + revoke every active grant (`USER_DEACTIVATED`) + clear primary department + history** + audit) → Keycloak disable/logout (retry 3×, then log an error and expose a `idpSyncPending` flag) | Advisory lock + user row lock | D-15; guard G-2 makes the cascade all-or-nothing at commit. PENDING user → 409 `NOT_ACTIVE` (D-21 deferred). Reactivation (SA only) writes status only |
| Super Admin bootstrap (CLI, D-7) | Advisory lock first → refuse if an ACTIVE or PENDING_PROVISIONING SA exists, or the username or email exists → insert new PENDING user + `SUPER_ADMIN` grant (`granted_by` NULL) + audit → Keycloak → TX2 | Advisory lock | No HTTP route; never handles passwords (PHASE_6_M0B_SCHEMA_DESIGN §16) |
| Create document grant (Q-03) | Lock case row (writability: case not CLOSED/archived, Q-32) → lock document `FOR UPDATE` → if an open grant for (document, user) has `expires_at <= now()`, set its `expiry_recorded_at` and write `document.grant_expired` (SYSTEM) first → validate grantee is an active `RESTRICTED_VIEWER` member and `expiresAt` within range → insert grant → history → audit `document.grant_create` | Pessimistic + partial unique index | P2002 → 409 `GRANT_ALREADY_ACTIVE` |
| Revoke document grant | Lock grant row `FOR UPDATE` → reject if already revoked (409 `GRANT_ALREADY_REVOKED`) or expired (409 `GRANT_ALREADY_EXPIRED`) → set `revoked_at`, `revoked_by`, `revoke_reason` → audit `document.grant_revoke` | Pessimistic | Allowed on CLOSED/archived cases (access-reducing, Q-32) |
| Grant expiry sweep (AD-16) | Per batch (≤ 100): `SELECT … WHERE revoked_at IS NULL AND expiry_recorded_at IS NULL AND expires_at <= now() FOR UPDATE SKIP LOCKED` → set `expiry_recorded_at = now()` → audit `document.grant_expired` (actor SYSTEM) per row | Row locks, `SKIP LOCKED` so multiple instances never double-record | Idempotent. Enforcement never depends on the sweep: access checks use `expires_at > now()` |
| Remove case member | Lock case row → end `case_members` row → if role was `RESTRICTED_VIEWER`, revoke every open grant of that user in the case (`revoke_reason = 'MEMBER_REMOVED'`) → history → audit (`case.member_remove` + one `document.grant_revoke` per grant) | Pessimistic | Allowed on CLOSED/archived cases (Q-32) |

**One Super Admin lock helper (approved plan, proposal §12.4):** a single helper in `security/authorization` takes the advisory lock and runs the last-SA count; deactivation, SA revocation and bootstrap all use it, and `SUPER_ADMIN_LOCK_KEY` is defined once. **All Phase 6 write transactions run at READ COMMITTED** (M0b §9.5).

Rules: **no network I/O (object store, Keycloak, ClamAV) inside a DB transaction.** Transactions stay short (timeout 5 s). Authorization is **re-checked inside** the final transaction for long-running operations such as uploads (time-of-check/time-of-use protection).

## 10. File upload and download handling (backend view)

Full lifecycle: DOCUMENT_STORAGE_DESIGN.

- Uploads use **busboy** directly on the request stream inside a dedicated controller. Multer is not used: its memory storage buffers whole files and its disk storage writes temporary files.
- Part order contract: text fields first, then exactly one `file` part. Fields that arrive after the file, or more than one file → 400.
- Limits passed to busboy: `files: 1`, `fields: 10`, `fieldSize: 8 KiB`, `fileSize: UPLOAD_MAX_BYTES + 1` (the extra byte detects overflow → 413).
- The pipeline is `file stream → InspectingHashTransform (SHA-256, byte count, first 64 KiB captured) → S3 multipart upload to staging`. Back-pressure is respected (`stream.pipeline`).
- A per-actor concurrency limit (default 2 simultaneous uploads) and a global limit (default 8) are kept in memory → 429 when exceeded.
- Request timeout for upload routes: 15 min [ASSUMPTION, tied to the max size in Q-07]. An aborted client connection aborts the S3 multipart upload.
- Downloads: `DocumentContentService` authorizes, audits (fail closed), then `GetObject` → `stream.pipeline(s3Body, res)` with headers set before the first byte. A storage error before the first byte → 503 problem. After the first byte the connection is destroyed and the error logged.

## 11. Audit integration

- `AuditService.record(tx, AuditEventInput)`: inside the caller's transaction. Mandatory for every mutating service method. A unit-test helper asserts that each mutating method's tests observe an audit row.
- `AuditService.recordOutsideTransaction(input)`: its own short transaction. Used for denials, failures, reads of document content, and authentication events. For document content reads, a failure here becomes a `DependencyUnavailableError` (fail closed). For denial logging, a failure here is logged at `error` level and the original denial response is still returned. The denial is never turned into success.
- The actor, request ID, IP, user agent, method and route template come from `RequestContext` automatically. Services supply the action, outcome, resource and safe metadata.
- `MetadataSanitizer` keeps only allow-listed keys per action (AUDIT_AND_SECURITY_DESIGN §2.5) and truncates long strings.

## 12. Configuration management

- All configuration comes from environment variables, validated by a **zod** schema at startup. Startup fails with a list of missing or invalid keys and no values printed (NFR-MAINT-005, NFR-SEC-003).
- Groups: `APP_*` (port, env, CORS origins, trusted proxy hops), `DATABASE_URL`, `OIDC_*` (issuer, audience, allowed azp, JWKS cache), `KEYCLOAK_ADMIN_*` (base URL, realm, client id, client secret), `S3_*` (endpoint, region, access key, secret key, staging bucket, evidence bucket, force path style), `UPLOAD_*` (max bytes, allowed types, concurrency), `SCAN_*` (mode `disabled|required`, clamd host/port, timeout), `THROTTLE_*`, `GRANT_MAX_DAYS` (default 90, Q-31), `GRANT_EXPIRY_SWEEP_SECONDS` (default 300, AD-16), `LOG_LEVEL`, `BUSINESS_TIMEZONE`. `S3_*` names are provider-neutral: they work with whichever S3-compatible provider Q-06 selects.
- Secrets come from the environment only; in production from Docker secrets or the deployment's secret store (INFRASTRUCTURE_DESIGN §8). Nothing secret is tracked in git. `.env.example` holds placeholders only.

## 13. Logging

- **pino** (via `nestjs-pino`), JSON output. Every line carries `requestId`, `userId` (if known), `route`, `statusCode` and `durationMs`.
- Redaction paths: `req.headers.authorization`, `req.headers.cookie`, `*.password`, `*.secret`, `*.token`, `*.accessKey`, `*.secretKey`. Request and response bodies are never logged.
- `X-Request-Id` is accepted if it is a valid UUID, otherwise generated. It is echoed in responses and problem bodies.
- Application logs are operational. **They are not the audit trail.** The audit trail is `audit_events` only.

## 14. Error handling and recovery

| Failure | Behaviour |
|---|---|
| DB unavailable | `/health/ready` fails. Requests → 503 `DEPENDENCY_UNAVAILABLE`. Nothing is written to storage before the DB authorization check succeeds |
| Object store unavailable | Uploads → 503 (staging object aborted). Downloads → 503 before the first byte. Metadata endpoints keep working |
| Keycloak JWKS unavailable | Cached keys keep working until the cache expires. After that → 503 for new `kid`s. Never fail open |
| Keycloak Admin API unavailable | Provisioning stays `PENDING_PROVISIONING` (retry endpoint). Deactivation succeeds in the DB, and `idpSyncPending` is flagged |
| ClamAV unavailable with `SCAN_MODE=required` | Upload → 503 `SCAN_UNAVAILABLE`. **Fail closed:** nothing unscanned becomes available |
| Commit fails after copy to evidence | Orphan evidence object (no metadata). Logged with keys and picked up by the reconciliation report |
| Process crash mid-upload | Staging object expires through lifecycle. Incomplete multipart uploads are aborted by the lifecycle rule. No DB rows exist |

Graceful shutdown: stop accepting connections, let in-flight requests finish (30 s grace), close Prisma.

## 15. API documentation (API-006)

`@nestjs/swagger` generates OpenAPI 3.1 from decorators. It is served at `/api/docs` in development, and is disabled or behind authentication in production. The spec is exported to `docs/versions/V1/api/openapi.json` in CI, and CI checks it against API_DESIGN.md (contract test T-API-01, TESTING_STRATEGY §7.5).
