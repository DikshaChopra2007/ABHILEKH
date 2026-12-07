# ABHILEKH V1 — Phase 6 Isolated Test Environment (Option B)

**Status: APPROVED by the product owner on 2026-12-07 (revision 2). Nothing here is implemented, created or started.**

**The approval covers the design only. It doesn't authorize implementation, creating containers, volumes, networks, databases or realms, or running SQL or migrations.** Those follow C13-12 (**approved 2026-12-07**, with boundaries, proposal §0e) and, for each test-stack start, reset or stop, the product owner's go-ahead at the time (§5, §8).

- The product owner chose Option B on 2026-12-07: a separate PostgreSQL test server and a dedicated Keycloak test realm, so that development data is protected by infrastructure where practical, not only by application checks.
- This design is referenced by the corrected implementation plan (C13-12, [proposal](PHASE_6_FINAL_DESIGN_PROPOSAL.md) §12.1), which was **approved on 2026-12-07** with boundaries (proposal §0e).
- No Docker service, volume, network, database, realm, user or file outside `docs/` has been created or changed. No container was started or stopped. No SQL or migration was run.

**Revision 2** (after the product owner's review): a resource-checked startup procedure (§5); no dependency on the development object store or ClamAV (§4); an exact statement of what is and isn't guaranteed (§6); the Keycloak test lifecycle (§7).

**Evidence base** (read-only, 2026-12-07):
- Files: `docker-compose.yml`, `.env.example`, `.gitignore`, `infra/postgres/init/*`, `infra/keycloak/*`, `database/` test harness and Prisma config, `backend/test/**`, `backend/src/platform/{config,health,storage}/*`, `storage/src/evidence-store.ts`.
- Commands: `docker ps`, `docker volume ls`, `docker network ls`, `docker stats --no-stream`, `docker info`, `docker image ls --digests`; Windows performance counters for memory; listening ports.
- The real `.env` was **not** read (it holds secrets); where it matters, `.env.example` is assumed.

---

## 1. Current state (findings)

| Area | Finding | Consequence for Phase 6 |
|---|---|---|
| Compose | One project, `name: abhilekh`; services `postgres`, `keycloak`, `objectstore` (profile `storage`), `clamav` (profile `scan`); networks `abhilekh_app`, `abhilekh_data`; all ports published on `127.0.0.1` only | A second project keeps the test stack apart from every dev resource name |
| Volumes | `abhilekh_pg_data` (dev PostgreSQL, including the `keycloak` database), `abhilekh_clamav_db`, `abhilekh_objectstore_data`; four `abhilekh-eval-*` volumes from the object-store evaluation | None is reused or touched |
| Images | `postgres:17.12-alpine@sha256:f9cf…` (424 MB) and `keycloak:26.8.2@sha256:7e66…` (750 MB) are **already present locally with the pinned digests** | The test stack can start with `--pull never`: no download |
| PostgreSQL | Dev server holds `abhilekh`, `abhilekh_test`, `abhilekh_shadow`, `keycloak`. Roles `abhilekh_owner` (NOCREATEDB), `abhilekh_app` (NOINHERIT); SCRAM everywhere | Test roles must keep these **names** (the migrations grant to `abhilekh_app` by name); separation comes from a different server and different passwords |
| Keycloak (dev) | `start-dev --import-realm`; stores its data in the dev PostgreSQL `keycloak` database. Realm `abhilekh` with clients `abhilekh-web`, `abhilekh-api`, `abhilekh-backend-admin`, group `mfa-required`, embedded user-profile component | A test realm inside the dev Keycloak would be written to the dev server: a separate test Keycloak is used instead |
| Database tests | `database/test/helpers.ts` loads the root `.env`, targets `abhilekh_test`, and its reset drops every table, function and enum type there; drift checks use `abhilekh_shadow` (wiped by Prisma) | Retargeted; never run against the dev server in Phase 6 |
| Backend tests | `test-app.ts` loads the root `.env` (overridable by `ABHILEKH_ENV_FILE`); with `DATABASE_URL` empty they use the **dev** database `abhilekh`. B-KC tests create and delete users in the **dev** realm; `test/support/keycloak.ts` and `keycloak-attr.ts` hard-code realm `abhilekh` and `KEYCLOAK_PORT` | Retargeted to the test stack |
| **Readiness checks** (`health.service.ts`) | Check PostgreSQL, the object store, the Keycloak JWKS and, when `SCAN_MODE=required`, ClamAV. They run on `/health/ready` **and automatically in a background warm-up after every app start** (unless `HEALTH_STARTUP_GRACE_MS=0`) | Every backend test that starts the app contacts the object store and ClamAV |
| **Object-store readiness** (`storage/src/evidence-store.ts` `checkReadiness`) | Reads the evidence bucket's Object Lock configuration, then **writes and deletes a probe object** `uploads/<uuid>` in the staging bucket, with the app's S3 keys | Today's backend tests **write to the development object store**. Must not continue in Phase 6 |
| ClamAV readiness | A TCP `zPING` → `PONG` probe; clamd has no authentication | A misdirected probe reaches dev ClamAV; must be prevented by configuration |
| Backend config | Keycloak base URL and realm come from `OIDC_ISSUER`; `ABHILEKH_ENV_FILE` selects the env file; `SCAN_MODE` is `required` or `disabled`, and production refuses `disabled` | **No application change is needed** for any part of this design |
| `.gitignore` | Ignores `.env` and `.env.*` except `.env.example` | `.env.test.example` needs an explicit exception |

**Resources measured on 2026-12-07:**

| Measure | Value |
|---|---|
| Host RAM | 15.7 GB; **available 1.0 GB** (performance counter `\Memory\Available MBytes`, which counts free + standby memory); commit charge 31.1 GB of a 40.7 GB limit (heavy page-file use) |
| WSL / Docker VM | No `.wslconfig` (default: up to half the host RAM); Docker reports 7.6 GiB; `vmmemWSL` working set 1.03 GB |
| Dev containers | PostgreSQL 45 MiB, Keycloak 650 MiB, ClamAV 948 MiB, object store 167 MiB (about 1.8 GiB) |
| CPU, disk | 12 logical CPUs; 25.7 GB free on C: |
| Ports | In use: `5432`, `8080`, `9000`, `3310` (all `127.0.0.1`). Free: `5433`, `8081` (the test ports) |

---

## 2. Final architecture

```text
 Windows host
 ├─ dev project "abhilekh" (unchanged, never touched by test tooling)
 │    postgres :5432   keycloak :8080   objectstore :9000   clamav :3310
 │    networks abhilekh_app, abhilekh_data; volumes abhilekh_pg_data, …
 │
 ├─ test project "abhilekh-test" (docker-compose.test.yml, .env.test)
 │    network abhilekh-test_test (joined by nothing else)
 │    postgres-test :5433  ── volume abhilekh-test_pg_test_data
 │    keycloak-test :8081  ── no volume (realm re-imported on recreation)
 │
 └─ test runner (Node, on the host), started only by the test launcher
      environment built from .env.test only (§6.2)
      in-process stubs: S3 readiness stub, clamd stub, fake OIDC issuer (existing)
      connects only to :5433, :8081 and its own loopback stubs
```

### 2.1 Test Compose project

`docker-compose.test.yml`, **`name: abhilekh-test`**, used only through the launcher (§5), which always passes `-p abhilekh-test -f docker-compose.test.yml --env-file .env.test`:
- every container, network and volume name starts with `abhilekh-test`; commands on one project can't touch the other;
- it references only test variables, so dev secrets are never needed to start it;
- **no `depends_on` on any dev service, and no dev network, volume or file is mounted.**

| Service | Image | Storage | Port | Network | Memory limit | Expected use |
|---|---|---|---|---|---|---|
| `postgres-test` | Dev's pinned PostgreSQL image | Volume `pg_test_data` (persistent) | `127.0.0.1:5433` | `test` | **256 MiB** | about 50–100 MiB |
| `keycloak-test` | Dev's pinned Keycloak image | Keycloak's development file store in the container; **no volume** | `127.0.0.1:8081` | `test` | **768 MiB** (JVM heap 70% of it, as dev) | about 650 MiB; more CPU during the first import |

- **PostgreSQL** settings as dev (SCRAM for local and host connections, UTC, `password_encryption=scram-sha-256`), plus **`cluster_name=abhilekh-test`** (the server marker, §6.3), `shared_buffers=64MB`, `max_connections=30`.
- **Keycloak:** `start-dev --import-realm`, `KC_HOSTNAME=http://localhost:8081`, so the issuer is `http://localhost:8081/realms/abhilekh-test`. Its storage is the development file store; whether `start-dev` uses it by default in 26.8.2 is verified at implementation (otherwise set explicitly).

### 2.2 Test PostgreSQL contents

Created by `infra/postgres/test-init/01-test-roles-and-databases.sh`, mounted only into `postgres-test`. It runs **once, when `pg_test_data` is first created**, and never drops anything:
- roles `abhilekh_owner` and `abhilekh_app`, with dev's attributes and **test passwords**;
- `abhilekh_phase6_migration_test` (owner `abhilekh_owner`; schema ownership, `REVOKE … FROM PUBLIC`, `CONNECT` for `abhilekh_app` and default privileges as dev `abhilekh`);
- `abhilekh_phase6_migration_shadow` (owner only; `abhilekh_app` can't connect);
- `REVOKE CONNECT, TEMPORARY` on `postgres` and `template1` from PUBLIC.

No database named `abhilekh`, `abhilekh_test`, `abhilekh_shadow` or `keycloak` exists on the test server.

### 2.3 Keycloak test realm `abhilekh-test`

`infra/keycloak/realm-abhilekh-test.json`, imported only by `keycloak-test`:
- the same security settings as `realm-abhilekh.json` (token and session lifetimes, brute-force protection, events, no registration, the embedded user-profile component with `abhilekh_user_id`, group `mfa-required`);
- **separate clients with separate credentials:** they exist only in this realm on the test Keycloak and share only their client IDs with the dev clients (`abhilekh-web`, `abhilekh-api`, `abhilekh-backend-admin`), so the backend needs no new configuration keys; secrets come from `.env.test`;
- no human users; only the backend-admin service account;
- the optional Direct Access Grants client that TESTING_STRATEGY §2 foresees isn't needed by Phase 6 (B-KC logs in with Authorization Code + PKCE) and isn't added;
- a **realm parity check** fails on any difference from `realm-abhilekh.json` other than realm name, secrets, URLs and display name.

---

## 3. Credentials and environment

- **`.env.test`** (git-ignored; created by the product owner from the template; never read or printed by Claude) with **independently generated** values:
  - test PostgreSQL superuser password (used only by the container's init);
  - test passwords for `abhilekh_owner` and `abhilekh_app`;
  - test Keycloak bootstrap admin (used only by the container) and test secrets for `abhilekh-web` and `abhilekh-backend-admin`;
  - non-secret settings: `ABHILEKH_TEST_STACK=abhilekh-test`, `POSTGRES_HOST=127.0.0.1`, `POSTGRES_PORT=5433`, `KEYCLOAK_PORT=8081`, `OIDC_ISSUER=http://localhost:8081/realms/abhilekh-test`, the two test database names, `SCAN_MODE=required`, test bucket names, dummy S3 keys for the stub, `APP_ENV=development`.
- **`.env.test.example`**: committed template, `CHANGE_ME` values only, with a warning that no value may be copied from `.env`.
- Variable **names** match those the code already reads, so `database/src/urls.ts` and the backend configuration work unchanged.
- The **container-only** variables (test superuser password, test Keycloak bootstrap admin) are passed to Compose but **removed from the test runner's environment** by the launcher (§6.2).

---

## 4. Development dependencies: object store and ClamAV

**Finding.** Phase 5 and Phase 6 store no files and scan nothing. The backend touches the object store and ClamAV **only in readiness checks**. Those checks run on `/health/ready` and in the warm-up after every app start, and the object-store check **writes and deletes a probe object** in the dev staging bucket.

**Options:**

| Option | What | Memory | Verdict |
|---|---|---|---|
| A | Dedicated test object store (SeaweedFS) and test ClamAV containers | About 0.2–1.5 GiB for SeaweedFS plus about 1–3 GiB for ClamAV, a signature download and a cold start of over a minute | **Not proposed:** doesn't fit the measured memory; Phase 6 doesn't exercise storage or scanning |
| **B** | **In-process protocol stubs** started by the test harness on ephemeral loopback ports: an S3 stub that implements exactly the readiness calls (`GetObjectLockConfiguration` answering GOVERNANCE with a default retention; `PutObject` and `DeleteObject` on the staging bucket), and a clamd stub that answers `zPING` with `PONG` | A few MiB inside the test process | **Proposed** |
| C | `SCAN_MODE=disabled` and skipping the object-store check | — | **Rejected:** it would disable a security check and change what the tests exercise |

**With Option B:**
- **Production code is unchanged.** `SCAN_MODE` stays `required`; both readiness checks run exactly as in production, against stubs. Only configuration differs (`S3_ENDPOINT`, `CLAMAV_HOST`, `CLAMAV_PORT`), the same pattern Phase 5 already uses with its fake OIDC issuer.
- **Fail closed:** `.env.test` points `S3_ENDPOINT` and `CLAMAV_PORT` at a closed loopback port. If a stub isn't started, readiness fails; it never falls through to a dev service. The launcher refuses `9000` and `3310` anywhere in the test configuration (§6.3).
- **Existing failure tests are unchanged:** B-DEP-02 and B-DEP-04 already point at closed endpoints; B-DEP-05 (`SCAN_MODE=disabled`, development only) keeps testing that switch.
- **Coverage change, stated openly:** B-E2E-03 ("all dependencies reachable") and B-RES-06 ("real stack") would run against the test PostgreSQL, the test Keycloak and the two stubs. They still prove the readiness code paths, but no longer prove that the *real* SeaweedFS and ClamAV answer. That proof stays with the Phase 4 suites (T-STORE conformance, scan conformance), which Phase 6 neither changes nor runs. The test names will say "test stack".
- **What the stubs do not prove:** the S3 wire format beyond the three calls, Object Lock enforcement, signature checking, or real malware scanning. None is used by Phase 6.

---

## 5. Safe startup and shutdown

### 5.1 Launcher

One Node script, **`tools/test-stack/test-stack.mjs`** (no new dependencies), is the only supported way to operate the test stack. It:
- always uses `-p abhilekh-test -f docker-compose.test.yml --env-file .env.test`; it has **no code path that names the dev project, its services, networks or volumes**;
- **never** runs `down -v`, `volume rm`, `system prune` or any command against dev containers, and never stops, restarts or reconfigures a dev service;
- prints values of no secret.

| Command | Effect | Needs the product owner's go-ahead |
|---|---|---|
| `check` | Read-only resource and configuration report (§5.2); starts nothing | No |
| `up db --confirm` | Runs `check` for `postgres-test` only; if it passes, `docker compose … up -d --no-deps --pull never postgres-test`; waits for healthy; runs the server-marker check | **Yes** (the first time it also creates the volume, roles and databases) |
| `up full --confirm` | Same for `postgres-test` **and** `keycloak-test`; waits for both; checks issuer and realm | **Yes** |
| `status` | `ps` of the test project only | No |
| `stop --confirm` | `docker compose … stop` for the test project only. Keeps the volume and the Keycloak container | **Yes** |
| `reset-idp --confirm` | Removes and recreates **only** `keycloak-test` (fresh realm import, §7) | **Yes**, each time |

Removing `pg_test_data` has **no launcher command**: it is a product-owner action only.

### 5.2 Resource check (runs before every `up`, refuses on failure)

| Check | How (read-only) | Pass condition |
|---|---|---|
| Docker reachable | `docker info` | Answers; reports total memory `MemTotal` |
| Images present | `docker image inspect` with the pinned digests | Both present (so `--pull never` can't download) |
| Docker headroom | `MemTotal` − sum of current usage of all running containers (`docker stats --no-stream`) | ≥ **sum of the selected services' limits + 512 MiB** |
| Host memory | Windows counter `\Memory\Available MBytes` | ≥ **sum of the selected services' limits + 768 MiB** (test runner: Node test process, backend app instances, `tsc`; an estimate to be measured in M1 Part A) **+ 512 MiB** reserve |
| Ports | `5433` (and `8081` for `full`) free, or already bound by this project's own containers | Free or ours |
| Env file | `.env.test` exists and contains `ABHILEKH_TEST_STACK=abhilekh-test` (values not printed) | Present |
| Dev ports | No test URL or port uses `5432`, `8080`, `9000` or `3310` | None |

**Thresholds this gives:**

| Selection | Container limits | Docker headroom needed | Host available needed |
|---|---|---|---|
| `db` | 256 MiB | 768 MiB | **1.5 GiB** |
| `full` | 1 GiB | 1.5 GiB | **2.25 GiB** |

**At the measured state (host available 1.0 GB), `check` would refuse both `db` and `full`.** The launcher then stops and reports. It does **not** stop ClamAV or any other service, and doesn't suggest doing so. Freeing memory (for example by closing other applications, or by the product owner's own decision about dev services) is outside the tooling. The thresholds are design constants. Lowering them needs the product owner's approval.

### 5.3 Report printed by `check` and `up`

For each selected service: memory limit, expected use, and whether its image is present. Then the current Docker headroom and host available memory, the thresholds and pass or fail, the expected impact ("the Docker VM may grow by up to N MiB; host available memory falls by about the same; dev containers are unaffected"), and what will be created on a first start (network, volume, roles, databases, realm).

### 5.4 Only the services a run needs

| Test run | Services |
|---|---|
| Database suites (M1), drift checks, migration atomicity | `db` |
| Backend suites with the fake issuer (B-AUTH, B-DEP, B-RES, app e2e, most Phase 6 HTTP tests) | `db` |
| B-KC, provisioning, bootstrap, identity sync and credential reset against real Keycloak (M3, M6, M7) | `full` |

### 5.5 Shutdown

After a test session, `stop --confirm` stops only the test containers. The PostgreSQL volume keeps the test data; the Keycloak container (and its realm) is kept until `reset-idp`. A resource check runs again before the next `up`.

---

## 6. Isolation guarantees and limitations

### 6.1 Three kinds of protection, not equivalent

| Kind | Holds even if the test code is wrong? | Examples |
|---|---|---|
| **Infrastructure** | **Yes** | Separate servers, volume, network, Compose project |
| **Credential** | **Yes, provided** the test credentials differ from the dev ones and dev credentials are absent from the test process | SCRAM login to dev PostgreSQL fails; the dev Keycloak admin API refuses test secrets |
| **Application** | **No**: it depends on the checks being correct and being called | Preflight, endpoint deny-list, origin assertions |

**Application-level checks are not network isolation.** They stop known mistakes; they don't stop an arbitrary connection from a host process.

### 6.2 What is guaranteed

| # | Guarantee | Kind |
|---|---|---|
| G-1 | Test data is stored on a different PostgreSQL server and volume; no test container mounts a dev volume | Infrastructure |
| G-2 | Test-project Compose commands can't address dev containers, networks or volumes (project namespace), and the launcher never names them | Infrastructure (plus launcher) |
| G-3 | **Test containers** can't reach dev containers over Docker networks | Infrastructure |
| G-4 | The test Keycloak has no `abhilekh` realm and no dev data; the dev realm file isn't mounted into it | Infrastructure |
| G-5 | The test process can't **authenticate** to dev PostgreSQL or the dev Keycloak admin API | Credential (conditional, §6.4 L-2) |
| G-6 | Dev credentials are not in the test process: the launcher spawns test processes with an environment built **only** from an allow-list (OS essentials such as `PATH`, `SYSTEMROOT`, `TEMP`) plus the values of `.env.test`, **not inheriting the shell**; `ABHILEKH_ENV_FILE` points to `.env.test`; the database helpers read `.env.test`; nothing reads the root `.env` | Application (launcher) |
| G-7 | Each test process refuses to start if its environment contains any variable that only the dev setup or the containers use (`POSTGRES_PASSWORD`, `KC_BOOTSTRAP_ADMIN_*`, `KEYCLOAK_DB_PASSWORD`, `OBJECTSTORE_*_KEY`) | Application |
| G-8 | **Before any operation**, every test process verifies its endpoints (§6.3) and exits non-zero on any mismatch | Application |

### 6.3 Preflight: endpoint verification before any operation

**Static checks (before any connection):**
- `ABHILEKH_TEST_STACK=abhilekh-test`; `APP_ENV` not `production`;
- every host is `127.0.0.1` or `localhost`;
- **deny-list:** ports `5432`, `8080`, `9000`, `3310` are refused in every URL or port setting, including per-test overrides (enforced inside `testConfig()` and the database helpers' pool and Prisma factories);
- PostgreSQL port `5433`; database names from the allow-list `abhilekh_phase6_migration_test`, `abhilekh_phase6_migration_shadow` only;
- `MIGRATE_DATABASE_URL` and `SHADOW_DATABASE_URL` set explicitly and passing the same checks;
- `OIDC_ISSUER` exactly `http://localhost:8081/realms/abhilekh-test`. Per-test overrides may point only to the in-process fake issuer (an ephemeral loopback port) or to the reserved unreachable port `1`, as Phase 5 already does.

**Live checks (read-only, before any write):**
- PostgreSQL, for each role used: `SHOW cluster_name` returns `abhilekh-test`, and `current_database()` is in the allow-list. The dev server has no cluster name, so a dev connection fails here even if it authenticated.
- Keycloak (`full` runs only): the discovery document at `OIDC_ISSUER` reports exactly that issuer; `GET /realms/abhilekh-test` answers with realm `abhilekh-test`.
- Stubs: the S3 and clamd stubs are listening on the configured loopback ports.

**During tests:** the Keycloak admin helpers build every URL from the verified issuer and assert, before each request, that the origin is `http://localhost:8081` and the path is under `/admin/realms/abhilekh-test/`. The PostgreSQL pool and Prisma factories accept only URLs that passed the preflight.

### 6.4 What is not guaranteed (limitations)

| # | Limitation | Why | What reduces it |
|---|---|---|---|
| L-1 | **A host test process can open a TCP connection to any `127.0.0.1` port, including the dev services.** There is no network-level isolation for host processes | Tests run on the Windows host. Host processes aren't attached to Docker networks, and dev ports are published on the same loopback address. A containerized runner was considered and not adopted: Windows-installed dependencies, Docker Desktop's `host.docker.internal` usually reaches host ports anyway, and it isn't lightweight | G-5…G-8 |
| L-2 | G-5 depends on the test passwords and secrets **differing** from the dev ones. The role names are identical by necessity | Claude reads neither env file, so it can't verify this | The product owner generates `.env.test` independently. Optional: a **product-owner-run** comparison tool that reads both files and prints only "all different" or the names of equal keys (never values); it is not part of any test process |
| L-3 | **Unauthenticated dev endpoints stay reachable** by a misconfigured host process: dev ClamAV (clamd has no authentication), the dev Keycloak's public discovery and JWKS endpoints, the dev object store's anonymous responses (403) | Same as L-1 | Deny-list of the dev ports; stubs instead of these services; fail-closed defaults |
| L-4 | A process started **outside the launcher** (for example plain `node --test` from a shell that has dev variables exported) doesn't get G-6 | The launcher can't control other processes | G-7 and G-8 still run inside every test process and refuse; the npm `test` scripts call the launcher |
| L-5 | Memory is tight (§5.2): at the measured state the stack wouldn't start | Measured: 1.0 GB available | The check refuses rather than risking the machine |
| L-6 | Not verified until implementation: Keycloak 26.8.2 `start-dev` storage default and import behaviour; `SHOW cluster_name` readable by `abhilekh_app`; Prisma's atomicity and `migrate resolve` sequence; the test runner's real memory use | Needs a running test stack | Checked first in M1 Part A and reported before anything relies on it |
| L-7 | Synthetic Phase 5 rows already in the dev database `abhilekh`, and any probe objects earlier runs left in the dev staging bucket (the probe deletes its own object, and staging objects expire after a day per `.env.example`) | Created before this design | Untouched; cleaning them is a separate decision |

---

## 7. Keycloak test lifecycle

| Stage | What happens | Authorization |
|---|---|---|
| **Initialization** | On creation of the `keycloak-test` container (`up full`), `--import-realm` imports `realm-abhilekh-test.json` (mounted read-only) into an empty store, substituting the test secrets. The dev realm file isn't mounted | **Yes** (part of `up full`) |
| **Persistence** | The realm and any test users live in the container's development file store. They **survive `stop` and `start`** and are **lost when the container is removed**. No volume | — |
| **Realm-file changes** | Picked up only on recreation, because the import skips a realm that already exists | — |
| **Clean-up during runs** | As in Phase 5, each test deletes the Keycloak users it created (in `abhilekh-test` only); their ABHILEKH rows stay in the test database, deactivated, with the synthetic prefix | Covered by C13-12 |
| **Recreation (full reset)** | `reset-idp --confirm` removes and recreates only `keycloak-test`: a fresh realm with no users | **Yes**, each time |
| **Shutdown** | `stop --confirm` keeps the container and realm | **Yes** |

**Why automated tests can't delete or modify dev Keycloak users or configuration:**
1. **Infrastructure:** a separate Keycloak server with its own store; the dev realm `abhilekh` doesn't exist there; the dev Keycloak has no `abhilekh-test` realm.
2. **Credentials:** creating or deleting users needs an admin token. The test process holds only the test realm's `abhilekh-backend-admin` secret, which the dev Keycloak rejects. It doesn't hold the dev bootstrap admin or dev client secrets (G-6, G-7).
3. **Application:** issuer and realm verified before any operation (§6.3); every admin request asserted to target `localhost:8081/admin/realms/abhilekh-test/`; port `8080` deny-listed.

With layers 1 and 2, a misdirected admin request fails even if layer 3 had a bug.

---

## 8. Test execution workflow

| Step | Action | Authorization |
|---|---|---|
| 0 | Product owner creates `.env.test` from the template with new random values | Product owner |
| 1 | `test-stack check`: resource and configuration report | None (read-only) |
| 2 | `test-stack up db --confirm` (first time: creates network, volume, roles, databases) | **Yes** |
| 3 | **Phase 5 database baseline:** `migrate deploy` of the two existing migrations into the empty test database; `migrate status` up to date; existing database suite (retargeted) green; drift against the test shadow clean | C13-12 |
| 4 | `test-stack up full --confirm` when Keycloak is needed | **Yes** |
| 5 | **Phase 5 backend baseline:** unit, B-AUTH, B-DEP, B-RES and app e2e (`db` + stubs), B-KC (`full`, realm `abhilekh-test`). Report and stop (end of M1 Part A) | C13-12 |
| 6 | Gate 1: regenerate the Prisma Client in a scratch copy; typecheck the backend | C13-12 (no database) |
| 7 | Gate 2: write the schema; generate Part 1 against the **test shadow**; add Part 2 | C13-12 |
| 8 | Gate 3: atomicity on `abhilekh_phase6_migration_test` (broken copy fails, nothing remains, marked rolled back, no reset); then the real migration, the M0b §12 tests and the drift checks | C13-12 |
| 9 | M3–M8: every database and integration suite on the test stack only, starting only the services each run needs (§5.4) | C13-12, plus a go-ahead for each `up` |
| 10 | Reset of `abhilekh_phase6_migration_test` (only for a migrations-from-empty rerun): refused unless `ABHILEKH_ALLOW_TEST_DB_RESET=abhilekh_phase6_migration_test` is set for that run and the preflight passes | **Yes**, each time |
| 11 | `reset-idp --confirm` | **Yes**, each time |
| 12 | `stop --confirm` at the end of a session | **Yes** |
| — | Development database migration | **Separate explicit approval** after gates 1–3 |

**Never run in Phase 6:** any suite against the dev server, `abhilekh_test`, `abhilekh_shadow`, the dev realm, the dev object store or dev ClamAV; `tools/infra-check` integration tests; the Phase 4 storage and scan conformance suites.

---

## 9. Files that will change during implementation (after approval only)

**New:**

| File | Purpose |
|---|---|
| `docker-compose.test.yml` | Project `abhilekh-test`: `postgres-test`, `keycloak-test`, network `test`, volume `pg_test_data`; memory limits as §2.1 |
| `.env.test.example` | Template with `CHANGE_ME` values and the non-secret test settings |
| `infra/postgres/test-init/01-test-roles-and-databases.sh` | Roles and the two databases on the test server; idempotent, never drops |
| `infra/keycloak/realm-abhilekh-test.json` | Test realm (§2.3) |
| `tools/test-stack/test-stack.mjs` | Launcher: `check`, `up db`/`up full`, `status`, `stop`, `reset-idp` (§5) and the clean-environment test runner (G-6) |
| `tools/test-stack/realm-parity.mjs` | Realm parity check (§2.3) |
| `tools/test-stack/compare-env-keys.mjs` (optional, product-owner-run) | Reports whether any `.env.test` secret equals its `.env` counterpart, printing key names only (L-2) |
| `database/test/test-target.ts` | Database-side preflight (§6.3); explicit Prisma URLs |
| `database/test/06-migration-atomicity.test.ts` | Gate 3 |
| `backend/test/support/test-environment.ts` | Backend-side preflight (§6.3), the G-7 variable check and the port deny-list |
| `backend/test/support/s3-readiness-stub.ts`, `backend/test/support/clamd-stub.ts` | In-process stubs (§4) |

**Modified:**

| File | Change |
|---|---|
| `.gitignore` | Add `!.env.test.example`; `.env.test` stays ignored |
| `database/test/helpers.ts` | Read `.env.test` (not `.env`); targets and pools from `test-target.ts`; reset only with the opt-in and preflight; Prisma subprocess gets explicit URLs |
| `database/test/01-migrations.test.ts`, `02-permissions.test.ts`, `03-prisma-client.test.ts` | Baseline mode; test-server database lists; no hard-coded `abhilekh_test` |
| `database/package.json` | `test` and `drift` go through the launcher |
| `backend/test/support/test-app.ts` | Require the test environment; run the preflight; start the stubs; deny-list in `testConfig()` overrides |
| `backend/test/support/keycloak.ts`, `keycloak-attr.ts` | Base URL and realm from the verified issuer; origin assertion before each admin request |
| `backend/test/e2e/app.e2e.test.ts`, `readiness-resilience.e2e.test.ts` | B-E2E-03 and B-RES-06 descriptions say "test stack" (same assertions) |
| `backend/package.json` | `test:unit` (no services) and `test:e2e` (through the launcher) |

**Not changed:** `docker-compose.yml`; `.env.example`; `infra/postgres/init/*`; `infra/keycloak/realm-abhilekh.json`, `user-profile.json`, `apply-user-profile.mjs`; every dev volume; **all of `backend/src/**` and `storage/src/**`**; `tools/infra-check`.

**Documentation at implementation:** `infra/README.md` and `backend/README.md` (test-stack usage).

---

## 10. Remaining risks

| # | Risk | Effect | Handling |
|---|---|---|---|
| R-1 | Memory: the stack may rarely pass the resource check on this machine as currently loaded | Phase 6 testing could be blocked | The check reports exactly what is short. Resolution is the product owner's choice (free memory, or schedule test sessions); the tooling never stops dev services |
| R-2 | Equal passwords between `.env` and `.env.test` would remove guarantee G-5 | A misdirected connection could authenticate to the dev server (the server-marker check would still refuse it before any operation) | Independent generation; optional key-comparison tool (L-2) |
| R-3 | Stubs drift from real S3 or clamd behaviour for the readiness calls | A readiness regression could pass in Phase 6 tests | The stubs implement only the three S3 calls and `PING`; the Phase 4 conformance suites remain the real-service proof |
| R-4 | Keycloak 26.8.2 behaves differently from expected (storage default, import) | M1 Part A finds it | Reported before any workaround (L-6) |
| R-5 | Commit charge is high (31.1 of 40.7 GB) | Heavy paging could slow tests or Docker | Part of the host check's reserve; reported by `check` |
