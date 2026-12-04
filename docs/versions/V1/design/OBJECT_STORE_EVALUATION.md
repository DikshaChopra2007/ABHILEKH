# ABHILEKH V1 — Object Store Evaluation (Q-06, T-STORE)

**Status:** COMPLETE — **recommendation awaiting product-owner approval**. The production provider is **not** final until approved.
**Date:** 2026-12-04
**Candidates:** SeaweedFS 4.56 and RustFS 1.0.7 (DOCUMENT_STORAGE_DESIGN §13).
**Harness:** `tools/storage-conformance/` (pinned Node packages; reproducible with `npm run run-all -- 3`).
**Data:** synthetic random bytes only, in disposable buckets, temporary containers and separate Compose projects. The main `abhilekh` stack and its volumes were not touched.

---

## 1. Recommendation

**SeaweedFS 4.56**, under the approved decision rules:

- **Both candidates passed every functional and security test**: 53 of 53 tests on every full run (SeaweedFS ×4, RustFS ×3).
- **SeaweedFS meets the permission requirements without workarounds.** Everything is enforced with standard IAM-style JSON policies, using standard S3 action names, stored in the filer and managed with the documented `weed shell` commands:
  - deny by default;
  - least-privilege identities;
  - `s3:BypassGovernanceRetention` together with the bypass header for corrections.

  No application-level enforcement, proxy, per-identity instance or unsafe setting was needed.
- **The approved rule is:** prefer SeaweedFS if both pass and its permission model meets the requirements without workarounds. Both conditions hold.

**The recommendation is conditional.** RustFS measured better on operational characteristics (§4), and SeaweedFS has caveats that must be closed before production (§6):

1. **Memory.** The SeaweedFS peak was 959 MiB against a 1 GiB limit, so the limit is raised to 1.5 GiB.
2. **Transient errors after a restart.** For a few seconds after any restart or kill, SeaweedFS may return HTTP 500/503 on reads and multipart aborts. No data was lost.
3. **Staging expiry.** It depends on SeaweedFS's admin and worker scheduler. That expiry must be demonstrated in a 48-hour soak before production.

**Fallback order:**

1. RustFS 1.0.7: passed everything, with better restart behaviour and lower memory, but it is a younger project with a 2026 history of Object Lock regressions.
2. Ceph RGW (enterprise fallback).
3. AWS S3, only after Q-26 and data-residency approval (Q-26 stays open).

The **S3-compatible storage abstraction stays mandatory in V1**. The backend uses only the S3 API: path-style addressing, SigV4, and checksums only when the API requires them. A provider change touches configuration and the init script, not application code.

## 2. What was tested

| ID | Requirement | Result: SeaweedFS | Result: RustFS |
|---|---|---|---|
| T-STORE-01 | Basic operations; evidence versioning enabled | PASS | PASS |
| T-STORE-02 | 200 MiB multipart round trip (SHA-256); list parts; abort; 100 MiB multipart into the locked bucket | PASS | PASS |
| T-STORE-03 | Promotion by `CopyObject` from staging to evidence; ranged GET by `VersionId` (HTTP 206) | PASS | PASS |
| T-STORE-04 | Overwrite keeps the original version byte-identical; delete without version adds only a delete marker | PASS | PASS |
| T-STORE-05 | Default **GOVERNANCE** retention (1 day) applied to new versions (24.0 h measured) | PASS | PASS |
| T-STORE-06 | Bypass matrix (detail below) | PASS | PASS |
| T-STORE-07 | `abhilekh-app` on evidence denied: delete (with and without version), list, list versions, `PutObjectRetention`, `PutObjectLockConfiguration`, `PutBucketLifecycle`, `PutBucketPolicy` | PASS (all 403) | PASS (all 403) |
| T-STORE-08 | Least privilege across identities and buckets: 10 denied cases; backup can list and read | PASS | PASS |
| T-STORE-09 | Staging lifecycle (expire 1 day; abort multipart uploads after 1 day) stored and read back | PASS (configured) | PASS (configured) |
| T-STORE-10 | Backup by the read-only identity, restore into an empty instance, SHA-256 manifest | PASS (0 mismatches) | PASS (0 mismatches) |
| T-STORE-11 | Wrong SHA-256 / Content-MD5 rejected (400 `BadDigest`), nothing stored | PASS | PASS |
| T-STORE-12 | Graceful restart and SIGKILL: all versions intact | PASS (transient errors, §4.2) | PASS |
| T-STORE-13 | Anonymous GET, PUT, LIST, DELETE and ListBuckets denied (403) | PASS | PASS |
| T-STORE-14 | Lock and permissions still enforced after restart and kill | PASS | PASS |
| T-STORE-15 | Kill during multipart upload: no partial object; a clean retry works | PASS | PASS |
| T-STORE-16 | Whole suite repeated | 4 × 53/53 | 3 × 53/53 |

**T-STORE-06 bypass matrix (identical on both):**

| Who | `s3:BypassGovernanceRetention` | Header | Delete locked version |
|---|---|---|---|
| ops | yes | no | **403 denied** |
| app | no | yes | **403 denied** |
| ops-without-bypass (`opsnb`) | no | yes | **403 denied** |
| backup | no | yes | **403 denied** |
| admin / root | yes (`s3:*` / root) | no | **403 denied** (shortening retention without the header also 403) |
| ops | yes | yes | **204 allowed** (the controlled correction path) |

*Correction to an earlier expectation:* the SeaweedFS documentation suggested that the admin identity always bypasses governance retention. In the tests, the admin identity without the header was refused on both providers.

## 3. Versions and configuration tested

| | SeaweedFS | RustFS |
|---|---|---|
| Image | `chrislusf/seaweedfs:4.56@sha256:01e431db4f26c46be5c9a038e52931e7a067066b4d1fa3cbf08f720481f8466d` | `rustfs/rustfs:1.0.7@sha256:69bd3c4d8d79b74723bfd68c9fbd9085155d4d4b44a5a136d87502f3075cc68c` |
| Licence | Apache-2.0 | Apache-2.0 |
| Topology | `weed server -filer -s3` (master + volume + filer + S3, one process) | Single node, single volume |
| Identities and policies | Filer IAM: `s3.user.create`, `s3.policy -put`, `s3.policy.attach` | Admin API `/rustfs/admin/v3` (`add-user`, `add-canned-policy`, `set-user-or-group-policy`), SigV4-signed |
| Bootstrap | Admin from environment variables (prevents the unauthenticated "allow-all" mode, see §6) | Root from environment variables |
| Client | AWS SDK for JavaScript v3.1184.0, path-style, `maxAttempts: 1`, checksums `WHEN_REQUIRED` | same |

## 4. Reliability, restart and recovery

### 4.1 Measurements (all runs)

| Metric | SeaweedFS | RustFS |
|---|---|---|
| Full suite runs | 4/4 green (53/53) | 3/3 green (53/53) |
| Memory, idle | 205–219 MiB | 163 MiB |
| Memory, peak (sampled every 2 s) | **959 MiB** (limit 1 GiB), during 200 MiB multipart uploads. Not released until restart | **721 MiB** |
| Graceful restart → first read | 1.8–4.2 s | 0.6–2.3 s |
| SIGKILL → first read | 3.4–4.8 s | 1.0–3.3 s |
| Read pass over 20–30 versions right after restart | **9.6–18.2 s** (slow warm-up) | 0.2–1.3 s |
| Transient read errors after restart or kill | **3 occurrences** (HTTP 500 `InternalError`), each recovered within seconds | none |
| `AbortMultipartUpload` right after kill | **503 in 4 of 6 runs** (later succeeds) | 204 in 3 of 3 |
| 200 MiB multipart upload / download | 4.6–15.4 s / 2.5–6.2 s | 6.5–17.8 s / 5.3–6.2 s |
| Data loss or corruption | **none** (223 of 223 versions verified after 6 extra kill cycles) | **none** |
| Restore: version IDs preserved | No (expected S3 behaviour) | No |

### 4.2 Intermittent failure: investigation

**Symptom.** In the first resilience run, one of 30 versions was unreadable right after a SIGKILL. A later rerun passed.

**Reproduction.** `src/kill-probe.js` ran 6 cycles of: write 30 objects → SIGKILL → start → one immediate read pass.

- SeaweedFS: 1 HTTP 500 in cycle 4. A further 500 appeared after a *graceful* restart in suite run 4.
- RustFS: 0 errors in 6 cycles.

**Root cause, from the SeaweedFS logs.** After start, the master's volume topology is still loading:

- the logs show `lookup volume warming up: topology is still loading`, `volume 69 not found` and `raft.Server: Not current leader`;
- the S3 gateway is already answering at that point;
- reads that need a volume not yet registered with the master fail with 500;
- the same window produces the 503 on multipart aborts.

**Impact.** Availability only, for a few seconds after a start. Durability is unaffected: every object was later readable with the correct SHA-256.

**Mitigations (required with SeaweedFS):**

1. Make readiness stronger than "the port answers": the backend health check must perform an authenticated read.
2. The backend retries **idempotent** S3 reads and multipart aborts on 500/503 with bounded backoff. Writes are not retried blindly.
3. Monitor the 5xx rate after restarts.

The harness now verifies with a 120-second retry window and records the first-pass failures, so these errors are visible in the results rather than hidden.

## 5. Permission model assessment ("without workarounds")

| Criterion | SeaweedFS | RustFS |
|---|---|---|
| Deny by default with allow-only policies | Yes | Yes |
| Standard IAM JSON and S3 action names | Yes (filer IAM) | Yes (MinIO-compatible canned policies) |
| `s3:BypassGovernanceRetention` enforced | Yes | Yes |
| Policy changes take effect without restart | Yes | Yes |
| Policies survive restart and kill | Yes (T-STORE-14) | Yes |
| Anonymous access denied | Yes, **provided at least one identity exists** (§6) | Yes |
| Workarounds needed | **None** | None |

## 6. Caveats and conditions (SeaweedFS)

| # | Caveat | Condition before production |
|---|---|---|
| C-1 | **"Allow-all" mode**: with no identity configured, the S3 gateway accepts unauthenticated requests | The Compose service refuses to start without admin credentials (`:?`). The init creates identities immediately. T-STORE-13 runs in CI and at every deployment |
| C-2 | The legacy basic action `Write` includes delete | Never use basic actions; only IAM policies (as tested) |
| C-3 | Memory peak 959 MiB in the eval | Dev limit raised to 1.5 GiB. Production sized from a load test |
| C-4 | Transient 500/503 for several seconds after start (§4.2) | Stronger readiness check; bounded retries of idempotent reads in the backend |
| C-5 | **Staging expiry is not automatic in the single process**: lifecycle runs as a scheduled job of the admin/worker components | **Not observed** (24-hour minimum). Required before production: deploy the admin/worker scheduler and pass a 48-hour soak showing expiry of objects and of incomplete multipart uploads |
| C-6 | Restore assigns new version IDs (true for every S3 store) | The restore runbook re-maps stored version IDs from the backup manifest. Keys are unique per version (UUID), so the key stays the primary locator (DOCUMENT_STORAGE_DESIGN §11) |
| C-7 | *(Added 2026-12-04, storage implementation.)* Overwrite protection relies on **conditional writes** (`If-None-Match: *` on `CopyObject`/`PutObject`). SeaweedFS 4.56 honours them (HTTP 412, T-OBJ-09/11). An *unconditional* `PutObject` by the app identity still creates a new version (nothing is lost: the original version stays locked, and reads are pinned) | The store API is the only write path. Reconciliation flags keys with more than one version. Check whether the approved provider can enforce `If-None-Match` in policy. **If RustFS is chosen instead, conditional writes must be verified first** (not part of the evaluation) |

RustFS caveats, for the record:

- The root account bypasses IAM, so it must never be used by the application.
- The project is young (1.0 GA in 2026), and its 2026 history includes Object Lock retention and COMPLIANCE-mode regressions and CVE-2026-73288 (fixed in 1.0.0-rc.1).
- Version pinning and upgrade re-testing with this suite are mandatory either way.

## 7. Not covered by this evaluation

| Not covered | Why | When |
|---|---|---|
| Actual expiry of staging objects and multipart uploads | Lifecycle granularity is 1 day | 48-hour soak (C-5) before production |
| Multi-node, erasure coding, bit-rot repair | Single-node dev hardware | Production topology test (Q-26) |
| Server-side encryption | Q-05 uses volume encryption in production | Not needed for V1 |
| Throughput at scale, long soak, disk-full | Out of scope for a 16 GB laptop | Phase 10 performance work (Q-29) |
| COMPLIANCE mode | V1 uses GOVERNANCE (Q-18) | If Q-18 changes |

## 8. Decision requested

1. **Approve SeaweedFS 4.56** as the V1 object store, subject to conditions C-1…C-7. Alternatively, choose RustFS 1.0.7.
2. Until then, the main Compose stack runs SeaweedFS as a **provisional** `storage` profile (INFRASTRUCTURE_DESIGN §5). It is clearly labelled as not approved for production.

## 9. Artefacts

- Harness: `tools/storage-conformance/` (README lists every test). Compose files: `compose/seaweedfs.yml`, `compose/rustfs.yml`.
- Raw results (git-ignored, kept locally for review): `tools/storage-conformance/.runtime/`:
  - `*-observations.jsonl`: the exact answer from each provider;
  - `*-jest.json`: per-run results;
  - `*-summary.json`: memory figures;
  - `*-restore-manifest.json`;
  - `seaweedfs-kill-probe.json`, `rustfs-kill-probe.json`.
- Evaluation containers are **stopped, not removed**. Volumes `abhilekh-eval-seaweedfs_data`, `_restore_data`, `abhilekh-eval-rustfs_data` and `_restore_data` are kept until the product owner has reviewed these results. Cleanup commands are in the harness README.
