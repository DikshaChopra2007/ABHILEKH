# ABHILEKH V1 — Local development infrastructure

This folder and the root `docker-compose.yml` run the services the backend needs
during development. The design is in
[`docs/versions/V1/design/INFRASTRUCTURE_DESIGN.md`](../docs/versions/V1/design/INFRASTRUCTURE_DESIGN.md).

> **Development only.** Keycloak runs in development mode over plain HTTP, and
> every secret is a local throwaway. Nothing here is a production deployment.
> Use synthetic data only (Q-05).

## What runs

| Service | Image (pinned by tag + digest) | Host port | Purpose |
|---|---|---|---|
| `postgres` | `postgres:17.12-alpine` | `127.0.0.1:5432` | Two databases: `abhilekh` (application) and `keycloak` |
| `keycloak` | `quay.io/keycloak/keycloak:26.8.2` | `127.0.0.1:8080` | OIDC identity provider; realm `abhilekh` |
| `objectstore` (profile `storage`) | `chrislusf/seaweedfs:4.56` | `127.0.0.1:9000` | S3-compatible object store. **PROVISIONAL**: SeaweedFS is recommended by the Q-06 evaluation but not yet approved for production |
| `clamav` (profile `scan`) | `clamav/clamav:1.4.7` (LTS) | `127.0.0.1:3310` | Malware scanning daemon (Q-08). Optional for everyday local work; required in CI, staging and production |

Profiles: `docker compose up -d` starts only PostgreSQL and Keycloak. Add
`--profile storage` and/or `--profile scan` for the others (about 1 GiB of RAM for
ClamAV's signatures).

The NestJS backend is not containerized yet. In development it runs on your
computer and connects to these services through the ports above.

```text
 Your computer (Windows)                      Docker (inside WSL 2)
 ───────────────────────                      ─────────────────────────────────────────
 backend (later, npm run start:dev) ──5432──► postgres ◄──── network "data" ────┐
 browser / tools ────────────────────8080──► keycloak ───── (JDBC to postgres) ─┘
                                              keycloak also on network "app" (backend/frontend later)
 Every port is bound to 127.0.0.1, so other machines on your network cannot reach them.
```

## Key ideas, briefly

- **Image pinning.** `postgres:17.12-alpine@sha256:…` names an exact image. A tag
  such as `17` can silently move to new content; a digest cannot. To upgrade, pull
  the new tag, read its release notes, and update both the tag and the digest.
- **Named volume `pg_data`.** Database files live in a Docker-managed volume
  inside WSL 2, not in this OneDrive folder. Syncing a live database corrupts it.
  Containers are disposable; the volume is what keeps your data.
- **Keycloak has no volume of its own.** It stores realms, users, clients and
  sessions in the `keycloak` database, so its data lives in `pg_data` too.
- **Health checks and `depends_on`.** Docker runs a check command in each container:
  `pg_isready` for PostgreSQL, and an HTTP check of `/health/ready` on Keycloak's
  internal management port 9000. Keycloak starts only after PostgreSQL reports
  *healthy*.
- **Restart policy `unless-stopped`.** Containers come back after a crash or a
  Docker Desktop restart, but not after you stop them yourself.
- **Resource limits.** PostgreSQL is capped at 512 MiB and Keycloak at 1 GiB
  (about 630 MiB used when idle). Container logs rotate at 3 × 10 MB per service.
- **`no-new-privileges`.** Processes in the containers cannot gain extra privileges.
- **Networks.** `data` holds PostgreSQL (and later the object store). `app` holds
  Keycloak (and later the backend and frontend). In production, `data` is
  `internal: true`, with no route out. In development it cannot be: an internal
  network cannot publish ports to your computer.

## Database roles (created once by `postgres/init/01-roles.sh`)

| Role | Can | Cannot |
|---|---|---|
| `postgres` | Everything (superuser) | — Used only for setup and emergencies |
| `abhilekh_owner` | Own the `abhilekh` database and schema; run migrations | Create databases or roles |
| `abhilekh_app` | `SELECT`, `INSERT`, `UPDATE` on tables the owner creates | `DELETE`, `TRUNCATE`, `DROP`, `CREATE`; connect to `keycloak` (AD-10) |
| `keycloak` | Own the `keycloak` database | Connect to `abhilekh` |

Databases: `abhilekh` (development), `abhilekh_test` (automated tests; same grants
as `abhilekh`), `abhilekh_shadow` (Prisma's scratch database; `abhilekh_app` cannot
connect) and `keycloak`. Application roles cannot connect to the `postgres` or
`template1` maintenance databases either.

`postgres/init/02-databases.sh` creates the test and shadow databases. It runs
automatically on a new volume. On an existing volume, run it by hand. It is
idempotent and never drops anything:

```powershell
docker compose exec -T postgres sh /docker-entrypoint-initdb.d/02-databases.sh
```

Every login needs a SCRAM-SHA-256 password, including inside the container. There
is no `trust` authentication.

**The init script runs only when the volume is empty.** Changing the script or
the passwords in `.env` later does **not** change an existing database. To rotate a
password: run `ALTER ROLE <role> PASSWORD '…'` as `postgres`, update `.env`, and
recreate the services that use it.

## Keycloak realm (`keycloak/realm-abhilekh.json`)

Imported on first start only. If the realm already exists, the import is skipped,
so edits to the file do not affect a running realm. Apply such changes in the
admin console (or through the admin API) as well as in the file.

What it sets up (AUTHORIZATION_DESIGN §2.1):

- **`abhilekh-web`:** confidential client. Authorization Code flow with **PKCE
  S256** only (no password grant, no implicit flow, no service account). Exact
  redirect URIs. An audience mapper adds `abhilekh-api` to access tokens.
  `fullScopeAllowed=false`, so Keycloak roles never reach application tokens (AD-03).
- **`abhilekh-api`:** audience only; no login flows.
- **`abhilekh-backend-admin`:** service account with only `manage-users`,
  `view-users` and `query-users` (Keycloak adds `query-groups` as part of
  `view-users`). It also needs the built-in `kc-admin-api` client scope: Keycloak
  26.8 rejects admin-API calls from tokens without the admin audience that scope
  adds.
- **Realm settings:**
  - access token 5 min; SSO idle 30 min, maximum 10 h; refresh-token rotation
  - brute-force lockout after 5 failures
  - self-registration off; username editing off; "forgot password" off (Q-16)
  - login and admin events stored for 90 days
  - group `mfa-required`
- **Client secrets** are `${…}` placeholders that Keycloak fills in from the
  environment at import, so no secret is in git.
- **User profile (Phase 5):** declares the admin-only attribute
  `abhilekh_user_id`, which provisioning uses to find a user again after a
  partial failure (Keycloak 26 silently drops undeclared attributes). Username,
  email and names are editable by administrators only (Q-27, approved
  2026-12-05: users manage only their own password and one-time codes). The
  source of truth is `keycloak/user-profile.json`; it is also embedded in the
  realm file. On an **existing** realm, apply it once (idempotent):

  ```powershell
  node infra/keycloak/apply-user-profile.mjs
  ```

  `--check` only verifies (exit 1 on a difference). The script logs in as the
  bootstrap admin from `.env` and prints no credential.

**Not configured yet (AUTH-009):** the conditional OTP login flow for the
`mfa-required` group and the role-based sync of that group. **Deferred to a
separate security milestone, SEC-MFA (D-9, approved to defer 2026-12-06); not
part of Phase 6.** No Keycloak realm change is made in Phase 6.

**Super Admin bootstrap (D-7, approved 2026-12-07; built in Phase 6
milestone M6):** the first Super Admin is created only by the server-side
Users CLI command `bootstrap-super-admin`. There is no HTTP route. It creates a
new user only, is refused while an ACTIVE or PENDING_PROVISIONING Super Admin
exists, and can be used for break-glass recovery when none exists. It never
handles passwords. Until SEC-MFA, the initial Super Admin signs in with a
password only.

## First-time setup

1. Copy `.env.example` (repository root) to `.env`.
2. Replace every `CHANGE_ME` with a long random value. `.env` is git-ignored; never
   commit it.
3. Start the services and wait until both show `healthy` (Keycloak's first start
   takes about 1 minute).

## Everyday commands (run from the repository root)

```powershell
docker compose --profile storage --profile scan up -d   # the full V1 infrastructure
docker compose up -d                      # PostgreSQL + Keycloak only
docker compose --profile storage --profile scan stop    # stop everything; keeps data
docker compose ps                         # status and health
docker compose logs -f keycloak           # follow logs (Ctrl+C to stop following)
docker compose logs --since 10m postgres  # recent logs
docker compose stop                       # stop; keeps containers and data
docker compose start                      # start stopped containers
docker compose restart keycloak           # restart one service
docker compose up -d --force-recreate     # rebuild containers; data kept in volumes
docker compose config --quiet             # validate the file (no output = valid; never paste full output: it shows secrets)
docker stats --no-stream                  # memory and CPU use
```

Open a database shell as the application role (it asks for the password from
`.env`):

```powershell
docker compose exec postgres psql -h 127.0.0.1 -U abhilekh_app -d abhilekh
```

Useful URLs:

- Keycloak admin console: http://localhost:8080/admin (bootstrap admin from `.env`)
- OIDC discovery: http://localhost:8080/realms/abhilekh/.well-known/openid-configuration

**Dangerous commands, avoid unless you mean it:**

- `docker compose down -v` and `docker volume rm abhilekh_pg_data` **delete all
  local data**, including Keycloak's configuration.
- `docker compose down` without `-v` is safe: it removes containers and networks only.

## Object store (provisional) — first-time setup

```powershell
docker compose --profile storage up -d objectstore
cd storage; npm ci; npm run provision; cd ..      # idempotent; safe to re-run
cd storage; npm run provision:check; cd ..        # verify only, changes nothing
```

`storage/` is the provider-neutral storage package (AD-05). Provisioning
creates the identities `admin`, `app`, `ops` and `backup` with allow-only IAM
policies, plus:

- `abhilekh-evidence`: versioned, Object Lock enabled at creation, default
  GOVERNANCE retention of `OBJECTSTORE_EVIDENCE_RETENTION_DAYS` (1 day until
  Q-18 fixes the period);
- `abhilekh-staging`: not versioned; lifecycle rule that expires objects and
  incomplete uploads after `OBJECTSTORE_STAGING_EXPIRY_DAYS` (1 day).

It then reads everything back and verifies that each identity works, that the
app cannot list evidence, and that anonymous access is refused. It never
deletes anything, and it stops without changing anything if `abhilekh-evidence`
exists without Object Lock.

Only `storage/src/provision/providers/seaweedfs.ts` is SeaweedFS-specific
(identities and policies through `weed shell`). The backend uses
`storage/src/index.ts` with the `S3_*` settings and never sees the provider.
Until Q-06 is approved, this command replaces the `objectstore-init` one-shot
service of the design.

## Database migrations (Prisma 7.10.1, `database/`)

```powershell
cd database; npm ci; npm run generate     # once (generated client is git-ignored)
npx prisma migrate status                 # as abhilekh_owner (prisma.config.ts reads ../.env)
npx prisma migrate deploy                 # apply migrations to "abhilekh"
npm run drift                             # migrations vs schema must be identical (exit 0)
npm test                                  # T-DB suite on abhilekh_test, as the REAL abhilekh_app role
```

## Verification suites

```powershell
cd tools/scan-conformance; npm run test:unit; npm run test:live; npm run test:outage   # ClamAV (needs --profile scan)
cd storage; npm test                                                                     # T-OBJ: evidence store + ClamAV workflow (needs --profile storage --profile scan)
cd tools/infra-check; npm ci; npm test                                                  # end-to-end (needs every profile)
cd backend; npm ci; npm test                                                             # backend foundation (build database/ and storage/ first; backend/README.md)
cd tools/storage-conformance; $env:PROVIDER="seaweedfs"; npm run run-all -- 3            # Q-06 evaluation stack
```

## Isolated Phase 6 test stack (`docker-compose.test.yml`)

Design: `docs/versions/V1/design/PHASE_6_TEST_ISOLATION_DESIGN.md`. A separate
Compose project, `abhilekh-test`, with its own PostgreSQL server
(`127.0.0.1:5433`, databases `abhilekh_phase6_migration_test` and
`abhilekh_phase6_migration_shadow`, server marker `cluster_name=abhilekh-test`)
and its own Keycloak (`127.0.0.1:8081`, realm `abhilekh-test` from
`keycloak/realm-abhilekh-test.json`). It shares no network, volume, file or
secret with the development project. The object store and ClamAV are replaced
by in-process stubs in the backend tests.

1. Create `.env.test` from `.env.test.example` with **new** random values;
   never copy a value from `.env`. Optional check (reads both files, prints
   key names only): `node tools/test-stack/compare-env-keys.mjs`.
2. Use only the launcher, from the repository root:

```powershell
node tools/test-stack/test-stack.mjs check full
```

| Command | Effect | Go-ahead needed |
|---|---|---|
| `check [db\|full]` | Read-only memory, image, port and configuration report | No |
| `up db --confirm` / `up full --confirm` | Check, then start (`--pull never`), wait healthy, verify the server marker (and issuer) | **Yes** |
| `status` | `docker compose ps` for the test project | No |
| `stop --confirm` | Stop the test containers; keeps the volume and the Keycloak container | **Yes** |
| `reset-idp --confirm` | Remove and recreate only `keycloak-test` (fresh realm) | **Yes**, each time |
| `run <suite>` | Run a test suite with a clean environment built from `.env.test` only | Covered by C13-12 |

The launcher never stops or changes a development service, never removes a
volume, and prints no secret. Removing the test volume is a product-owner action
only. `node tools/test-stack/realm-parity.mjs` checks that the test realm matches
the development realm except for its name.

## Open items

| Item | Status |
|---|---|
| Object store provider | **Awaiting approval** (OBJECT_STORE_EVALUATION.md). SeaweedFS runs provisionally. The MinIO community image must not be used |
| ClamAV licence and definitions terms | ⚖ Legal review before any release or distribution (THIRD_PARTY_LICENSES.md) |
| Bootstrap Keycloak admin | Replace with a named administrator before any shared use (runbook) |
| WSL memory | Docker currently gets about 8 GB. Optionally cap it in `%UserProfile%\.wslconfig` (`memory=8GB`, `processors=4`) |

## Deviations from INFRASTRUCTURE_DESIGN.md

- `docker-compose.yml` and `.env.example` are at the **repository root**, as in
  IMPLEMENTATION_PLAN §2, so `docker compose` works without `-f`. The design
  suggested `infra/.env.example`.
- The `kc-admin-api` client scope on `abhilekh-backend-admin` is not in the
  design. It is required by Keycloak 26.8 (see above).
- ClamAV is published on `127.0.0.1:3310` in development, because the backend
  runs on the host. The design says ClamAV is not published, and that still holds
  for staging and production.
- The object store is behind the opt-in `storage` profile, not in the default
  profile, until the provider is approved.
