# ABHILEKH V1 — Infrastructure and Development Setup Design

**Status:** PROPOSED (revised 2026-12-03) — awaiting approval of the revision. Nothing is created or started until approval (IMPLEMENTATION_PLAN Phase 3).

- **The object-store provider is not yet selected** (Q-06: direction approved, evaluation pending — DOCUMENT_STORAGE_DESIGN §13). This document therefore describes a provider-neutral `objectstore` service. Provider-specific settings are filled in after selection.

**Target development machine:** Windows 11, 16 GB RAM, Docker Desktop (WSL 2 backend).

---

## 1. Service inventory

| Service | Purpose | V1 | Dev profile |
|---|---|---|---|
| `postgres` | `abhilekh` and `keycloak` databases | Required | default |
| `keycloak` | Identity provider | Required | default |
| `objectstore` | S3-compatible object store (provider per Q-06) | Required | default |
| `objectstore-init` | One-shot: buckets, Object Lock, lifecycle, identities and policies, dev encryption. Written with the provider's admin tooling or standard S3 calls | Required | default (exits after it runs) |
| `clamav` | Malware scanning daemon | Optional (Q-08) | `scan` profile |
| `backend` | NestJS API | Required | `app` profile (developers usually run it on the host) |
| `frontend` | Next.js BFF | Frontend phase | not in the backend phases |
| `redis` | — | **Not included** (AD-11, Q-23) | — |

## 2. Image versions (pinned)

Floating tags (`latest`, `17`, `26`) are forbidden. Each image is pinned by **exact tag + digest** in `docker-compose.yml`. The candidate versions below are confirmed (the tag exists, the digest is recorded and release notes reviewed) at the start of Phase 3. They are not assumed final here:

| Image | Candidate | Notes |
|---|---|---|
| PostgreSQL | `postgres:17.x-alpine` (latest 17.x patch at Phase 3) | Needs ≥ 15. Keycloak 26 supports PostgreSQL 17. PostgreSQL License |
| Keycloak | `quay.io/keycloak/keycloak:26.x` (latest 26.x patch at Phase 3) | Apache 2.0. Pin the exact patch |
| Object store | **Determined by the Q-06 evaluation** | Must be an actively maintained, published image. **No unmaintained MinIO community image; no self-built MinIO** (product-owner decision). AGPLv3 images only after licence approval |
| ClamAV | `clamav/clamav:1.4.x` (LTS line) | **GPLv2.** Runs as a separate process with no linking. Licence acceptance needs confirming (Q-34). Freshclam runs in the container; signatures go in a volume |
| Node.js (backend image) | `node:24.x-bookworm-slim` | Node 24 LTS. Pin the patch |

## 3. PostgreSQL configuration

- One instance, two databases: `abhilekh` and `keycloak`. **Separate instances are recommended in production** (Q-26).
- An init script (`infra/postgres/init/01-roles.sh`, run once by the image's entrypoint) reads passwords from the environment and creates:
  - roles `abhilekh_owner` (LOGIN, owns database `abhilekh` and schema `public`) and `abhilekh_app` (LOGIN, NOINHERIT, no CREATE on the schema);
  - role `keycloak` (LOGIN, owns database `keycloak`);
  - `REVOKE ALL ON DATABASE abhilekh FROM PUBLIC`; `REVOKE CREATE ON SCHEMA public FROM PUBLIC`;
  - `ALTER DEFAULT PRIVILEGES FOR ROLE abhilekh_owner IN SCHEMA public GRANT SELECT, INSERT, UPDATE ON TABLES TO abhilekh_app` and `GRANT USAGE, SELECT ON SEQUENCES TO abhilekh_app`. **DELETE and TRUNCATE are never granted** (AD-10).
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

What `objectstore-init` must establish, **idempotently**, whatever the provider. The exact commands are written after selection.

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

ClamAV is not published at all.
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
| objectstore | The provider's readiness endpoint, or an authenticated `HeadBucket` from `objectstore-init` |
| clamav | `clamdcheck` / `PING` |
| backend | `GET /api/v1/health/ready` |

`depends_on` uses `condition: service_healthy`. The backend waits for postgres, keycloak and objectstore, and for `objectstore-init` to complete successfully.

## 11. Resource budget (16 GB Windows machine)

| Service | Memory limit (dev) |
|---|---|
| postgres | 512 MiB |
| keycloak | 1 GiB |
| objectstore | ≤ 1 GiB target (evaluation criterion M8) |
| clamav (optional) | 2 GiB (signature reload peaks) |
| backend (if containerized) | 512 MiB |
| **Total** | **~3 GiB without ClamAV, ~5 GiB with it** |

Recommended `%UserProfile%\.wslconfig`: `memory=8GB`, `processors=4`.

## 12. Local development workflow

1. Copy `infra/.env.example` → `infra/.env` and `backend/.env.example` → `backend/.env`, then fill in local values.
2. `docker compose up -d` (add `--profile scan` for ClamAV).
3. `npm run db:migrate` (runs `prisma migrate deploy` with `MIGRATION_DATABASE_URL`) → `npm run db:seed:reference` → `npm run db:seed:dev` (synthetic data, refuses to run unless `APP_ENV=development`).
4. `npm run bootstrap:super-admin -- --username … --email …` (once).
5. `npm run start:dev`.

Tests use a separate database (`abhilekh_test`) and separate buckets (`*-test`), created by the test setup with owner and admin credentials.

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
