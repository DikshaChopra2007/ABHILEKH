# ABHILEKH — Project Status

**Last updated:** 2026-12-09
**Scope:**

- V1 infrastructure (Phase 3): complete.
- **Backend foundation (Phase 4): implemented and verified.**
- **Authentication and application users (Phase 5): implemented and verified. Accepted for the development environment on 2026-12-05**, subject to the corrections and decisions in §7; production readiness depends on the backlog in §8. The `/users` HTTP API waits for Phase 6.
- **Departments and authorization (Phase 6): accepted by the product owner on 2026-12-08 and committed as `96933d1`.** M1–M8 implemented; final verification on 2026-12-07, with follow-ups and the Unicode description fix on 2026-12-08 (report §16–§23).
  - **Verified on the isolated test stack:** real-Keycloak B-KC-01…10 and B-KC6-01…06; bootstrap and last-Super-Admin tests on `abhilekh_phase6_sa_isolation_test`.
  - **Fixes:** the corrections from the final audit (D-18 leaks, D-15 audit rows, `idpSyncPending`, credential-reset mapping) and the Unicode fix are part of that commit.
  - **Development database:** migrated to the Phase 6 schema on 2026-12-08 (all 4 migrations, with approval; backup and verified test restore first). See [`DEV_DATABASE_PHASE6_MIGRATION.md`](versions/V1/DEV_DATABASE_PHASE6_MIGRATION.md).
  - **Details:** [`PHASE_6_FINAL_VERIFICATION_REPORT.md`](versions/V1/PHASE_6_FINAL_VERIFICATION_REPORT.md); the earlier milestone report is [`PHASE_6_REPORT.md`](versions/V1/PHASE_6_REPORT.md).
- **Case management (Phase 7): COMPLETE — formally accepted by you on 2026-12-10, committed as `069a037` (2026-12-09).** M0 done and its decisions approved (Q-12, Q-13, Q-32, C-9). M1 design approved, and its database layer (migrations `20261209000000_cases` and `…000100_cases_reference_prefix_index`) is implemented and verified on the isolated test databases ([`PHASE_7_M1_REPORT.md`](versions/V1/PHASE_7_M1_REPORT.md)). M1 closure review done. **M2 (case creation, retrieval, listing, metadata update and case categories) is implemented and verified on the isolated test stack** ([`PHASE_7_M2_REPORT.md`](versions/V1/PHASE_7_M2_REPORT.md)). **M3 (case membership: members, eligible members, role change, removal, lead swap; case history) is implemented and verified on the isolated test stack** ([`PHASE_7_M3_REPORT.md`](versions/V1/PHASE_7_M3_REPORT.md)). Its final acceptance audit found a letter-case UUID self-modification bypass (F-1, and the same pre-existing issue in Phase 5/6, F-2) and a 500 (F-3); all three are fixed and verified ([`PHASE_7_M3_SECURITY_REMEDIATION_REPORT.md`](versions/V1/PHASE_7_M3_SECURITY_REMEDIATION_REPORT.md)). Follow-ups F-4 (tests), F-5 (eligible-members requires a search term, at most 20 rows) and F-6 (target recorded on refusal audit rows) are also done. **M3 was ACCEPTED WITH FOLLOW-UPS on 2026-12-09.** All eight M3 decisions are approved; F-7, F-9 and F-10 are accepted; F-8 is deferred to Phase 10 ([`PHASE_7_M3_FINAL_ACCEPTANCE_REPORT.md`](versions/V1/PHASE_7_M3_FINAL_ACCEPTANCE_REPORT.md)). M1–M3 are committed as `7fab687` (2026-12-09).
  - **Development database:** migrated to the Phase 7 schema on 2026-12-09 (both Phase 7 migrations, with approval; backup and verified test restore first). Phase 4–6 data unchanged; the schema is identical to the isolated Phase 7 test database; T-INT-11 passes (updated to the 14 Phase 4–7 tables). Dev has no Super Admin yet, so signed-in case operations have not been exercised there. See [`DEV_DATABASE_PHASE7_MIGRATION.md`](versions/V1/DEV_DATABASE_PHASE7_MIGRATION.md).
  - **M4 (authorization matrix) was ACCEPTED on 2026-12-09** ([`PHASE_7_M4_REPORT.md`](versions/V1/PHASE_7_M4_REPORT.md)). It added tests only (T-MATRIX-C, T-AUTHZ-07 case part, guard unit tests T-GUARD-U1…U5); the matrix found no policy defect, so no application code or schema changed.
  - **M6 follow-up FU-M4-1: DONE on 2026-12-09 (test only).** You chose Option A (keep P-11: revocation takes effect on the next request). The test shows that a `PATCH /cases/{id}` authorized while the account was ACTIVE completes, with correct history and audit, when the account is deactivated mid-request, and that the next request is refused with 403 `USER_NOT_ACTIVE`. No application code changed ([`PHASE_7_AUDIT_REPORT.md`](versions/V1/PHASE_7_AUDIT_REPORT.md) §6.2).
  - **M5 (lifecycle: status, archive, reopen) was ACCEPTED on 2026-12-09**, with decisions D-M5-1…4 ([`PHASE_7_M5_REPORT.md`](versions/V1/PHASE_7_M5_REPORT.md)). No migration was needed (the M1 trigger G-5 already enforces Q-04).
  - **Phase 7 audit (2026-12-09):** no confirmed defect; full regression PASSED on the isolated test stack ([`PHASE_7_AUDIT_REPORT.md`](versions/V1/PHASE_7_AUDIT_REPORT.md)). **Accepted by you on 2026-12-10 as the formal closure of the official M6 (full regression: the audit's §8 runs plus the FU-M4-1 re-runs) and M7 (report: `PHASE_7_AUDIT_REPORT.md`, with the M4 and M5 reports) steps.** Not changed by this acceptance: `API_DESIGN.md` stays PROPOSED as a whole document; the deferred items stay deferred (F-8, BL-P5-12, BL-P6-01 to Phase 10; T-CASE-12 and RV `documentCount` to Phase 8).
- **Documents (Phase 8):** M0 readiness done and the M1–M7 plan approved on 2026-12-10, with decisions D-1…D-12 ([`PHASE_8_M0_READINESS.md`](versions/V1/PHASE_8_M0_READINESS.md); decision register §8.1c). Each milestone needs its own scope review and acceptance. **M1 (database foundation) implemented on 2026-12-10 on the isolated test databases only; awaiting your acceptance** ([`PHASE_8_M1_REPORT.md`](versions/V1/PHASE_8_M1_REPORT.md)). The development database is still on the Phase 7 schema.
- Not started: the frontend.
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
| Keycloak | Realm intact across restarts. Phase 5: user profile declares `abhilekh_user_id` (admin-only); profile fields admin-editable only (`infra/keycloak/user-profile.json`, applied to the live realm and embedded in the realm file) | 26.8.2 (digest-pinned) | T-INT; `apply-user-profile.mjs --check`; realm file imported into a temporary realm (then deleted) |
| ClamAV | `scan` profile; fail closed; 100 MiB uploads; EICAR, archive and macro-document cases; incomplete and unavailable scans rejected; definition freshness warns at 24 h and rejects at 72 h; archive limits measured before scanning (works around a ClamAV silent skip) | 1.4.7 LTS (digest-pinned) | T-SCAN-00…17, unit tests |
| Object store (provisional) | SeaweedFS in the `storage` profile, persistent volume `abhilekh_objectstore_data`. `storage/` package: idempotent provisioning (`npm run provision`) of the evidence bucket (versioned, Object Lock GOVERNANCE default retention) and the staging bucket (unversioned, 1-day expiry), with separate allow-only `app`, `ops` and `backup` identities | 4.56 (digest-pinned); AWS SDK v3 3.1184.0 | T-OBJ-01, provision:check |
| Evidence storage API (provider-neutral) | `storage/src/`: reads only `S3_*` settings. Streamed staging upload with SHA-256 and size cap; ranged reads; promote with atomic overwrite refusal (`If-None-Match: *`) and a verified retention lock; pinned reads only; startup readiness check; neutral error codes; fail closed when the store is down. Provider-specific code is confined to one provisioning adapter | — | U-01…05, T-OBJ-02…16 |
| Storage recovery | Accidental delete marker recovered; backup identity re-hashes every version (restore manifest); store restart without data loss; orphan removal only by `ops` with governance bypass | — | T-OBJ-13…16; restore to a new bucket: T-STORE-10 |
| Q-06 evaluation | SeaweedFS 4 × 53/53 and RustFS 3 × 53/53 conformance runs; restart and kill recovery; restore; memory measured | — | OBJECT_STORE_EVALUATION.md |
| Integration | Loopback-only ports; networks; upload → scan → promote → audit; safe failure when the scanner or store is down; persistence across restarts; no secrets in Git | — | T-INT-01…12 |
| Licences | Third-party record; ClamAV licence texts preserved | — | THIRD_PARTY_LICENSES.md |
| **Backend foundation (Phase 4)** | `backend/`: NestJS 11 modular monolith on Express 5. It has:<ul><li>zod-validated configuration that fails fast and names keys only;</li><li>pino JSON logging with request IDs and redaction;</li><li>a global RFC 9457 problem filter;</li><li>a whitelist `ValidationPipe`;</li><li>response-hardening headers, `/api/v1` URI versioning, CORS by allow-list only, and Swagger in development;</li><li>`PrismaService` over the `database/` package, connected as `abhilekh_app`;</li><li>the `EvidenceStore` from `storage/`;</li><li>`/health/live` and `/health/ready` (PostgreSQL, object store, Keycloak JWKS, ClamAV), failing closed.</li></ul>`database/` and `storage/` gained a library build (`dist/`) | NestJS 11.2.12; Node 24; TS 5.9.3 | B-CFG, B-VAL, B-E2E, B-DEP, B-RES |
| **Authentication and users (Phase 5)** | <ul><li>Every route needs a Keycloak access token except `/health/live` and `/health/ready` (global guards; route-coverage test).</li><li>Token checks: RS256 signature via JWKS, exact issuer, audience `abhilekh-api`, `azp`, `typ`, expiry/nbf/iat with 30 s tolerance, subject. IdP unreachable → 503, not 401.</li><li>Identity mapping by `sub` only to `users.keycloak_subject`; token roles ignored; unprovisioned, inactive and ended-session tokens refused (403).</li><li>Observed sessions (`auth_sessions`): `auth.login` once per session; `POST /auth/logout` ends it in ABHILEKH and in Keycloak; `GET /me`.</li><li>Provisioning saga with idempotent retry by `abhilekh_user_id`; deactivation and activation (database authoritative, then Keycloak disable/logout); operator CLI.</li><li>Audit rows for login, logout, rejections (rate-limited), denials and user lifecycle.</li></ul>Migration `20261205000000_users_and_sessions` (`users`, `auth_sessions`) | jose 6.2.19 | 62 backend tests (incl. B-AUTH-01…13 with forged tokens, B-KC-01…10 against the real Keycloak with a code + PKCE login); T-DB-13…17 |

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
| Phase 5 against a production Keycloak | Verified on the development realm (`start-dev`, HTTP). Production mode, HTTPS issuer and a second realm key (key rotation) were not exercised; rotation is covered only by the "unknown `kid` → refetch" logic and its cooldown | Phase 10: real-host test with a rotated key (§8, BL-P5-07) |
| Synthetic test data in the dev database | Backend tests create `t-*` users and `auth_sessions` in `abhilekh`. The runtime role cannot delete them (I-12), and Keycloak test users are deleted after each run. Counted read-only on 2026-12-05 (four `t-auth` and three `t-kc` test runs):<ul><li>**64 users**, all synthetic, no real data:<ul><li>**33 ACTIVE**: the `t-auth-*` users. They are bound to the test-only fake issuer and have no Keycloak account, so they cannot sign in to the real realm.</li><li>**28 DEACTIVATED.**</li><li>**3 PENDING_PROVISIONING** with no subject: `t-kc-*` from the "same-name account is never adopted" test.</li></ul></li><li>**51 `auth_sessions`**: 35 open, 9 `USER_DEACTIVATED`, 7 `LOGOUT`. Two of the open sessions belong to DEACTIVATED users, left by an early test clean-up that bypassed the service; their status already blocks them.</li><li>**0 users** in the Keycloak realm.</li></ul> | Acceptable for development. Tests now leave their users DEACTIVATED (BL-P5-14, done in Phase 6); a fresh database for CI (Phase 10) |

## 3. Pending approval

| Decision | Recommendation |
|---|---|
| **Q-06 object-store provider** | **SeaweedFS 4.56** with conditions C-1…C-7; RustFS 1.0.7 as the alternative; Ceph RGW as the enterprise fallback |
| ⚖ ClamAV legal review | Distribution model, signature-database terms, UnRAR licence |
| Q-26 | Production hosting (decides whether AWS S3 is an option) |
| Q-33, Q-07, Q-09, Q-18 (evidence retention period; dev uses 1 day), Q-30…Q-32, Q-35 | See IMPLEMENTATION_READINESS §9 |
| Revised V1 design | Product-owner approval of the rest of DATABASE_DESIGN and the other revised documents. **Already approved:** DATABASE_DESIGN §4.2 `users` (without `primary_department_id`) and §4.3 `auth_sessions`, on 2026-12-05 |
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
  - SEC-MFA (separate security milestone, D-9): `mfa-required` sync and the conditional OTP flow (AUTH-009); not part of Phase 6;
  - business modules: cases (Phase 7, in progress), documents (Phase 8);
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

Phase 5, once per existing development stack (new migration, Keycloak user profile), then provisioning through the operator CLI:

```powershell
cd database; npm run migrate:deploy; npm run generate; npm run build; cd ..
```

```powershell
node infra/keycloak/apply-user-profile.mjs
```

```powershell
cd backend; npm run build; npm run users -- provision --username io.sharma --email io.sharma@example.test --full-name "Synthetic Officer"
```

**Build order (required).** The backend loads the two packages' compiled `dist/` through `file:` symlinks, so build them first, in this order:

1. `database/`: `npm ci`, `npm run generate` (Prisma client), `npm run build`. Repeat generate and build after any schema change.
2. `storage/`: `npm ci`, `npm run build`.
3. `backend/`: `npm ci`, then `npm run build` or `npm test`.

`database` and `storage` do not depend on each other; the backend depends on both. Verified 2026-12-05 by running the sequence above.

`infra/README.md` gives the full setup, including object-store provisioning and the outage tests.

## 6. Phase 4 review — backend foundation (2026-12-05)

*Numbering note:* this review was called "Phase 1" in conversation, meaning the first implementation review. The approved roadmap (IMPLEMENTATION_PLAN) is authoritative: **Phase 4 = NestJS Backend Foundation**, **Phase 5 = Authentication and User Management**. The product owner approved this review before Phase 5 started.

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

**Recommendation:** Phase 4 (the backend foundation) is **ready for approval**. The limitations above are tracked for later phases and do not block Phase 5. Approval does not cover Q-06 or the licence items (⚖). **Approved** by the product owner on 2026-12-05.

## 7. Phase 5 — authentication and application users (2026-12-05)

**Review outcome (2026-12-05):** **accepted for the development environment** after an inspection-only final review. The review compared the live database and Keycloak realm against the repository, re-ran typecheck and unit tests, and checked for secret leakage. The acceptance came with these corrections and decisions:

- **Documentation corrected:**
  - the synthetic test-data counts (§2);
  - the phase numbering (§6): Phase 4 is the backend foundation, Phase 5 is authentication.
- **Decided:**
  - **Q-16:** in development, administrators set temporary passwords; in production, a secure, expiring Keycloak password-setup email, subject to SMTP configuration;
  - **Q-27:** users manage their own passwords and one-time codes; names and email addresses are administrator-managed.
  - Both are recorded in IMPLEMENTATION_READINESS §8.1a and AUTHORIZATION_DESIGN.
- **Approved:** the `users` and `auth_sessions` schema (DATABASE_DESIGN §4.2–4.3). The rest of DATABASE_DESIGN stays PROPOSED.
- **Tracked:** every open security issue and missing test from the review is in §8. Production readiness depends on the items marked **Production blocker**.
- **Unchanged:** no authentication code was changed in response to the review.

Nothing was committed or pushed. No migration was edited, no data or volume removed. The new migration only adds tables.

**What was built** (design: AUTHORIZATION_DESIGN §2.3–§3, DATABASE_DESIGN §4.2–4.3, BACKEND_DESIGN §7; decisions B-13…B-24 in `backend/README.md`):

- **Database:** `users` and `auth_sessions`, with CHECKs (username pattern, lowercase email, ACTIVE ⇒ subject), the trigger that makes `keycloak_subject` permanent once set (I-2), and SELECT/INSERT/UPDATE-only grants for `abhilekh_app`.
- **Authentication:** global `JwtAuthGuard` + `ActorGuard`; `jose` 6.2.19 token verification; identity mapping by `sub` only; `auth.login` on first sight of a session; `GET /me`; `POST /auth/logout`.
- **Users:** `UserProvisioningService` (provision with idempotent retry, deactivate, activate), the Keycloak Admin adapter, and an operator CLI (`npm run users`).
- **Keycloak:** user-profile declaration of `abhilekh_user_id` (admin-only) and admin-only profile fields, applied to the live realm and added to the realm file.
- **Audit:** a minimal writer for authentication and user-lifecycle events, metadata allow-listed, denial rows rate-limited.

**Not built here, by design:** roles, departments, `PermissionGuard` and the `/users` HTTP API (Phase 6: an admin API without the permission layer would be unsafe); case-level permissions; the conditional OTP flow (AUTH-009) with the `mfa-required` sync — *since moved to the separate security milestone SEC-MFA (D-9, 2026-12-06); it is not part of Phase 6.*

**Verification run on 2026-12-05 (sequential, development stack):**

| Check | Result |
|---|---|
| `backend` typecheck; `npm test` | clean; **62/62** |
| … forged tokens (B-AUTH-01…13): missing, expired, unknown key, tampered, `alg: none`, HS256 key confusion, wrong `iss`/`aud`/`azp`/`typ`, future `nbf`/`iat`, bad `sub`; unprovisioned, inactive, ended session; logout; deactivation; IdP down → 503; route coverage; no token in logs | all pass |
| … real Keycloak (B-KC-01…10): provisioning, code + PKCE login, `/me`, logout (Keycloak session and refresh token gone), deactivation/reactivation, unprovisioned Keycloak account, retry after Keycloak outage and after partial failure, no adoption of a same-name account, validation and uniqueness, CLI | all pass |
| `database` `npm test` (T-DB-01…17) and `npm run drift` | 19/19; no drift |
| `storage` `npm test`; typecheck | 22/22; clean |
| `tools/infra-check` `npm test` | 12/12 (T-INT-11 updated: the dev database must hold exactly the repository's migrations and the known table set) |
| `apply-user-profile.mjs --check` | up to date |
| `npm audit --omit=dev` (backend); `git diff --check` | 0 vulnerabilities; clean |

**Limitations:** see §2 (production Keycloak and key rotation not exercised; synthetic rows in the dev database) and the backlog in §8.

## 8. Phase 5 security and test backlog (from the 2026-12-05 final review)

**Priority:**
- **Production blocker:** must be closed before any production use.
- **High:** before production; acceptable in development.
- **Medium / Low:** hardening.

Nothing here affects the development acceptance. Code changes for these items need approval first.

**Targets confirmed by D-12 (approved 2026-12-06; PHASE_6_FINAL_DESIGN_PROPOSAL §14):**
- **Phase 6:** BL-P5-01 (idempotent identity-provider sync), 05, 09, 10, 11, 14, and 12 for the `credential-reset` endpoint only (Keycloak execute-actions with `UPDATE_PASSWORD` only; `CONFIGURE_TOTP` waits for SEC-MFA, D-9; SMTP stays Phase 10).
- **Phase 6, by specific decision:** BL-P5-02 → D-12a (reject access tokens without `sid`, fail closed; milestone M3); BL-P5-03 → D-12b (retry linking also checks username and email; mismatch refused and audited).
- **Phase 10:** BL-P5-04, 06, 07, 08, 13.

Where a row below says otherwise, these targets govern.

**Phase 6 outcome (final verification, 2026-12-07, follow-ups to 2026-12-08; [`PHASE_6_FINAL_VERIFICATION_REPORT.md`](versions/V1/PHASE_6_FINAL_VERIFICATION_REPORT.md)).** All of these are verified on the isolated test stack; the real test Keycloak is used where stated.

| Item | Status | Evidence |
|---|---|---|
| BL-P5-01 | **Done.** Identity-sync endpoint; CLI `sync-idp --user-id/--all` and `idp-out-of-sync`; `idpSyncPending` derived from audit on every read | T-ACC-04, B-KC6-01/04/05, T-SA-09 |
| BL-P5-02 (D-12a) | **Done.** A token without `sid` gets 401 `AUTH_TOKEN_INVALID` | B-AUTH-03 (no, empty, oversized and non-string `sid`) |
| BL-P5-03 (D-12b) | **Done.** Link only when username and email match | B-KC-06/07, B-KC6-03 |
| BL-P5-05 | **Done.** Session looked up by id alone; another user's session gets 403 `SESSION_ENDED` | B-AUTH-08b |
| BL-P5-09 | **Done.** Real Keycloak unreachable during deactivate and activate | B-KC6-05 |
| BL-P5-10 | **Done.** Two concurrent deactivations of one user: one succeeds, one audit row | T-ACC-03 |
| BL-P5-11 | **Done.** CLI `deactivate`/`activate`, conflicts, PENDING target | B-KC6-06, T-ACC-02 |
| BL-P5-12 (endpoint only) | **Done**, except the success path. Credential-reset endpoint with real Keycloak error mapping | B-KC6-02, T-ACC-05 |
| BL-P5-14 | **Done.** Each Phase 6 and B-AUTH test file deactivates the synthetic users it created | `cleanupSyntheticUsers` in `test/support/fixtures.ts` |

The credential-reset **success** path needs SMTP and stays with BL-P5-12 in Phase 10.

| ID | Type | Item | Priority | Target |
|---|---|---|---|---|
| BL-P5-01 | Security | **No re-sync after a failed Keycloak update.** If the Keycloak step of deactivate or activate fails after retries, a `user.idp_sync_failed` audit row is written and the database status still governs ABHILEKH access. However, no operation re-applies the Keycloak state: re-running deactivate returns `ALREADY_DEACTIVATED`. A deactivated user's Keycloak account can stay enabled, and a reactivated user can stay unable to sign in, until fixed by hand. Add an idempotent "sync identity provider" operation (CLI and later the `/users` API) and a check that lists users whose latest sync failed | **Production blocker** | Done in Phase 6 (outcome table above) |
| BL-P5-02 | Security + test | **Logout only covers tokens with `sid`.** Session revocation relies on the token's `sid`. Keycloak access tokens always carry it today, but a token without `sid` would not be stopped by logout until it expires (at most 5 min). Decide whether to reject access tokens without `sid` (fail closed), and add a test either way | **Production blocker** | Done in Phase 6 (outcome table above) |
| BL-P5-03 | Security | **Insider risk in retry linking.** Retry links the Keycloak account whose `abhilekh_user_id` matches. Anyone with Keycloak `manage-users` could set that attribute on another account before a retry. Restrict realm-administrator access, monitor Keycloak admin events, and consider also checking username and email when linking | High | Linking check done in Phase 6 (D-12b); realm-administrator restriction and monitoring: Phase 10 |
| BL-P5-04 | Security | **Denial auditing and throttling.** Denial-audit rate limiting is in memory per instance, and there is no application-level request throttling (AUDIT_AND_SECURITY_DESIGN plans `@nestjs/throttler`); Keycloak's brute-force protection is the only login throttle. Decide and test before scaling beyond one instance | Medium | Phase 10 |
| BL-P5-05 | Security | **Dead ownership check.** The "session belongs to another user" check in `ActorResolver` can never trigger, because the query loads only the user's own sessions. A Keycloak-signed token reusing another user's `sid` passes without an `auth.login` row. Very low likelihood (needs a token Keycloak itself signed); fix the lookup and add a test | Low | Done in Phase 6 (outcome table above) |
| BL-P5-06 | Data | **Leftovers from early test runs (development only).** 2 open sessions of DEACTIVATED users, and one early deactivation without a `user.deactivate` audit row. The runtime role cannot delete; no action beyond a fresh database for CI | Low | Phase 10 |
| BL-P5-07 | Test | **Production identity provider untested.** Key rotation (second realm key, unknown `kid` refetch and cooldown), production-mode Keycloak and an HTTPS issuer | **Production blocker** | Phase 10 |
| BL-P5-08 | Test | **No real database outage test.** A real PostgreSQL outage during provisioning (TX1, and TX2 after the Keycloak account exists) and during deactivation. Only a simulated failure is tested (B-KC-06b) | High | Phase 10 |
| BL-P5-09 | Test | **Keycloak outage only tested with the fake issuer.** A Keycloak outage during deactivate and activate, against the real Keycloak (`idpSyncPending`, `user.idp_sync_failed`); today only B-AUTH-10 covers it | Medium | Done in Phase 6 (outcome table above) |
| BL-P5-10 | Test | **Concurrency.** Two deactivations of the same user at once (row lock; exactly one succeeds and one audit row is written) | Medium | Done in Phase 6 (outcome table above) |
| BL-P5-11 | Test | **Lifecycle edge cases.** Activate or deactivate on a PENDING_PROVISIONING user (expect `NOT_ACTIVE` / `NOT_DEACTIVATED`); the CLI `deactivate` and `activate` commands | Low | Done in Phase 6 (outcome table above) |
| BL-P5-12 | Feature + test | **Q-16 production onboarding.** SMTP configuration, the Keycloak execute-actions email (`UPDATE_PASSWORD`, plus `CONFIGURE_TOTP` for MFA-required roles) with a bounded link lifespan, and the `credential-reset` endpoint (API_DESIGN). Production onboarding is not possible until this exists | **Production blocker** | Endpoint done in Phase 6; SMTP and the success path: Phase 10 |
| BL-P5-13 | Test | **T-INT-11 strictness.** It now accepts any migration folder in the repository; an unexpected table still fails. Consider pinning the expected migration list | Low | Phase 10 |
| BL-P5-14 | Test hygiene | **Tests leave users ACTIVE.** B-AUTH tests leave their `t-auth-*` users ACTIVE (33 today). They should deactivate them through the service at the end, like B-KC | Low | Done in Phase 6 (outcome table above) |

**Phase 6 backlog (recorded at the final closure review, 2026-12-08; report §23):**

| ID | Type | Item | Priority | Target |
|---|---|---|---|---|
| BL-P6-01 | Validation | **Variation-selector length gap on text fields other than the department description.** `@MaxLength` (validator.js) does not count U+FE0E/U+FE0F, while `VARCHAR(n)` does. Affected: department `name` (200); `reason` of department deactivate and reactivate, membership end, user deactivate and activate, and role revoke (500); user `fullName` (200), `designation` (120), `serviceNumber` (64). Input such as `'❤️' × 101` passes validation, PostgreSQL refuses it (22001, Prisma P2000, not mapped), and the API answers **500 `INTERNAL_ERROR`** instead of 400 `VALIDATION_FAILED`. The transaction rolls back and no Keycloak call is made, so nothing is partially written. Confirmed by layer probes and by the same path on the description before its fix; not covered by a per-field e2e test. Fix: apply the existing `@MaxCodePoints(n)` to these fields, with tests. Email is unaffected (`@IsEmail` rejects such input); search `q` is not stored | Low | Phase 10 |
| BL-P6-02 | Database hardening | **Runtime role can write the migration history.** `abhilekh_app` holds SELECT, INSERT and UPDATE on `_prisma_migrations`: the default privileges in `infra/postgres/init/01-roles.sh` and `02-databases.sh` grant SELECT/INSERT/UPDATE on every table `abhilekh_owner` creates, and Prisma creates `_prisma_migrations` as the owner. Same on the test databases. The application never writes it, but least privilege requires `REVOKE INSERT, UPDATE ON _prisma_migrations FROM abhilekh_app` (a new migration) and a database test. Found 2026-12-08 during the dev-database migration review | Medium | Phase 10 |
