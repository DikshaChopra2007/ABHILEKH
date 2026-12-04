# ABHILEKH — Project Status

**Last updated:** 2026-12-04
**Scope:** V1 infrastructure (Phase 3). The backend (NestJS) and the frontend have **not** been started.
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

## 2. Implemented but not fully verified

| Item | Gap | Next step |
|---|---|---|
| Staging-bucket expiry (lifecycle) | Configured and read back, but actual deletion was not observed (needs at least 24 h; SeaweedFS needs its scheduler) | 48-hour soak test before production (condition C-5) |
| ClamAV macro heuristic | Only synthetic structures were used. ABHILEKH's own structural detector is verified; ClamAV's `AlertOLE2Macros` is not | Test with a benign real VBA sample |
| ClamAV embedded-object limits | ZIP members are checked; other container formats rely on ClamAV | Extend the archive-limit checks if required |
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
- **Application:** NestJS backend features (Phase 4 onward) and the frontend.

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

`infra/README.md` gives the full setup, including object-store provisioning and the outage tests.
