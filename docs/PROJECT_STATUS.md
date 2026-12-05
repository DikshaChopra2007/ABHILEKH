# ABHILEKH — Project Status

**Last updated:** 2026-12-05
**Scope:**

- V1 infrastructure (Phase 3): complete.
- **Backend foundation (Phase 4): implemented and verified.**
- Not started: business modules (Phases 5–8) and the frontend.
**Evidence:** [`INFRASTRUCTURE_VERIFICATION.md`](versions/V1/design/INFRASTRUCTURE_VERIFICATION.md) (test results), [`OBJECT_STORE_EVALUATION.md`](versions/V1/design/OBJECT_STORE_EVALUATION.md) (Q-06), [`THIRD_PARTY_LICENSES.md`](../THIRD_PARTY_LICENSES.md).

## Overall verdict

The V1 infrastructure is **ready for backend development**. Every status below rests on automated tests that were run, not only on containers starting.

Two items are **not final**:

- the object-store provider, which needs Q-06 approval;
- the ClamAV legal review.

## 1. Implemented and verified

| Area | What | Version | Evidence |
|---|---|---|---|
| PostgreSQL | Pinned image; roles `abhilekh_owner` (migrations) and `abhilekh_app` (runtime); databases `abhilekh`, `abhilekh_test`, `abhilekh_shadow`; CONNECT revoked on `postgres`/`template1`; idempotent `02-databases.sh` | 17.12-alpine (digest-pinned) | T-DB-05…10, T-INT |
| Prisma | Prisma 7 config, `@prisma/adapter-pg`, baseline `audit_events` migration with hand-written SQL (CHECKs, triggers, partial index, column grants); drift check clean | 7.10.1 | T-DB-01…04, 11 |
| Audit table | `abhilekh_app` cannot UPDATE, DELETE, TRUNCATE, DROP, ALTER or set `id`/`occurred_at`. Tested as the real restricted role. **Not cryptographically immutable** (append-only by grants and triggers) | — | T-DB-05…09 |
| Prisma spike (Q-28) | Hand-written SQL survives migrations. One hazard was found (an undeclared unique index is dropped) and has a tested mitigation | — | T-DB-12a/b |
| Keycloak | Realm intact across restarts | 26.8.2 (digest-pinned) | T-INT |
| ClamAV | `scan` profile; fail closed; 100 MiB uploads; EICAR, archive and macro-document cases; incomplete and unavailable scans rejected; definition freshness warns at 24 h and rejects at 72 h; archive limits measured before scanning (works around a ClamAV silent skip) | 1.4.7 LTS (digest-pinned) | T-SCAN-00…17, unit tests |
| Object store (provisional) | SeaweedFS in the `storage` profile, persistent volume `abhilekh_objectstore_data`. `storage/` package: idempotent provisioning (`npm run provision`) of the evidence bucket (versioned, Object Lock GOVERNANCE default retention) and the staging bucket (unversioned, 1-day expiry), with separate allow-only `app`, `ops` and `backup` identities | 4.56 (digest-pinned); AWS SDK v3 3.1184.0 | T-OBJ-01, provision:check |
| Evidence storage API (provider-neutral) | `storage/src/`: reads only `S3_*` settings. Streamed staging upload with SHA-256 and size cap; ranged reads; promote with atomic overwrite refusal (`If-None-Match: *`) and a verified retention lock; pinned reads only; startup readiness check; neutral error codes; fail closed when the store is down. Provider-specific code is confined to one provisioning adapter | — | U-01…05, T-OBJ-02…16 |
| Storage recovery | Accidental delete marker recovered; backup identity re-hashes every version (restore manifest); store restart without data loss; orphan removal only by `ops` with governance bypass | — | T-OBJ-13…16; restore to a new bucket: T-STORE-10 |
| Q-06 evaluation | SeaweedFS 4 × 53/53 and RustFS 3 × 53/53 conformance runs; restart and kill recovery; restore; memory measured | — | OBJECT_STORE_EVALUATION.md |
| Integration | Loopback-only ports; networks; upload → scan → promote → audit; safe failure when the scanner or store is down; persistence across restarts; no secrets in Git | — | T-INT-01…12 |
| Licences | Third-party record; ClamAV licence texts preserved | — | THIRD_PARTY_LICENSES.md |
| **Backend foundation (Phase 4)** | `backend/`: NestJS 11 modular monolith on Express 5. It has:<ul><li>zod-validated configuration that fails fast and names keys only;</li><li>pino JSON logging with request IDs and redaction;</li><li>a global RFC 9457 problem filter;</li><li>a whitelist `ValidationPipe`;</li><li>response-hardening headers, `/api/v1` URI versioning, CORS by allow-list only, and Swagger in development;</li><li>`PrismaService` over the `database/` package, connected as `abhilekh_app`;</li><li>the `EvidenceStore` from `storage/`;</li><li>`/health/live` and `/health/ready` (PostgreSQL, object store, Keycloak JWKS, ClamAV), failing closed.</li></ul>`database/` and `storage/` gained a library build (`dist/`) | NestJS 11.2.12; Node 24; TS 5.9.3 | 33 backend tests (B-CFG, B-VAL, B-E2E, B-DEP, B-RES); `database` 14/14 re-run; `storage` typecheck and unit tests re-run |

## 2. Implemented but not fully verified

| Item | Gap | Next step |
|---|---|---|
| Staging-bucket expiry (lifecycle) | Configured and read back, but actual deletion was not observed (needs at least 24 h; SeaweedFS needs its scheduler) | 48-hour soak test before production (condition C-5) |
| ClamAV macro heuristic | Only synthetic structures were used. ABHILEKH's own structural detector is verified; ClamAV's `AlertOLE2Macros` is not | Test with a benign real VBA sample |
| ClamAV embedded-object limits | ZIP members are checked; other container formats rely on ClamAV | Extend the archive-limit checks if required |
| Readiness timings in a deployment | Cold-start behaviour is mitigated and measured on the development stack only (see §6). Keycloak production mode and the approved object store were not measured | Re-measure and tune `HEALTH_CHECK_TIMEOUT_MS`, `HEALTH_CHECK_RETRIES` and `HEALTH_STARTUP_GRACE_MS` in Phase 10 |
| AWS SDK warning on every readiness probe | `storage/`'s staging write probe (`Body: ''`) makes the SDK print "Stream of unknown length…" to stderr (outside pino) on each `/health/ready`. Harmless, but noisy logs | Small `storage/` fix (explicit `ContentLength: 0`) in a later change; not done in this review to keep `storage/` unchanged |
| Unconditional `PutObject` by the app identity (bug bypassing the store API) | Creates an extra version. Nothing is lost or altered: the original stays locked, and reads are pinned (T-OBJ-11) | Condition C-7: check policy-level `If-None-Match` enforcement on the approved provider; reconciliation flags multi-version keys |
| SeaweedFS transient 500/503 after restart | No data loss, but clients see errors while the topology loads | Mitigated in `storage/` (SDK standard retries, fail-closed `UNAVAILABLE`, T-OBJ-16); condition C-4 |

## 3. Pending approval

| Decision | Recommendation |
|---|---|
| **Q-06 object-store provider** | **SeaweedFS 4.56** with conditions C-1…C-7; RustFS 1.0.7 as the alternative; Ceph RGW as the enterprise fallback |
| ⚖ ClamAV legal review | Distribution model, signature-database terms, UnRAR licence |
| Q-26 | Production hosting (decides whether AWS S3 is an option) |
| Q-33, Q-07, Q-09, Q-18 (evidence retention period; dev uses 1 day), Q-30…Q-32, Q-35 | See IMPLEMENTATION_READINESS §9 |
| Revised V1 design | Product-owner approval |
| NestJS 12 | NestJS 11 (the approved stack) is used; NestJS 12.6.3 is available. Upgrade only by explicit decision |

## 4. Deferred to a future release or phase

- **Production hardening:**
  - TLS between services;
  - `internal: true` networks;
  - encrypted volumes;
  - WAL archiving and point-in-time recovery (Q-25, Q-26).
- **Object store:**
  - `objectstore-init` as a Compose one-shot service (a host script until Q-06 is approved);
  - multi-node or erasure-coded object store.
- **Audit:** cryptographic tamper evidence (hash chain or external anchoring).
- **Application:**
  - business modules: auth and users (Phase 5), departments and authorization (Phase 6), cases (Phase 7), documents (Phase 8);
  - the backend container image (`app` profile);
  - ESLint dependency-boundary rules;
  - the frontend.

## 5. Commands

```powershell
docker compose --profile storage --profile scan up -d
```

```powershell
docker compose --profile storage --profile scan stop
```

```powershell
cd database; npm ci; npm run generate; npm run migrate:deploy; npm test; npm run drift
```

```powershell
cd storage; npm ci; npm run provision; npm test
```

```powershell
cd tools/scan-conformance; npm run test:unit; npm run test:live
```

```powershell
cd tools/infra-check; npm test
```

```powershell
cd backend; npm ci; npm run typecheck; npm test; npm run dev
```

**Build order (required).** The backend loads the two packages' compiled `dist/` through `file:` symlinks, so build them first, in this order:

1. `database/`: `npm ci`, `npm run generate` (Prisma client), `npm run build`. Repeat generate and build after any schema change.
2. `storage/`: `npm ci`, `npm run build`.
3. `backend/`: `npm ci`, then `npm run build` or `npm test`.

`database` and `storage` do not depend on each other; the backend depends on both. Verified 2026-12-05 by running the sequence above.

`infra/README.md` gives the full setup, including object-store provisioning and the outage tests.

## 6. Phase 1 review (2026-12-05)

Scope: the uncommitted backend foundation and its changes to `database/` and `storage/`. Nothing was committed or pushed.

**`database/` and `storage/` are unchanged in behaviour.** The diff is additive only:

- `package.json`: `main`, `types`, `exports`, `files` and a `build` script;
- `.gitignore`: `dist/`;
- new `tsconfig.build.json` and `database/src/index.ts` (re-exports);
- `database/src/db.ts`: a new `createPrismaClient(url, {max})`. `createAppPrismaClient` now delegates to it with the same URL resolution and the same pool size (10).

No source behaviour, script, migration or test changed. Both packages' own suites pass (below).

**Keycloak JWKS readiness timeout: investigated and mitigated.**

- Measured cause: after a restart Keycloak refuses or resets connections for about 25–40 s, and its first successful answers took 1–3+ s. The old single 3 s attempt failed on that.
- Fix (`backend/src/platform/health/health.service.ts`):
  - each check attempt is bounded by `HEALTH_CHECK_TIMEOUT_MS` (3 s);
  - **transient** failures (timeout, refused/reset socket, HTTP 5xx, empty clamd reply) get `HEALTH_CHECK_RETRIES` extra attempts (default 1, 250 ms apart);
  - **genuine** failures (HTTP 4xx, no JWKS keys, storage access denied or integrity errors, wrong credentials, a non-clamd reply) fail on the first attempt;
  - a background warm-up probe runs during `HEALTH_STARTUP_GRACE_MS` (120 s) and logs "all dependencies ready". During grace, failures are logged at info, after it at warn. **Grace never makes readiness return 200 early.**
- The cold start also showed ClamAV's port accepting and closing silently while signatures load (about 40–65 s). That case had been reported as a genuine failure; it is now transient (`EMPTY_REPLY`).
- Tests B-RES-01…06 and B-RES-U01 cover: slow first answer absorbed by one retry; a dependency that stays slow still gives 503 within the bound; HTTP 404 fails at once; retries can be disabled; grace never fakes readiness; 20 warm requests all 200.

**Cold infrastructure start (`docker compose … stop`, then `start`; no volumes touched), backend already running:**

| Run | `/health/live` | `/health/ready` 503 → 200 | Then 30 repeated `/ready` | Warnings logged |
|---|---|---|---|---|
| 1 (before the clamd fix) | 200 from boot | 70.6 s | all 200; median 38 ms, max 204 ms | none (grace) |
| 2 (after) | 200 from boot | 42.7 s | all 200; median 33 ms, max 66 ms | 0 |

While starting, the checks failed as expected: Keycloak `ECONNREFUSED` / `UND_ERR_SOCKET`, clamd `EMPTY_REPLY`, the object store `CheckTimeout` / `UNAVAILABLE`. Each was retried once, and the endpoint stayed 503 until all were really ready. The backend log was scanned for every password, secret and access key in `.env`: 0 matches.

**Guidance files.** There is **no `CLAUDE.md`** anywhere in the repository (any depth) or at user level, and no `AGENTS.md` or root `README.md`. IMPLEMENTATION_PLAN §2 lists them as planned but not created. The guidance that actually exists:

- `docs/versions/V1/`: `SCOPE.md`, `REQUIREMENTS.md`, `IMPLEMENTATION_PLAN.md` and the 13 design documents in `design/`;
- `docs/product/`, and this file;
- `infra/README.md`, `backend/README.md`, `tools/storage-conformance/README.md`;
- `.env.example`, `THIRD_PARTY_LICENSES.md`.

**Dependencies and licences.** Backend runtime dependencies are exact-pinned. `npm audit --omit=dev` reports 0 vulnerabilities. The production tree has 330 third-party packages: MIT 234, Apache-2.0 52, ISC 30, BSD 6, 0BSD 2, Unlicense 2, BlueOak-1.0.0 1, plus the three below. The three to note:

- `elkjs` 0.11.1, **EPL-2.0**. Path: `@prisma/client` → peer `prisma` (the CLI, auto-installed by npm) → `@prisma/studio-core` → `elkjs`. It is never loaded at runtime (checked). **Kept:** removing it would mean fighting npm's peer resolution for no runtime gain. ⚖ List it in the release licence report, and consider a production image that omits the Prisma CLI.
- `argparse` 3.0.4, PSF-2.0, via `@nestjs/swagger` → `js-yaml`. Permissive.
- `@visx/vendor`, "MIT and ISC". Permissive.

No dependency was removed.

**Verification run on 2026-12-05 (sequential, all against the running development stack):**

| Check | Result |
|---|---|
| Build in order: `database` generate + build → `storage` build → `backend` build | all exit 0 |
| Typecheck: `storage`, `backend` | clean |
| `backend` `npm test` (B-CFG, B-VAL, B-E2E, B-DEP, B-RES) | 33/33 |
| `database` `npm test` (T-DB) and `npm run drift` | 14/14; no drift |
| `storage` `npm test` | 22/22 |
| `tools/infra-check` `npm test` (T-INT, including the secret scan) | 12/12 |
| `git diff --check` | clean |

**Remaining limitations:**

- Readiness timings were measured on the development stack only.
- The AWS SDK readiness warning (above).
- The licence items in the list above (⚖).
- The NestJS 12 decision (§3).
- Q-06 object-store approval.

**Recommendation:** Phase 1 (the backend foundation) is **ready for approval**. The limitations above are tracked for later phases and do not block Phase 2. Approval does not cover Q-06 or the licence items (⚖).
