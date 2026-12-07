# ABHILEKH V1 — Backend (NestJS)

Modular-monolith API (AD-01, BACKEND_DESIGN.md).

- **Phase 4 (foundation):** configuration, logging, error handling, validation, database and storage wiring, health checks.
- **Phase 5 (authentication and users):** Keycloak access-token validation on every route, identity mapping by `sub`, observed sessions, `/me`, `/auth/logout`, and user provisioning and lifecycle (service + operator CLI).
- **No business modules and no roles or permissions yet** (Phase 6).

## Run (development)

Prerequisites: the infrastructure stack and the two local packages built once.

```powershell
docker compose --profile storage --profile scan up -d
```

```powershell
cd database; npm ci; npm run generate; npm run build; cd ..
```

```powershell
cd storage; npm ci; npm run build; cd ..
```

```powershell
cd backend; npm ci; npm run dev
```

- The API listens on `http://127.0.0.1:3000/api/v1`.
- Liveness: `GET /api/v1/health/live`. Readiness: `GET /api/v1/health/ready` (200, or 503 with a minimal body).
- OpenAPI: `http://127.0.0.1:3000/api/docs` (UI) and `/api/docs/openapi.json`. Off by default in production.
- Configuration comes from the repository's root `.env`. Every backend key is optional in development; see the "Backend" section of `.env.example`.
- **Every route except the two health endpoints needs `Authorization: Bearer <Keycloak access token>`** for a user provisioned in ABHILEKH.

### Users (operator CLI, Phase 5)

User administration has no HTTP API until the permission layer exists (Phase 6). Operators run:

```powershell
cd backend; npm run build; npm run users -- provision --username io.sharma --email io.sharma@example.test --full-name "Synthetic Officer"
```

Other commands: `retry --user-id <id>`, `deactivate --user-id <id> --reason "<text>"`, `activate --user-id <id> --reason "<text>"`. Each prints a one-line JSON summary and is audited with actor `SYSTEM`.

The new Keycloak user must set a password at first sign-in (`UPDATE_PASSWORD`). How they first get access is decided by **Q-16 (approved 2026-12-05)**:

- **Development:** an administrator sets a temporary password in the Keycloak admin console (Users → the user → Credentials).
- **Production:** a secure, expiring Keycloak password-setup email. This needs SMTP and is not built yet (PROJECT_STATUS §8, BL-P5-12).

ABHILEKH never stores, asks for or prints a password.

**Planned in Phase 6 (approved design, not built yet; PHASE_6_FINAL_DESIGN_PROPOSAL):**

- `provision` gains department and role options (`departmentId` optional only for platform-level users, D-10; requested roles are written in TX1 — the narrow R-11a exception).
- `bootstrap-super-admin` creates the first Super Admin (D-7): CLI only, no HTTP route, new user only, refused while an ACTIVE or PENDING_PROVISIONING Super Admin exists; milestone M6.
- `sync-idp --user-id <id>` re-applies the Keycloak enabled state from the database (BL-P5-01).
- Retry also checks username and email before linking (D-12b).
- No `mfa-required` sync or OTP flow in Phase 6 (SEC-MFA, D-9).

Phase 6 tests keep `node:test` (B-06, accepted deviation, recorded in TESTING_STRATEGY) and run only against the isolated Phase 6 test environment.

One-time realm step on an existing development stack (the realm file is imported on first start only):

```powershell
node infra/keycloak/apply-user-profile.mjs
```

```powershell
cd backend; npm run typecheck; npm test
```

`npm test` compiles `src/` and `test/` with `tsc`, then runs `node:test` on the output, through the test-stack launcher. The e2e tests need the isolated test stack running (see below); they no longer use the development stack.

After changing `database/` or `storage/` source, run `npm run build` in that package. The backend uses their compiled `dist/`.

### Tests on the isolated Phase 6 test stack

From Phase 6, database and integration tests run **only** on the isolated test
stack (`infra/README.md`, PHASE_6_TEST_ISOLATION_DESIGN.md), never on the
development database, realm, object store or ClamAV:

```powershell
cd backend; npm run test:unit
```

```powershell
cd backend; npm run test:e2e
```

Both go through `tools/test-stack/test-stack.mjs run …`, which gives the test
process an environment built only from `.env.test`. `test/support/test-environment.ts`
refuses to run if that environment is missing or names a development port or
variable, verifies the test server marker before any test, and starts the S3
and clamd stubs; `test/support/keycloak.ts` verifies the test realm and allows
admin requests only to `/admin/realms/abhilekh-test/` on `localhost:8081`.
`test:unit` needs no service. `test:e2e` needs `up full` (B-KC and B-E2E-03 use Keycloak).

## Structure

```text
backend/
├── src/
│   ├── main.ts                      process entry: load .env (dev only) → validate config → listen
│   ├── bootstrap.ts                 the HTTP pipeline (shared by main.ts and the tests)
│   ├── app.module.ts                root module
│   ├── cli/users.ts                 operator CLI: provision, retry, deactivate, activate
│   └── platform/
│       ├── config/                  zod-validated AppConfig (fail fast, key names only), .env loading
│       ├── common/
│       │   ├── context/             request ID + AsyncLocalStorage request context
│       │   ├── errors/              DomainError hierarchy, RFC 9457 Problem Details
│       │   ├── filters/             global ProblemExceptionFilter
│       │   ├── http/                response-hardening headers
│       │   └── validation/          global ValidationPipe (whitelist, no implicit conversion)
│       ├── database/                PrismaService (uses the database/ package, role abhilekh_app)
│       ├── storage/                 EVIDENCE_STORE provider (uses the storage/ package)
│       ├── identity-provider/       Keycloak Admin REST adapter behind IdentityProviderPort
│       ├── logging/                 nestjs-pino: JSON logs, request IDs, redaction
│       └── health/                  /health/live, /health/ready (the only @Public routes)
│   ├── security/
│   │   ├── auth/                    TokenVerifier (jose), JwtAuthGuard + ActorGuard (global), ActorResolver,
│   │   │                            /me, /auth/logout, observed sessions
│   │   └── audit/                   AuditService (writer only; allow-listed metadata)
│   └── modules/
│       └── users/                   UserProvisioningService (Workflow A, lifecycle)
└── test/
    ├── unit/                        config, validation, auth building blocks (no network)
    ├── e2e/                         the real app over HTTP against the dev stack:
    │                                  auth-tokens: forged tokens from a TEST-ONLY issuer
    │                                  auth-keycloak: real Keycloak login (code + PKCE), provisioning, logout
    └── support/                     test app factory, TEST-ONLY probe module, fake issuer, Keycloak helpers
```

`security/authorization/` (permission matrix, `PermissionGuard`, policies) arrives in Phase 6 (BACKEND_DESIGN §4). Dependency rule (§3): `platform` never imports `security` or `modules`.

## Architectural decisions (Phase 4)

| # | Decision | Reason |
|---|---|---|
| B-01 | `backend/` at the repository root (IMPLEMENTATION_PLAN §2) | As planned |
| B-02 | **NestJS 11.2.12** (exact pins), Express 5, Node 24, TypeScript 5.9.3 strict | Approved stack. NestJS 12 exists (12.6.3); adopting it is a design change for the product owner, not a routine upgrade |
| B-03 | **Prisma stays in `database/`.** The backend depends on it through `file:../database` and calls `createPrismaClient()`. BACKEND_DESIGN §4 had placed `prisma/` inside `backend/`; that was superseded when Q-28 built the separate package | One schema, one migration history, one set of DB tests. No duplication |
| B-04 | **Storage via `storage/`** (`file:../storage`): the backend injects its `EvidenceStore`. It never builds an S3 client or sees the provider | AD-05 and Q-06: the provider stays replaceable |
| B-05 | `database/` and `storage/` gained a **library build** (`npm run build` → `dist/` with type declarations; `exports`). Their sources, scripts and tests are unchanged, apart from `database` gaining `createPrismaClient(url)` and an `index.ts` | The backend runs compiled JavaScript in production, so it cannot import TypeScript source. `storage` is ESM and is loaded by the CommonJS backend via Node 24 `require(esm)` |
| B-06 | **Compiled with `tsc`, tests with `node:test` on the compiled output** (not jest or tsx) | Nest DI needs `emitDecoratorMetadata`, which esbuild-based runners (tsx) cannot emit. `node:test` is the repository's existing runner; jest and ts-jest would add about 300 packages for no gain. Deviation from BACKEND_DESIGN §4 (`jest.config.ts`), recorded here |
| B-07 | **One configuration source:** the root `.env` in development (as Compose, `database/` and `storage/` use). Nothing is read from disk in production. `DATABASE_URL` defaults (development only) to the `abhilekh_app` URL built by `database/`; `S3_*` are parsed by `storage/` | No second copy of any secret. INFRASTRUCTURE_DESIGN §8 had planned a separate `backend/.env.example`; the root template has a Backend section instead |
| B-08 | Problem `type` = `urn:abhilekh:problem:<code>` | API_DESIGN §1.5 left the host as a placeholder. A URN is a valid RFC 9457 identifier and cannot be mistaken for a link |
| B-09 | Readiness checks PostgreSQL (`SELECT 1` as `abhilekh_app`), the object store (`EvidenceStore.checkReadiness`: lock configuration plus a staging write probe), Keycloak (discovery → JWKS has keys) and ClamAV (`PING`, only when `SCAN_MODE=required`). The checks run in parallel, each attempt under `HEALTH_CHECK_TIMEOUT_MS`. **Transient** failures (timeout, connection refused/reset, HTTP 5xx) get `HEALTH_CHECK_RETRIES` bounded retries (default 1, 250 ms apart); **genuine** failures (HTTP 4xx, no JWKS keys, storage denied/integrity, bad credentials) fail at once. A background warm-up probe runs during `HEALTH_STARTUP_GRACE_MS` (default 120 s) and logs readiness; grace only lowers the log level, it never reports ready early | API_DESIGN §2. Keycloak dev mode refuses connections for ~25 s after a restart and its first answers can exceed 3 s (measured). The ClamAV probe moves into the malware-scan module in Phase 8 |
| B-10 | JSON body limit 100 KB; uploads will use a streaming multipart parser (busboy, Phase 8). No multer | BACKEND_DESIGN §10 |
| B-11 | CORS off unless `APP_CORS_ORIGINS` lists explicit origins (`*` refused) | Same-origin BFF by default |
| B-12 | ~~No authentication yet~~ Superseded by B-13 (Phase 5) | — |

## Architectural decisions (Phase 5)

| # | Decision | Reason |
|---|---|---|
| B-13 | **Authentication by default.** `JwtAuthGuard` then `ActorGuard` are global `APP_GUARD`s; only handlers marked `@Public()` skip them, and a test (B-AUTH-12) enumerates every route and asserts the public list is exactly `/health/live`, `/health/ready` | API_DESIGN §1.2; a forgotten decorator can never expose a route |
| B-14 | Token validation with **`jose` 6.2.19** (MIT, no dependencies), every check of AUTHORIZATION_DESIGN §2.3: RS256 only, signature by `kid` from the JWKS (10 min cache, refetch on unknown `kid` with a 30 s cooldown), exact `iss`, `aud` ∋ `abhilekh-api`, `azp` ∈ allow-list, `typ` = `Bearer`, `exp`/`nbf`/`iat` with 30 s tolerance, `sub` ≤ 255. JWKS location comes from the issuer's discovery document, whose `issuer` must match | As designed |
| B-15 | **Identity provider unreachable = 503**, never 401 | A 401 would tell a client with a good token to log in again, and would hide an outage |
| B-16 | **Mapping by `sub` only**, one query per request, no cache. Roles and groups in the token are ignored. Unprovisioned → 403 `USER_NOT_PROVISIONED`; not ACTIVE → `USER_NOT_ACTIVE`; ended session → `SESSION_ENDED` | AUTHORIZATION_DESIGN §2.4, §10, §11 |
| B-17 | **Observed sessions:** the first request with a new `sid` inserts `auth_sessions` and writes `auth.login` in one transaction (exactly once, also under concurrency). If session tracking fails, the request fails closed (503), because logout could not be enforced for it | AUDIT_AND_SECURITY_DESIGN §2.3 |
| B-18 | **Logout** ends the session locally first (that alone blocks the token), audits it, then ends the Keycloak session. If Keycloak cannot be told: still 204, with a `Warning` header and a `user.idp_sync_failed` audit row. Repeating it is a no-op | API_DESIGN §3 |
| B-19 | **Denial audit is rate-limited** (1 row per source IP or subject, per reason, per minute, with the suppressed count); app-log lines likewise. Tokens are never logged (B-AUTH-13) | AUDIT_AND_SECURITY_DESIGN §2.4, §2.5 |
| B-20 | **Provisioning saga** (Workflow A) with idempotent retry by the Keycloak attribute `abhilekh_user_id`, never by username or email. A Keycloak account with the same username but no link is **never adopted** (stays `PENDING_PROVISIONING`, `CONFLICT`) | AUTHORIZATION_DESIGN §3; prevents account takeover |
| B-21 | **User administration has no HTTP API yet**; an operator CLI (actor `SYSTEM`, audited) calls the same service. The `/users` API arrives with the permission layer (Phase 6) | An admin API without `PermissionGuard` would be an unauthenticated-privilege hole |
| B-22 | Keycloak user profile: declares `abhilekh_user_id` (admin-only) and makes username, email and names admin-editable only. Applied by `infra/keycloak/apply-user-profile.mjs` and included in the realm file | Keycloak 26 silently drops undeclared attributes, which would break B-20. Profile editing per Q-27 (proposal) |
| B-23 | `firstName`/`lastName` in Keycloak are derived from `full_name` (last word = last name) | Keycloak 26's default profile requires both; otherwise users get a profile form at first login |
| B-24 | Minimal **`AuditService`** (writer, allow-listed metadata per action, context from the request). Query API and the full catalogue are Phase 9 | Needed now for auth and user events |

## Not in this phase (by design)

- Phase 6 (design approved; milestones M0–M8): roles, departments and memberships; `PermissionGuard` and the permission matrix; the `/users` HTTP API; `primary_department_id`; the bootstrap CLI command.
- SEC-MFA (separate milestone, D-9): `mfa-required` group sync and the conditional OTP flow (AUTH-009).
- Later: throttling, `TransactionRunner` and Prisma error mapping, the audit query API, malware-scan module, upload pipeline, business modules, ESLint boundary rules, the backend container image (`app` profile).
