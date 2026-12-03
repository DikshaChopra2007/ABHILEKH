# ABHILEKH V1 — Infrastructure and Development Setup Design

**Status:** PROPOSED — awaiting approval. Nothing is created or started until approval (IMPLEMENTATION_PLAN Phase 3).
**Target development machine:** Windows 11, 16 GB RAM, Docker Desktop (WSL 2 backend).

---

## 1. Service inventory

| Service | Purpose | V1 | Dev profile |
|---|---|---|---|
| `postgres` | `abhilekh` and `keycloak` databases | Required | default |
| `keycloak` | Identity provider | Required | default |
| `minio` | Object storage | Required (Q-06) | default |
| `minio-init` | One-shot: buckets, Object Lock, lifecycle, policies, users, encryption | Required | default (exits after it runs) |
| `clamav` | Malware scanning daemon | Optional (Q-08) | `scan` profile |
| `backend` | NestJS API | Required | `app` profile (developers usually run it on the host) |
| `frontend` | Next.js BFF | Frontend phase | not in the backend phases |
| `redis` | — | **Not included** (AD-11, Q-23) | — |

## 2. Image versions (pinned)

Floating tags (`latest`, `17`, `26`) are forbidden. Each image is pinned by **exact tag + digest** in `docker-compose.yml`. The candidate versions below are confirmed (the tag exists, the digest is recorded and release notes reviewed) at the start of Phase 3. They are not assumed final here:

| Image | Candidate | Notes |
|---|---|---|
| PostgreSQL | `postgres:17.6-alpine` (or the latest 17.x patch at Phase 3) | Needs ≥ 15. Keycloak 26 supports PostgreSQL 17 |
| Keycloak | `quay.io/keycloak/keycloak:26.x` (latest 26.x patch at Phase 3) | Pin the exact patch |
| MinIO server and `mc` | **Undetermined — Q-06** | MinIO's community edition changed its distribution in 2025 (pre-built community binaries and images were withdrawn, and the project moved to source-only/maintenance status). Before Phase 3, choose between: (a) the last published community image, pinned by digest, with an accepted risk of no security updates; (b) building from source internally; (c) the commercial MinIO distribution; (d) another S3-compatible store with Object Lock support. AD-05 (standard S3 API) keeps (d) open. AGPLv3 licensing must be reviewed by the organization |
| ClamAV | `clamav/clamav:1.4.x` (LTS line) | Freshclam runs in the container. Signatures go in a volume |
| Node.js (backend image) | `node:24.x-bookworm-slim` | Node 24 LTS. Pin the patch |

## 3. PostgreSQL configuration

- One instance, two databases: `abhilekh` and `keycloak`. **Separate instances are recommended in production** (Q-26).
- An init script (`infra/postgres/init/01-roles.sh`, run once by the image's entrypoint) reads passwords from the environment and creates:
  - roles `abhilekh_owner` (LOGIN, owns database `abhilekh` and schema `public`) and `abhilekh_app` (LOGIN, NOINHERIT, no CREATE on the schema);
  - role `keycloak` (LOGIN, owns database `keycloak`);
  - `REVOKE ALL ON DATABASE abhilekh FROM PUBLIC`; `REVOKE CREATE ON SCHEMA public FROM PUBLIC`;
  - `ALTER DEFAULT PRIVILEGES FOR ROLE abhilekh_owner IN SCHEMA public GRANT SELECT, INSERT, UPDATE ON TABLES TO abhilekh_app` and `GRANT USAGE, SELECT ON SEQUENCES TO abhilekh_app`. **DELETE and TRUNCATE are never granted** (AD-10).
- Table-specific narrowing (append-only and immutable tables, column-level INSERT on `audit_events`) is done **in migrations**, so it is versioned with the schema.
- Configuration (dev):
  - `shared_buffers=256MB`, `max_connections=50`
  - `log_min_duration_statement=500ms`, `log_connections=on`
  - `timezone='UTC'`, `password_encryption=scram-sha-256`
- `pg_hba.conf`: `scram-sha-256` only, no `trust`.
- Production: TLS (`ssl=on`), `log_statement=ddl`, WAL archiving for point-in-time recovery (Q-25), data volume on encrypted storage (Q-05).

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

## 5. MinIO configuration

- Single-node, single-drive in dev (`/data` volume). Production: multi-drive or multi-node erasure coding as chosen in Q-06 and Q-26 (single-drive gives no bit-rot healing).
- Root credentials from the environment, used only by `minio-init`.
- `minio-init` (`mc`) script, **idempotent**:
  1. `mc mb --with-lock abhilekh-evidence`. Object Lock **must** be enabled at creation; this also enables versioning.
  2. `mc retention set --default GOVERNANCE <period, Q-18> abhilekh-evidence`.
  3. `mc mb abhilekh-staging`; `mc ilm rule add --expire-days 1 abhilekh-staging`; add an abort-incomplete-multipart rule (1 day).
  4. Encryption per Q-05 (dev: `MINIO_KMS_SECRET_KEY` + `mc encrypt set sse-s3` on both buckets).
  5. Create users `abhilekh-app`, `abhilekh-ops`, `abhilekh-backup` and attach the policies from DOCUMENT_STORAGE_DESIGN §6 (policy JSON tracked under `infra/minio/policies/`).
  6. Verify that no anonymous policy exists on either bucket.
- The console port is bound to `127.0.0.1` in dev and not exposed in production.

## 6. Persistent volumes

| Volume | Mounted by | Contents | Backup |
|---|---|---|---|
| `pg_data` | postgres | Both databases | Yes (§9) |
| `minio_data` | minio | Staging + evidence | Evidence: yes |
| `clamav_db` | clamav | Signature database | No (re-downloadable) |
| `pg_wal_archive` (prod) | postgres | WAL archive | Yes |

On Windows, use **named Docker volumes** (inside the WSL 2 filesystem), not bind mounts to `C:\`. Bind mounts are slow and have permission issues. Do not place volumes inside the OneDrive-synced project folder: syncing a live database or object store corrupts it.

## 7. Network boundaries

| Network | Members | Notes |
|---|---|---|
| `abhilekh_app` | backend, keycloak, (frontend) | Application tier |
| `abhilekh_data` | postgres, minio, clamav, backend, keycloak, minio-init | `internal: true` in production (no external routing) |

Dev port bindings, **all bound to `127.0.0.1`**:

| Service | Port |
|---|---|
| postgres | 5432 |
| keycloak | 8080 |
| minio S3 | 9000 |
| minio console | 9001 |
| backend | 3000 |

ClamAV is not published at all.
Production: only the reverse proxy publishes 443. Backend, Keycloak and MinIO are reached through the proxy, or not at all in MinIO's case.

## 8. Environment variables

Two tracked templates: `infra/.env.example` (Compose services) and `backend/.env.example`. All values are placeholders. Real `.env` files are git-ignored.

| Variable | Used by | Example placeholder |
|---|---|---|
| `POSTGRES_PASSWORD` (superuser, init only) | postgres | `CHANGE_ME` |
| `ABHILEKH_OWNER_PASSWORD`, `ABHILEKH_APP_PASSWORD`, `KEYCLOAK_DB_PASSWORD` | postgres init, backend, keycloak | `CHANGE_ME` |
| `KC_BOOTSTRAP_ADMIN_USERNAME`, `KC_BOOTSTRAP_ADMIN_PASSWORD` | keycloak | `CHANGE_ME` |
| `KC_WEB_CLIENT_SECRET`, `KC_BACKEND_ADMIN_CLIENT_SECRET` | keycloak import, frontend, backend | `CHANGE_ME` |
| `MINIO_ROOT_USER`, `MINIO_ROOT_PASSWORD` | minio, minio-init | `CHANGE_ME` |
| `MINIO_KMS_SECRET_KEY` (dev only) | minio | `abhilekh-dev-key:<base64-32-bytes>` |
| `MINIO_APP_ACCESS_KEY`, `MINIO_APP_SECRET_KEY` | minio-init, backend | `CHANGE_ME` |
| `MINIO_OPS_*`, `MINIO_BACKUP_*` | minio-init, operators | `CHANGE_ME` |
| `DATABASE_URL` | backend runtime (`abhilekh_app`) | `postgresql://abhilekh_app:CHANGE_ME@localhost:5432/abhilekh?schema=public` |
| `MIGRATION_DATABASE_URL` | migration CLI (`abhilekh_owner`) | as above, owner role |
| `OIDC_ISSUER`, `OIDC_AUDIENCE`, `OIDC_ALLOWED_AZP`, `OIDC_JWKS_CACHE_SECONDS` | backend | `http://localhost:8080/realms/abhilekh`, `abhilekh-api`, `abhilekh-web`, `600` |
| `KEYCLOAK_ADMIN_BASE_URL`, `KEYCLOAK_ADMIN_REALM`, `KEYCLOAK_ADMIN_CLIENT_ID`, `KEYCLOAK_ADMIN_CLIENT_SECRET` | backend | — |
| `S3_ENDPOINT`, `S3_REGION`, `S3_FORCE_PATH_STYLE`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `S3_STAGING_BUCKET`, `S3_EVIDENCE_BUCKET` | backend | `http://localhost:9000`, `us-east-1`, `true`, … |
| `UPLOAD_MAX_BYTES`, `UPLOAD_MAX_CONCURRENT_PER_USER`, `UPLOAD_MAX_CONCURRENT_GLOBAL` | backend | `104857600`, `2`, `8` |
| `SCAN_MODE`, `CLAMAV_HOST`, `CLAMAV_PORT`, `SCAN_TIMEOUT_MS` | backend | `disabled` / `required` |
| `APP_PORT`, `APP_ENV`, `APP_CORS_ORIGINS`, `APP_TRUST_PROXY_HOPS`, `LOG_LEVEL`, `BUSINESS_TIMEZONE`, `CURSOR_HMAC_KEY` | backend | `3000`, `development`, `http://localhost:3001`, `0`, `info`, `Asia/Kolkata`, `CHANGE_ME` |

**Rotation:** DB passwords (`ALTER ROLE` + redeploy), client secrets (regenerate in Keycloak + redeploy), MinIO keys (`mc admin user svcacct` / new user + redeploy). Each rotation is documented in a runbook.

## 9. Backup strategy (NFR-REL-004)

As in DOCUMENT_STORAGE_DESIGN §11:

1. PostgreSQL `pg_dump -Fc` of `abhilekh` **then** `keycloak`, encrypted.
2. **After** the dump, mirror the evidence bucket to the backup target.
3. Record the sizes, checksums and duration in a backup log.

Production adds WAL archiving. A restore drill is performed before V1 release (TESTING_STRATEGY §9) and documented in `docs/versions/V1/runbooks/BACKUP_RESTORE.md` (created in Phase 10).

## 10. Health checks

| Service | Check |
|---|---|
| postgres | `pg_isready -U abhilekh_owner -d abhilekh` |
| keycloak | `GET /health/ready` on the management port (9000 inside the container) |
| minio | `GET /minio/health/ready` |
| clamav | `clamdcheck` / `PING` |
| backend | `GET /api/v1/health/ready` |

`depends_on` uses `condition: service_healthy` (backend waits for postgres, keycloak and minio, and for `minio-init` to complete successfully).

## 11. Resource budget (16 GB Windows machine)

| Service | Memory limit (dev) |
|---|---|
| postgres | 512 MiB |
| keycloak | 1 GiB |
| minio | 512 MiB |
| clamav (optional) | 2 GiB (signature reload peaks) |
| backend (if containerized) | 512 MiB |
| **Total** | **~2.5 GiB without ClamAV, ~4.5 GiB with it** |

Recommended `%UserProfile%\.wslconfig`: `memory=8GB`, `processors=4`. That leaves enough for the IDE, browser and host-side Node processes.

## 12. Local development workflow

1. Copy `infra/.env.example` → `infra/.env` and `backend/.env.example` → `backend/.env`, then fill in local values.
2. `docker compose up -d` (add `--profile scan` for ClamAV).
3. `npm run db:migrate` (runs `prisma migrate deploy` with `MIGRATION_DATABASE_URL`) → `npm run db:seed:reference` → `npm run db:seed:dev` (synthetic data, refuses to run unless `APP_ENV=development`).
4. `npm run bootstrap:super-admin -- --username … --email …` (once).
5. `npm run start:dev`.

Tests use a separate database (`abhilekh_test`) and separate buckets (`*-test`), created by the test setup with owner credentials.

## 13. Production configuration considerations (Q-26)

- Target environment not yet defined. Assumed: a single Linux host or small VM set running Compose, behind a TLS reverse proxy.
- Separate PostgreSQL instances for the application and for Keycloak; encrypted volumes (Q-05); off-host encrypted backups.
- `APP_ENV=production` disables Swagger (or protects it), enforces non-placeholder secrets and requires HTTPS issuer URLs.
- Containers run as non-root, with read-only root filesystems where possible, `no-new-privileges`, and resource limits.
- Hosts are NTP-synchronized.

## 14. Startup and shutdown

**Startup order:**

1. postgres
2. keycloak, minio (in parallel)
3. minio-init (one-shot)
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
