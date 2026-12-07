# ABHILEKH V1 — Infrastructure and Development Setup Design

**Status:** PROPOSED (revised 2026-12-03) — awaiting approval of the revision. Nothing is created or started until approval (IMPLEMENTATION_PLAN Phase 3).

- **Object-store provider:**
  - Evaluated on 2026-12-04. SeaweedFS 4.56 is recommended, **awaiting product-owner approval** (OBJECT_STORE_EVALUATION.md).
  - The design below stays provider-neutral. The development stack runs SeaweedFS **provisionally** (§5).
- **Implementation status (2026-12-04):** everything in §15 is implemented and verified by automated tests (INFRASTRUCTURE_VERIFICATION.md). The backend and frontend services are not built yet.

**Target development machine:** Windows 11, 16 GB RAM, Docker Desktop (WSL 2 backend).

---

## 1. Service inventory

| Service | Purpose | V1 | Dev profile |
|---|---|---|---|
| `postgres` | `abhilekh` and `keycloak` databases | Required | default |
| `keycloak` | Identity provider | Required | default |
| `objectstore` | S3-compatible object store (provider per Q-06; SeaweedFS provisional) | Required | `storage` profile until Q-06 is approved |
| `objectstore-init` | One-shot: buckets, Object Lock, lifecycle, identities and policies, dev encryption. Written with the provider's admin tooling or standard S3 calls | Required | Provisionally a host script: `tools/storage-conformance` `PROVIDER=dev npm run setup` (idempotent) |
| `clamav` | Malware scanning daemon | **Required in CI, staging, production** (Q-08); optional in everyday local development | `scan` profile |
| `backend` | NestJS API | Required | `app` profile (developers usually run it on the host) |
| `frontend` | Next.js BFF | Frontend phase | not in the backend phases |
| `redis` | — | **Not included** (AD-11, Q-23) | — |

## 2. Image versions (pinned)

Floating tags (`latest`, `17`, `26`) are forbidden. Each image is pinned by **exact tag + digest** in `docker-compose.yml`. The candidate versions below are confirmed (the tag exists, the digest is recorded and release notes reviewed) at the start of Phase 3. They are not assumed final here:

| Image | Candidate | Notes |
|---|---|---|
| PostgreSQL | `postgres:17.x-alpine` (latest 17.x patch at Phase 3) | Needs ≥ 15. Keycloak 26 supports PostgreSQL 17. PostgreSQL License |
| Keycloak | `quay.io/keycloak/keycloak:26.x` (latest 26.x patch at Phase 3) | Apache 2.0. Pin the exact patch |
| Object store | **Recommended: `chrislusf/seaweedfs:4.56@sha256:01e431db…`** (Apache-2.0), awaiting approval | Must be an actively maintained, published image. **No unmaintained MinIO community image; no self-built MinIO** (product-owner decision). AGPLv3 images only after licence approval |
| ClamAV | **`clamav/clamav:1.4.7@sha256:55e069d5…`** (LTS line, pinned) | **GPLv2** (Q-34 accepted: separate process, no linking). Licence texts kept in `third_party/licenses/clamav-1.4.7/`. Distribution and signature-database terms: ⚖ legal review before release (THIRD_PARTY_LICENSES.md). Freshclam runs in the container; signatures in volume `clamav_db` |
| Node.js (backend image) | `node:24.x-bookworm-slim` | Node 24 LTS. Pin the patch |

## 3. PostgreSQL configuration

- One instance, two databases: `abhilekh` and `keycloak`. **Separate instances are recommended in production** (Q-26).
- An init script (`infra/postgres/init/01-roles.sh`, run once by the image's entrypoint) reads passwords from the environment and creates:
  - roles `abhilekh_owner` (LOGIN, owns database `abhilekh` and schema `public`) and `abhilekh_app` (LOGIN, NOINHERIT, no CREATE on the schema);
  - role `keycloak` (LOGIN, owns database `keycloak`);
  - `REVOKE ALL ON DATABASE abhilekh FROM PUBLIC`; `REVOKE CREATE ON SCHEMA public FROM PUBLIC`;
  - `ALTER DEFAULT PRIVILEGES FOR ROLE abhilekh_owner IN SCHEMA public GRANT SELECT, INSERT, UPDATE ON TABLES TO abhilekh_app` and `GRANT USAGE, SELECT ON SEQUENCES TO abhilekh_app`. **DELETE and TRUNCATE are never granted** (AD-10).
- **Q-28 additions (implemented):** `infra/postgres/init/02-databases.sh` is idempotent and can be re-run on an existing volume.
  - It creates `abhilekh_shadow`, Prisma's shadow database: owner only, and the app cannot connect.
  - It creates `abhilekh_test`, with the same grants as `abhilekh`.
  - It revokes PUBLIC's default CONNECT on `postgres` and `template1`.
  - `abhilekh_owner` keeps **no** `CREATEDB`.
  - Prisma 7.10.1 configuration is in `database/prisma.config.ts`. The CLI runs as `abhilekh_owner`; the runtime uses `@prisma/adapter-pg` as `abhilekh_app`.
- Table-specific narrowing (append-only and immutable tables, column-level INSERT/UPDATE grants on `audit_events` and `document_access_grants`) is done **in migrations**, so it is versioned with the schema.
- Configuration (dev):
  - `shared_buffers=256MB`, `max_connections=50`
  - `log_min_duration_statement=500ms`, `log_connections=on`
  - `timezone='UTC'`, `password_encryption=scram-sha-256`
- `pg_hba.conf`: `scram-sha-256` only, no `trust`.
- Production:
  - TLS (`ssl=on`) and `log_statement=ddl`
  - WAL archiving for point-in-time recovery (Q-25)
  - **data, WAL and WAL-archive volumes on encrypted storage** (Q-05 Option C, DOCUMENT_STORAGE_DESIGN §10)

## 4. Keycloak configuration

- **Development:** `start-dev --import-realm`. The realm file `infra/keycloak/realm-abhilekh.json` is tracked **with no secrets**: client secrets use Keycloak's `${ENV_VAR}` placeholder substitution at import.
- **Production:**
  - `kc.sh build` (optimized) + `start --optimized`
  - `KC_DB=postgres`, `KC_HOSTNAME=https://<auth host>`, `KC_HTTP_ENABLED=false` (or `proxy-headers=xforwarded` behind TLS-terminating proxy)
  - `KC_HEALTH_ENABLED=true`, `KC_METRICS_ENABLED=false` [V1]
  - The admin console is reachable only from the internal network or VPN.
- **Realm settings:** as in AUTHORIZATION_DESIGN §2.1:
  - clients `abhilekh-web`, `abhilekh-api`, `abhilekh-backend-admin`
  - PKCE required, token lifetimes, brute-force detection
  - OTP conditional flow, group `mfa-required`
  - registration off, username editing off, account-console profile editing off
  - event storage on
  - SMTP settings if Q-16 picks email
- **Bootstrap admin:** `KC_BOOTSTRAP_ADMIN_USERNAME` / `KC_BOOTSTRAP_ADMIN_PASSWORD` from the environment. After setup it is replaced by a named administrator, and the temporary bootstrap account is removed (runbook step).
- **Memory:** `JAVA_OPTS_KC_HEAP="-XX:MaxRAMPercentage=70"` with a container limit of 1 GiB in dev.

## 5. Object-store configuration (provider-neutral)

What `objectstore-init` must establish, **idempotently**, whatever the provider.

**Implemented provisionally for SeaweedFS** (`storage/` package: `npm run provision`, verified by `npm run provision:check` and T-OBJ-01). Buckets, versioning, lock and lifecycle use the standard S3 API; only identities and policies go through the provider adapter `storage/src/provision/providers/seaweedfs.ts`:
- items 1–3, 5 and 6 below;
- identities stored in the filer through `weed shell`, with allow-only IAM policies;
- the gateway is bootstrapped with admin credentials, so it never runs in unauthenticated "allow-all" mode.

Item 4 (dev SSE) is not configured. Q-05 production relies on volume encryption.

1. Create `abhilekh-evidence` **with Object Lock enabled at creation** (this also enables versioning).
2. Set the default retention on `abhilekh-evidence` to **GOVERNANCE** for the Q-18 period.
3. Create `abhilekh-staging` (no lock). Add lifecycle rules: expire objects after 1 day; abort incomplete multipart uploads after 1 day.
4. **Development only:** enable server-side encryption with a dev-only static key, if the provider supports it (Q-05 Option A). Production relies on volume encryption (Option C).
5. Create the identities `abhilekh-app`, `abhilekh-ops` and `abhilekh-backup` with the policies in DOCUMENT_STORAGE_DESIGN §6. Policy definitions are tracked under `infra/objectstore/policies/`.
6. Verify that neither bucket allows anonymous access.

Further rules:

- Administrative credentials are used only by `objectstore-init`.
- Any admin console is bound to `127.0.0.1` in development and not exposed in production.
- **Production topology:** as recommended by the evaluation (redundancy and bit-rot protection, §13.2 S3). Data volumes are on encrypted storage (Option C).

## 6. Persistent volumes

| Volume | Mounted by | Contents | Backup |
|---|---|---|---|
| `pg_data` | postgres | Both databases | Yes (§9) |
| `objectstore_data` | objectstore | Staging + evidence | Evidence: yes |
| `clamav_db` | clamav | Signature database | No (re-downloadable) |
| `pg_wal_archive` (prod) | postgres | WAL archive | Yes |

- On Windows, use **named Docker volumes** (inside the WSL 2 filesystem), not bind mounts to `C:\`. Bind mounts are slow and have permission issues.
- Do not place volumes inside the OneDrive-synced project folder: syncing a live database or object store corrupts it.
- **Production:** every data-bearing volume above, plus the Docker data root (container logs), is on encrypted storage (DOCUMENT_STORAGE_DESIGN §10).
- **Phase 6 test stack (design APPROVED 2026-12-07, not created):** a separate Compose project `abhilekh-test` (`docker-compose.test.yml`) adds one volume, `abhilekh-test_pg_test_data` (test PostgreSQL server; synthetic data only; no backup). Its Keycloak has no volume. No existing volume is reused or touched. Removing `pg_test_data` is a product-owner action only. Design: [PHASE_6_TEST_ISOLATION_DESIGN.md](PHASE_6_TEST_ISOLATION_DESIGN.md).

## 7. Network boundaries

| Network | Members | Notes |
|---|---|---|
| `abhilekh_app` | backend, keycloak, (frontend) | Application tier |
| `abhilekh_data` | postgres, objectstore, objectstore-init, clamav, backend, keycloak | `internal: true` in production (no external routing) |

Dev port bindings, **all bound to `127.0.0.1`**:

| Service | Port |
|---|---|
| postgres | 5432 |
| keycloak | 8080 |
| objectstore S3 endpoint | 9000 (configurable) |
| objectstore admin console (if any) | provider default, localhost only |
| backend | 3000 |

ClamAV is not published in staging or production. **In development** it is published on `127.0.0.1:3310`, because the backend runs on the host (like postgres).
**Phase 6 test stack (design APPROVED 2026-12-07, not created):** project `abhilekh-test` has its own network `test`, joined only by `postgres-test` (`127.0.0.1:5433`) and `keycloak-test` (`127.0.0.1:8081`, realm `abhilekh-test`); it is not connected to `abhilekh_app` or `abhilekh_data`. The test runner runs on the host, which Docker networking can't confine, so the boundary for host processes is enforced by separate servers, test-only passwords and client secrets (a connection to a dev service fails authentication), never loading the root `.env`, and a preflight that checks the server marker `cluster_name=abhilekh-test`, the database name and the issuer before any operation (PHASE_6_TEST_ISOLATION_DESIGN.md §6). These are application- and credential-level controls, not network isolation for host processes.

Production: only the reverse proxy publishes 443. Backend and Keycloak are reached through the proxy. **The object store is never published.**

## 8. Environment variables

Two tracked templates: `infra/.env.example` (Compose services) and `backend/.env.example`. All values are placeholders. Real `.env` files are git-ignored.

| Variable | Used by | Example placeholder |
|---|---|---|
| `POSTGRES_PASSWORD` (superuser, init only) | postgres | `CHANGE_ME` |
| `ABHILEKH_OWNER_PASSWORD`, `ABHILEKH_APP_PASSWORD`, `KEYCLOAK_DB_PASSWORD` | postgres init, backend, keycloak | `CHANGE_ME` |
| `KC_BOOTSTRAP_ADMIN_USERNAME`, `KC_BOOTSTRAP_ADMIN_PASSWORD` | keycloak | `CHANGE_ME` |
| `KC_WEB_CLIENT_SECRET`, `KC_BACKEND_ADMIN_CLIENT_SECRET` | keycloak import, frontend, backend | `CHANGE_ME` |
| `OBJECTSTORE_ADMIN_USER`, `OBJECTSTORE_ADMIN_PASSWORD` | objectstore, objectstore-init | `CHANGE_ME` (names adapted to the provider) |
| `OBJECTSTORE_DEV_SSE_KEY` (dev only) | objectstore | provider-specific format; dev only |
| `OBJECTSTORE_APP_ACCESS_KEY`, `OBJECTSTORE_APP_SECRET_KEY` | objectstore-init, backend (as `S3_ACCESS_KEY` / `S3_SECRET_KEY`) | `CHANGE_ME` |
| `OBJECTSTORE_OPS_*`, `OBJECTSTORE_BACKUP_*` | objectstore-init, operators | `CHANGE_ME` |
| `DATABASE_URL` | backend runtime (`abhilekh_app`) | `postgresql://abhilekh_app:CHANGE_ME@localhost:5432/abhilekh?schema=public` |
| `MIGRATION_DATABASE_URL` | migration CLI (`abhilekh_owner`) | as above, owner role |
| `OIDC_ISSUER`, `OIDC_AUDIENCE`, `OIDC_ALLOWED_AZP`, `OIDC_JWKS_CACHE_SECONDS` | backend | `http://localhost:8080/realms/abhilekh`, `abhilekh-api`, `abhilekh-web`, `600` |
| `KEYCLOAK_ADMIN_BASE_URL`, `KEYCLOAK_ADMIN_REALM`, `KEYCLOAK_ADMIN_CLIENT_ID`, `KEYCLOAK_ADMIN_CLIENT_SECRET` | backend | — |
| `S3_ENDPOINT`, `S3_REGION`, `S3_FORCE_PATH_STYLE`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `S3_STAGING_BUCKET`, `S3_EVIDENCE_BUCKET` | backend | `http://localhost:9000`, `us-east-1`, `true`, … |
| `UPLOAD_MAX_BYTES`, `UPLOAD_MAX_CONCURRENT_PER_USER`, `UPLOAD_MAX_CONCURRENT_GLOBAL` | backend | `104857600`, `2`, `8` |
| `SCAN_MODE`, `CLAMAV_HOST`, `CLAMAV_PORT`, `SCAN_TIMEOUT_MS` | backend | `disabled` / `required` |
| `GRANT_MAX_DAYS`, `GRANT_EXPIRY_SWEEP_SECONDS` | backend | `90` (Q-31), `300` (AD-16) |
| `APP_PORT`, `APP_ENV`, `APP_CORS_ORIGINS`, `APP_TRUST_PROXY_HOPS`, `LOG_LEVEL`, `BUSINESS_TIMEZONE`, `CURSOR_HMAC_KEY` | backend | `3000`, `development`, `http://localhost:3001`, `0`, `info`, `Asia/Kolkata`, `CHANGE_ME` |

**Rotation:** each secret has a documented runbook procedure:

- DB passwords: `ALTER ROLE` + redeploy.
- Client secrets: regenerate in Keycloak + redeploy.
- Object-store keys: create a new key for the identity, redeploy, then disable the old key.

## 9. Backup strategy (NFR-REL-004)

As in DOCUMENT_STORAGE_DESIGN §11:

1. PostgreSQL `pg_dump -Fc` of `abhilekh` **then** `keycloak`, **encrypted with separately managed keys**.
2. **After** the dump, copy the evidence bucket (versions preserved) to the backup target.
3. Record the sizes, checksums and duration in a backup log.

Production adds WAL archiving. A restore drill is performed before V1 release (TESTING_STRATEGY §9) and documented in `docs/versions/V1/runbooks/BACKUP_RESTORE.md` (created in Phase 10).

## 10. Health checks

| Service | Check |
|---|---|
| postgres | `pg_isready -U abhilekh_owner -d abhilekh` |
| keycloak | `GET /health/ready` on the management port (9000 inside the container) |
| objectstore | Dev (SeaweedFS): unsigned `GET /` must return 403. **Backend readiness must also do an authenticated read**, because SeaweedFS can answer 500/503 for a few seconds after start (OBJECT_STORE_EVALUATION §4.2) |
| clamav | `clamdcheck.sh` (PING → PONG); start period 300 s |
| backend | `GET /api/v1/health/ready` |

`depends_on` uses `condition: service_healthy`. The backend waits for postgres, keycloak and objectstore, and for `objectstore-init` to complete successfully.

## 11. Resource budget (16 GB Windows machine)

| Service | Memory limit (dev) |
|---|---|
| postgres | 512 MiB |
| keycloak | 1 GiB |
| objectstore | **1.5 GiB** (SeaweedFS measured: idle about 205 MiB, peak 959 MiB) |
| clamav | **3 GiB** limit (measured about 950 MiB with signatures loaded; reload briefly holds two copies) |
| backend (if containerized) | 512 MiB |
| **Total** | **~3.5 GiB without ClamAV, ~6.5 GiB limits with it** (measured idle use of all four services: about 1.7 GiB) |

Recommended `%UserProfile%\.wslconfig`: `memory=8GB`, `processors=4`.

**Phase 6 test stack (design APPROVED 2026-12-07, not created):** `postgres-test` 256 MiB limit (expected about 50 MiB), `keycloak-test` 768 MiB limit (expected about 650 MiB). It runs only during test runs and is stopped afterwards. Measured on 2026-12-07: the Docker VM has about 7.6 GiB; the four dev services used about 1.8 GiB; the host had 0.8 GB free, so running ClamAV and the test stack together may be tight (PHASE_6_TEST_ISOLATION_DESIGN.md §5.2). The launcher `tools/test-stack/test-stack.mjs` refuses to start the stack below fixed thresholds (host available: 1.5 GiB for PostgreSQL only, 2.25 GiB with Keycloak; at the measured 1.0 GB it would refuse) and never stops dev services.

## 12. Local development workflow

1. Copy `infra/.env.example` → `infra/.env` and `backend/.env.example` → `backend/.env`, then fill in local values.
2. `docker compose --profile storage --profile scan up -d` (drop a profile to skip that service). On an existing database volume, run `02-databases.sh` once (infra/README.md).
3. `npm run db:migrate` (runs `prisma migrate deploy` with `MIGRATION_DATABASE_URL`) → `npm run db:seed:reference` → `npm run db:seed:dev` (synthetic data, refuses to run unless `APP_ENV=development`).
4. Create the first Super Admin once with the server-side Users CLI command `npm run users -- bootstrap-super-admin …` (**D-7, approved 2026-12-07:** CLI only, no HTTP route; new user only; refused while an ACTIVE or PENDING_PROVISIONING Super Admin exists; usable for break-glass recovery when no Super Admin exists; built in Phase 6 milestone M6). The initial Super Admin signs in with a password only until SEC-MFA (D-9). **No Keycloak realm change is made in Phase 6** (D-9).
5. `npm run start:dev`.

Tests use a separate database (`abhilekh_test`) and separate buckets (`*-test`), created by the test setup with owner and admin credentials.

**Phase 6 (design APPROVED 2026-12-07, not created):** Phase 6 database, migration and backend-integration tests use the separate test stack instead (`docker compose -f docker-compose.test.yml --env-file .env.test …`; databases `abhilekh_phase6_migration_test` and `abhilekh_phase6_migration_shadow` on the test server; Keycloak realm `abhilekh-test`). Phase 6 doesn't use or reset `abhilekh_test`, `abhilekh_shadow`, the development database or the development realm. Starting, resetting and stopping the test stack each need the product owner's explicit go-ahead (PHASE_6_TEST_ISOLATION_DESIGN.md §5, §8). The backend's object-store and ClamAV readiness checks run against in-process test stubs, not the dev services (§4 there).

## 13. Production configuration considerations (Q-26)

- Target environment not yet defined. Assumed: a single Linux host or small VM set running Compose, behind a TLS reverse proxy. Q-26 also determines whether a managed or sovereign-cloud object store is admissible (DOCUMENT_STORAGE_DESIGN §13.3).
- Separate PostgreSQL instances for the application and for Keycloak.
- Encrypted volumes for all data (Q-05 Option C); off-host, separately encrypted backups.
- `APP_ENV=production` disables Swagger (or protects it), enforces non-placeholder secrets and requires HTTPS issuer URLs.
- Containers run as non-root, with read-only root filesystems where possible, `no-new-privileges`, and resource limits.
- Hosts are NTP-synchronized.

## 14. Startup and shutdown

**Startup order:**

1. postgres
2. keycloak, objectstore (in parallel)
3. objectstore-init (one-shot)
4. clamav (optional)
5. migrations (one-shot job; the backend **does not** auto-migrate at startup)
6. backend
7. frontend

The backend refuses to start if any of these fail:

- configuration validation;
- the DB role set does not match the code's roles;
- buckets are missing, or the evidence bucket has no Object Lock enabled (checked with `GetObjectLockConfiguration`, a read-only permission granted to `abhilekh-app`);
- the OIDC discovery document cannot be fetched.

**Shutdown:** `docker compose stop` sends SIGTERM. The backend drains in-flight requests (30 s), then PostgreSQL shuts down cleanly. Never `docker compose down -v` on anything but disposable dev data: `-v` deletes volumes.

## 15. Implementation status (2026-12-04)

| Item | Status |
|---|---|
| PostgreSQL 17.12, roles, `abhilekh` / `abhilekh_test` / `abhilekh_shadow` / `keycloak` | **Implemented and verified** (T-DB, T-INT) |
| Prisma 7.10.1 configuration, baseline migration (`audit_events`), drift check | **Implemented and verified** (T-DB-01…12) |
| Keycloak 26.8.2 realm, clients, service account | **Implemented and verified** (T-INT-04; earlier 19 realm checks) |
| ClamAV 1.4.7 `scan` profile, fail-closed policy, macro flagging, definition freshness | **Implemented and verified** (T-SCAN, T-INT-06…08) |
| Object store (SeaweedFS, `storage` profile) with buckets, Object Lock, lifecycle, identities | **Implemented provisionally and verified** (T-STORE, T-INT-05…09). **Provider pending approval** |
| Staging expiry actually happening (lifecycle worker) | **Not verified** (24-hour minimum; 48-hour soak required before production) |
| Networks, loopback-only ports, persistence across restarts, secrets not in Git | **Verified** (T-INT-02, -03, -10, -12) |
| `objectstore-init` as a Compose one-shot | Deferred until Q-06 approval (a host script is used meanwhile) |
| `backend` service, `.env.example` for the backend | Not started (backend phase) |
| Production hardening: TLS, `internal: true` data network, encrypted volumes, WAL archiving | Deferred to deployment (Q-25, Q-26) |
