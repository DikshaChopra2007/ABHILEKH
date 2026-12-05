# ABHILEKH V1 — Backend (NestJS)

Modular-monolith API (AD-01, BACKEND_DESIGN.md). **Phase 4 (foundation) only:** configuration, logging, error handling, validation, database and storage wiring, health checks. **No business modules yet.**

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

```powershell
cd backend; npm run typecheck; npm test
```

`npm test` compiles `src/` and `test/` with `tsc`, then runs `node:test` on the output. The e2e tests need the stack running.

After changing `database/` or `storage/` source, run `npm run build` in that package. The backend uses their compiled `dist/`.

## Structure

```text
backend/
├── src/
│   ├── main.ts                      process entry: load .env (dev only) → validate config → listen
│   ├── bootstrap.ts                 the HTTP pipeline (shared by main.ts and the tests)
│   ├── app.module.ts                root module; platform modules only (Phase 4)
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
│       ├── logging/                 nestjs-pino: JSON logs, request IDs, redaction
│       └── health/                  /health/live, /health/ready
└── test/
    ├── unit/                        config and validation mapping (no network)
    ├── e2e/                         the real app over HTTP against the dev stack
    └── support/                     test app factory, TEST-ONLY probe module
```

Planned directories (`security/` and `modules/`) are created in later phases (BACKEND_DESIGN §4). Dependency rule (§3): `platform` never imports `security` or `modules`.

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
| B-12 | No authentication yet. The health endpoints are the only routes, and both are Public by design (API_DESIGN §1.2). Guards (`JwtAuthGuard`, `PermissionGuard`, deny by default) arrive in Phase 5 | Scope |

## Not in this phase (by design)

Auth guards, throttling, audit service, `TransactionRunner` and Prisma error mapping, Keycloak admin client, malware-scan module, upload pipeline, business modules, ESLint boundary rules, the backend container image (`app` profile).
