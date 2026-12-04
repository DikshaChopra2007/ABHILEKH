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
| object store | — | — | **Not configured yet.** The provider is still to be selected (Q-06). See "Open items" |
| ClamAV | — | — | Not added yet (Q-08, Q-34) |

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

**Not configured yet (Phase 5, AUTH-009, Q-27):** the conditional OTP login flow
for the `mfa-required` group, and the account-console restriction on profile
editing.

## First-time setup

1. Copy `.env.example` (repository root) to `.env`.
2. Replace every `CHANGE_ME` with a long random value. `.env` is git-ignored; never
   commit it.
3. Start the services and wait until both show `healthy` (Keycloak's first start
   takes about 1 minute).

## Everyday commands (run from the repository root)

```powershell
docker compose up -d                      # start (creates containers if needed)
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

## Open items

| Item | Status |
|---|---|
| Object store (`objectstore`, `objectstore-init`) | **Deferred by the product owner** until the Q-06 evaluation selects a provider. A placeholder comment marks its place in `docker-compose.yml`. The MinIO community image must not be used |
| ClamAV (`scan` profile) | Waiting on Q-08 and Q-34 |
| Prisma shadow database and `abhilekh_test` | Decided in the Prisma spike (Q-28). `abhilekh_owner` deliberately has no `CREATEDB` |
| Bootstrap Keycloak admin | Replace with a named administrator before any shared use (runbook) |
| WSL memory | Docker currently gets about 8 GB. Optionally cap it in `%UserProfile%\.wslconfig` (`memory=8GB`, `processors=4`) |

## Deviations from INFRASTRUCTURE_DESIGN.md

- `docker-compose.yml` and `.env.example` are at the **repository root**, as in
  IMPLEMENTATION_PLAN §2, so `docker compose` works without `-f`. The design
  suggested `infra/.env.example`.
- The `kc-admin-api` client scope on `abhilekh-backend-admin` is not in the
  design. It is required by Keycloak 26.8 (see above).
