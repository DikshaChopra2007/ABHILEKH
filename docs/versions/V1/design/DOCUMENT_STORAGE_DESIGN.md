# ABHILEKH V1 — Document Storage and Integrity Design

**Status:** PROPOSED (revised 2026-12-03) — awaiting approval of the revision.

- **Decided:**
  - Q-05: encryption at rest uses Option C in production, A in development and B in V2.
  - Q-06 direction: **Option D**, an actively maintained S3-compatible object store with versioning and Object Lock.
  - Q-08: ClamAV scanning is required in CI, staging and production, fails closed, and flags macros (§3.1).
- **Evaluated, awaiting approval:** the Q-06 **provider**. SeaweedFS 4.56 is recommended; see §13.5 and OBJECT_STORE_EVALUATION.md.
- **Open:** Q-07 (limits and formats), Q-09 (preview), Q-14 (duplicates), Q-18 (Object Lock retention), Q-21 (no deletion), Q-26 (public cloud), Q-33 (requirement wording).
- **Implementation status (2026-12-04):** buckets, identities, policies, Object Lock, lifecycle and scanning are implemented and verified in the development infrastructure (INFRASTRUCTURE_VERIFICATION.md). The provider-neutral storage layer the backend will use is implemented and verified in `storage/` (INFRASTRUCTURE_VERIFICATION §4A, T-OBJ):
  - the `EvidenceStore` API;
  - `S3_*` configuration;
  - idempotent provisioning, with the provider adapter as the only SeaweedFS-specific code.

  The NestJS module that wraps it, and the database rows, come with Phase 8.

**Terminology.** "**Object store**" means the S3-compatible object storage service selected under Q-06. The design depends only on the standard S3 API features listed in §13.2, never on vendor-specific APIs. Bucket, identity and policy names below are logical; their provider-specific configuration is written once the provider is chosen.

**Integrity scope statement.** V1 computes and stores a SHA-256 hash of every stored version, and keeps the original bytes in an object store the application cannot overwrite or delete. **V1 does not provide blockchain anchoring, independent verification, or cryptographic proof of immutability.** Those belong to V2 (PRD Module 3). A stored hash shows which bytes were recorded. It does not establish that a document is authentic or true (PRD §3.4).

---

## 1. Principles

1. **Original evidence is never overwritten or deleted by the application.** Every version is a new object under a new key, and the application credential has no delete permission on the evidence bucket (AD-06).
2. **Nothing is available before it is validated** (and scanned, if enabled).
3. **No metadata without bytes, and no partially written metadata.** The DB commit is the last step (DOC-018, NFR-REL-002).
4. **The browser never talks to the object store.** All access goes through the backend, with authorization and audit (AD-07, AD-08).
5. **Storage keys never contain user input.**
6. **Provider replaceability.** Only the backend `storage` module uses the S3 API (AWS SDK for JavaScript v3). Nothing outside it knows which provider is in use.

## 2. Allowed formats and limits (DOC-004, DOC-005; Q-07)

| Format | Extensions | Accepted MIME (detected) | Signature check | Structural check | Inline preview (Q-09) |
|---|---|---|---|---|---|
| PDF | `.pdf` | `application/pdf` | `%PDF-` within the first 1024 bytes | `%%EOF` within the last 2 KiB [lenient: warn only] | Yes |
| JPEG | `.jpg`, `.jpeg` | `image/jpeg` | `FF D8 FF` | — | Yes |
| PNG | `.png` | `image/png` | `89 50 4E 47 0D 0A 1A 0A` | IHDR chunk first | Yes |
| DOCX | `.docx` | `application/vnd.openxmlformats-officedocument.wordprocessingml.document` | ZIP local header `50 4B 03 04` | ZIP central directory contains `[Content_Types].xml` and `word/document.xml`; **rejected if it contains `word/vbaProject.bin`** (a renamed macro-enabled .docm); entry count ≤ 10 000; declared uncompressed total ≤ 20× file size and ≤ 1 GiB (zip-bomb guard; **nothing is decompressed**, only the central directory is read) | No (download only) |
| DOC (legacy) | `.doc` | `application/msword` | OLE2 CFB `D0 CF 11 E0 A1 B1 1A E1` | CFB header sanity; the root storage must contain a `WordDocument` stream | No (download only) |

- **Consistency rule:** the extension must be on the allow-list, the detected type must match the extension, and the client's declared `Content-Type` must either match or be `application/octet-stream`. A declared type that conflicts → 415 `FILE_SIGNATURE_MISMATCH`. The stored `Content-Type` is always the **detected** type.
- **Size:** `UPLOAD_MAX_BYTES` default **100 MiB** [ASSUMPTION — Q-07]. Minimum 1 byte. Enforced by the `Content-Length` pre-check (when present) **and** by a streaming byte counter (authoritative).
- **Not accepted in V1:** audio and video (in the PRD but not in SCOPE), SVG, HTML, archives, executables, macro-enabled Office formats, and encrypted ZIP containers.
- **Legacy DOC risk:** OLE2 files can carry macros, and V1 cannot reliably remove or analyse them. The proposal is to accept DOC (SCOPE requires it), always serve it as an attachment, and recommend `SCAN_MODE=required` (Q-07, Q-08).
- Implementation note: signature detection uses the `file-type` library on the captured first 64 KiB, plus the custom ZIP and CFB checks above, run with ranged reads against the staged object.

## 3. File validation pipeline

| Step | Check | When | Failure |
|---|---|---|---|
| V1 | Authenticated, actor active, `document:upload` / `document:version-create`, case writable | Before reading the body | 401/403/404/409 |
| V2 | Multipart structure: fields before file, one file, field sizes | While parsing | 400 |
| V3 | Filename: NFC-normalize, strip control characters and path separators, ≤ 255 bytes, extension on allow-list | On the file part header | 415 `UNSUPPORTED_FILE_TYPE` |
| V4 | Declared size (`Content-Length`) ≤ limit | Before streaming | 413 |
| V5 | Streaming byte cap, SHA-256, first 64 KiB captured | While streaming to staging | 413 (abort multipart) |
| V6 | Magic-byte signature matches extension | After streaming | 415 `FILE_SIGNATURE_MISMATCH` |
| V7 | Structural checks (ZIP / CFB / PNG) via ranged reads of the staged object | After streaming | 415 `FILE_STRUCTURE_INVALID` |
| V8 | Malware scan (`SCAN_MODE=required` outside local development; §3.1) | After V7 | 422 `MALWARE_DETECTED` / 422 `SCAN_INCOMPLETE` (staging object deleted, audited) / 503 `SCAN_UNAVAILABLE` (fail closed) |
| V9 | Duplicate check: same `sha256` already exists in this case (Q-14) | Before commit | Proposed: **warn, do not block** |

### 3.1 Malware scanning rules (Q-08, approved; implemented and verified 2026-12-04)

The reference implementation and tests are in `tools/scan-conformance/`. Results: INFRASTRUCTURE_VERIFICATION §3.

| Scan result | Outcome |
|---|---|
| Clean, no macros | Accept |
| Clean, **macros present**: structural detection (`vbaProject.bin`, OLE2 `VBA`/`Macros` storages, ODF `Basic/`) or ClamAV's macro heuristic | **Accept, flag `macro_present`, never preview** (download only). Not treated as malware |
| Malware signature (also when macros are present) | Reject `MALWARE_DETECTED` |
| Not fully scanned (Heuristics.Limits.Exceeded/Encrypted, timeout, size limit, ZIP limits below) | Reject `SCAN_INCOMPLETE`: never treated as clean |
| clamd unavailable, erroring, or definitions older than `SCAN_DEFS_REJECT_HOURS` (default 72) | Reject 503 `SCAN_UNAVAILABLE` (fail closed); warn after `SCAN_DEFS_WARN_HOURS` (default 24) |

- **ZIP-container limits are measured, not declared.**
  - *Why:* ClamAV 1.4.7 silently skips ZIP members above `MaxFileSize`/`MaxScanSize` and answers OK (INFRASTRUCTURE_VERIFICATION §3.3).
  - *What the scan step does:* it inflates every member of a ZIP-based upload under a hard cap: member ≤ 101 MiB, total ≤ 400 MiB, ≤ 10,000 entries, nesting ≤ 4.
  - *Failures:* it rejects encrypted members and unreadable or ZIP64 containers.
  - *Effect on V7:* this supersedes the V7 "declared size" zip-bomb guard whenever scanning is enabled. Header sizes can be forged.
- **Interaction with Q-07.**
  - The macro rule applies to **formats that Q-07 accepts**.
  - A legacy DOC with macros is accepted, flagged and never previewed.
  - A DOCX that contains `vbaProject.bin` (a renamed DOCM) is still rejected at V7 as a format mismatch, as above, unless Q-07 decides otherwise.

Every failure from V3 onwards is audited as `document.upload` / `document.version_create` with outcome `FAILURE` and a `reason_code`.

## 4. Upload lifecycle

```mermaid
sequenceDiagram
    autonumber
    participant C as Client (BFF)
    participant A as Backend
    participant D as PostgreSQL
    participant S as staging bucket
    participant V as ClamAV (opt.)
    participant E as evidence bucket
    C->>A: POST multipart (fields, then file)
    A->>D: read-only authorization check (no transaction held)
    A->>A: generate uploadId, documentId (new docs), versionId
    A->>S: multipart PUT staging/{uploadId} (stream: hash, count, capture head)
    alt size exceeded / client aborted / storage error
        A->>S: AbortMultipartUpload
        A->>D: audit FAILURE (outside transaction)
        A-->>C: 413 / 400 / 503
    end
    A->>S: ranged GETs for structural validation
    A->>V: INSTREAM scan (GET stream from staging)
    A->>E: CopyObject (If-None-Match: *) staging/{uploadId} → v1/cases/{caseId}/documents/{documentId}/versions/{versionId}
    Note over E: bucket default Object Lock retention applies; object version id returned
    A->>D: BEGIN; lock case/document; re-check policy & writability & expectedCurrentVersionNumber;<br/>insert documents/document_versions; update counters/current; case_events; audit SUCCESS; COMMIT
    alt commit fails
        A->>A: log ORPHAN_EVIDENCE_OBJECT {key, versionId, sha256}
        A->>D: audit FAILURE (outside transaction, reason COMMIT_FAILED)
        A-->>C: 503 / 409
    end
    A->>S: DeleteObject staging/{uploadId} (best effort)
    A-->>C: 201
```

**Why stage first, then copy:**

- Rejected or infected bytes never enter the evidence bucket, where Object Lock would keep them for years.
- The evidence bucket only ever receives fully validated content, through a server-side copy that needs no second transfer from the client.
- Staging is disposable. A lifecycle rule expires objects after **1 day** and aborts incomplete multipart uploads after **1 day**, so the system cleans up after crashes without a job.

**Overwrite refusal at the store (implemented 2026-12-04):**

- The copy to evidence is conditional (`If-None-Match: *`), so the object store itself refuses an existing key (HTTP 412 → `CONFLICT`). This is atomic, unlike a check-then-write.
- A retry with identical content (an earlier response was lost) resolves to the existing version instead of failing.
- `promote()` returns only after confirming that the new version carries GOVERNANCE retention.
- See INFRASTRUCTURE_VERIFICATION §4A for the residual case of an unconditional write by the app identity (condition C-7).

**Why the DB commit comes after the copy:** a committed version row must always point at existing bytes. The reverse order (commit, then copy) could produce metadata for missing content, which is exactly what DOC-018 forbids.

## 5. Buckets and object keys

| Bucket (configurable names) | Purpose | Versioning | Object Lock | Lifecycle | Encryption |
|---|---|---|---|---|---|
| `abhilekh-staging` | Temporary landing area for uploads | Off | Off | Expire objects after 1 day; abort incomplete multipart after 1 day | Volume encryption (production); provider SSE with a dev-only key (development) — §10 |
| `abhilekh-evidence` | Original and versioned document bytes | **On** (required by Object Lock) | **On, set at bucket creation** (with S3 Object Lock this cannot be enabled later). Default retention **GOVERNANCE**, period per Q-18 | None | Same as staging |

**Evidence key format:** `v1/cases/{caseId}/documents/{documentId}/versions/{versionId}`

- Contains only server-generated UUIDs. No filename, extension or user text, so path traversal and key injection are impossible.
- `v1/` is a key-layout version, so future layouts can coexist.
- `caseId` in the key is safe because documents never move between cases (DATABASE_DESIGN §4.14).
- Keys are never reused: a new `versionId` means a new key. The unique `(storage_bucket, storage_key)` constraint is the backstop.

**Staging key format:** `uploads/{uploadId}`.

**Bucket hardening:**

- No anonymous or public access.
- Any provider admin console is bound to localhost in development and is not exposed in production.
- TLS on the S3 endpoint in production.

## 6. Storage access policies (logical)

Implemented with whatever per-identity policy mechanism the chosen provider offers: S3 bucket policies and/or IAM-style user policies. Expressing exactly this permission split is **a must-have of the provider evaluation** (§13.2, M4).

| Storage identity | Used by | Permissions |
|---|---|---|
| `abhilekh-app` | Backend runtime | `staging`: `s3:PutObject`, `s3:GetObject`, `s3:DeleteObject`, `s3:AbortMultipartUpload`, `s3:ListMultipartUploadParts`. `evidence`: `s3:PutObject`, `s3:GetObject`, `s3:GetObjectVersion`, `s3:GetObjectRetention`, `s3:GetBucketObjectLockConfiguration` (read-only startup check). **No** `s3:DeleteObject*`, `s3:PutObjectRetention`, `s3:BypassGovernanceRetention`, `s3:PutBucket*` or `s3:ListBucket` on evidence |
| `abhilekh-ops` | Operators only: reconciliation cleanup, restore | Evidence: list, get, and `s3:BypassGovernanceRetention` + delete **for confirmed orphans only** (procedure §8). Credentials kept outside the application environment |
| `abhilekh-backup` | Backup job | Read-only list and get on evidence; write to the backup target |
| Administrative / root | Bootstrap only (init job) | Not used by any running service |

`ListBucket` is denied to the app on evidence, so a compromised app cannot enumerate evidence keys. It already knows the keys it needs from the DB.

## 7. Metadata persistence, hashing and versioning

- **SHA-256** is computed by the backend over the exact byte stream it writes to staging, which is the same content later copied to evidence. Stored as lowercase hex in `document_versions.sha256` (DATABASE_DESIGN §4.15).
- [Should-have, §13.2 S1] Send `x-amz-checksum-sha256` (S3 flexible checksums) so the store verifies the bytes it receives, if the chosen provider supports it. Otherwise V1 relies on the in-app hash and TLS.
- **Version lifecycle:**
  1. Upload creates version 1, which is `current`.
  2. Each new upload creates version N+1 in **one transaction** that also moves `documents.current_version_id` and `latest_version_number`.
  3. The client must send `expectedCurrentVersionNumber`. A mismatch → 409. Two people can never silently supersede each other (DOC-017).
  4. Earlier versions stay listed and downloadable forever.
  5. Version rows are immutable (trigger + grants), and their objects are retention-locked.
- **Duplicate detection (DOC-019, Q-14):** before commit, look for a `document_versions` row with the same `sha256` in the same case (join via `documents`). The proposal is to **warn, not block**: evidence can legitimately be submitted twice, for example by two officers. The upload response carries `duplicateWarnings`, and the audit metadata includes `duplicateOf`.
- **[FUTURE V2]** An `integrity_records` table will reference `document_versions(id, sha256)` and record ledger transaction IDs. Verification will re-hash the object from evidence and compare. No V1 schema change is needed.

## 8. Failure handling, orphans and reconciliation

| Failure point | State left behind | Cleanup |
|---|---|---|
| Before or during staging upload | Incomplete multipart or partial object in staging | Abort is attempted; the lifecycle rule is the backstop |
| Validation or scan rejection | Object in staging | Deleted immediately; lifecycle is the backstop |
| Copy to evidence fails | Object in staging | Same as above. Nothing in evidence |
| Commit fails after copy | **Orphan in evidence** (no DB row), staging object | Staging: lifecycle. Evidence orphan: reconciliation report |
| Process crash between copy and commit | Same as above | Same |

**Reconciliation (`scripts/storage-reconcile.ts`, run by an operator with `abhilekh-ops` credentials; schedule per Q-25, proposed daily):**

1. List evidence objects under `v1/` modified more than 1 hour ago.
2. Parse the `versionId` out of each key, and look up `document_versions` in batches.
3. Report **orphans** (an object without a row) and **missing objects** (a row without an object: this should never happen, and is treated as a critical integrity alert).
4. Write the report to a file and the operational log, with an `audit_events` entry `storage.reconciliation_run` (actor SYSTEM, counts only).
5. Orphan removal is a **separate, manual, two-step** operator action: confirm the object has no row → delete with governance bypass. It is recorded in the operations log. The application never deletes evidence automatically.

The script uses only the standard S3 API (ListObjectsV2, HeadObject, DeleteObject with `x-amz-bypass-governance-retention`), so it is provider-independent.

## 9. Download and preview

Authorization and audit come first (SYSTEM_ARCHITECTURE §8, AUTHORIZATION_DESIGN §7.3), then:

- Bytes are streamed from `evidence` with `GetObject(Key, VersionId = storage_object_version_id)`. Pinning the object version means that even a hypothetical overwrite under the same key could not change what is served.
- **Inline** only for PDF, JPEG and PNG. DOC and DOCX are always `attachment` (Q-09). Previewing them would need a conversion service, which V1 does not add.
- **Response headers:**
  - `Content-Type` = detected type
  - `X-Content-Type-Options: nosniff`
  - `Content-Security-Policy: default-src 'none'; sandbox`, which disables script execution even if a PDF or polyglot is rendered inline
  - `Content-Disposition` with RFC 5987 `filename*`, CR/LF and quotes stripped
  - `Cache-Control: no-store`
  - `Cross-Origin-Resource-Policy: same-origin`
- The frontend is expected to render PDFs with PDF.js (scripting disabled) inside a sandboxed iframe. That is a frontend-phase detail; the backend headers are the control.
- **Court grants:** a `RESTRICTED_VIEWER` reaches this path only with a live grant (AUTHORIZATION_DESIGN §7.3).

## 10. Encryption at rest (NFR-SEC-002 — Q-05 APPROVED)

**Decision (product owner, 2026-12-03):** Option C for production V1, Option A for development, Option B for V2.

| Environment | Mechanism |
|---|---|
| **Production V1 (Option C)** | The volumes holding PostgreSQL data **and WAL**, the object store's data, any PostgreSQL WAL archive, and the Docker data root (container logs and temporary files) are encrypted at the operating-system or platform level: LUKS/dm-crypt on Linux, BitLocker on Windows Server, or encrypted volumes from the hosting platform. **Backups are encrypted separately**, with their own keys (§11) |
| **Development (Option A)** | The object store's server-side encryption with a **development-only static key** configured in the local environment, so the SSE code paths and bucket defaults are exercised. If the chosen provider has no static-key SSE mode, development runs without SSE, and that is recorded in the provider evaluation (§13) |
| **V2 (Option B)** | Integration with a proper KMS/HSM or equivalent centralized key management: per-bucket or per-object keys, rotation, access policies on keys, and key-usage audit |

**Limitations of V1 production encryption (stated precisely; do not overstate):**

- **What it protects:** data on storage media that is stolen, lost, decommissioned without wiping, or read offline (a disk, a snapshot taken at the block layer from a powered-off volume, a discarded server).
- **What it does not protect against:**
  - anyone or anything that can read files on the **running, unlocked** host (host administrators, a compromised container or host, a hypervisor or cloud administrator with live access);
  - a compromised application, or stolen database or object-store credentials (data is served decrypted through normal interfaces);
  - SQL-level access to PostgreSQL;
  - data copied off the volume by legitimate tools: logical dumps and exports are plaintext unless encrypted separately (hence the separately encrypted backups).
- **Key management:** volume keys are held per host (TPM and/or passphrase or recovery key, managed by the operations team). **V1 has no centralized key management, no per-object or per-tenant keys, no automated key rotation, and no audit of key usage.** Rotating a volume key requires re-encryption or a planned procedure.
- **Coverage gaps to close operationally:** swap must be encrypted or disabled; every volume that may hold document bytes or DB pages (temporary upload space if any, container logs, crash dumps) must be on encrypted storage; staging objects are on the same encrypted volume as evidence.
- **Claim wording for V1 documentation and release notes:** "Stored documents and database files are encrypted at rest at the volume level in production. Centralized key management is planned for V2." Nothing beyond this may be claimed.

**Verification (T-SEC-08):** a production deployment checklist records, for every data-bearing volume, that encryption is active (e.g. `cryptsetup status` / `manage-bde -status` output), plus the encryption status of the backup target.

## 11. Backup and restoration (NFR-REL-004)

- **Consistency approach:** evidence objects are immutable and only ever added. So a backup taken as **(1) PostgreSQL first, (2) evidence bucket second** always yields object storage that is a superset of what the DB references. A restore is therefore consistent: some objects may be unreferenced (the newest uploads after the DB snapshot, which reconciliation will report), but no DB row lacks its object.
- **PostgreSQL:** nightly `pg_dump -Fc` (V1 baseline) plus WAL archiving for point-in-time recovery [proposed, Q-25]. **Backups encrypted separately** (e.g. `age`/GPG, or an encrypted backup target with independently managed keys) and stored off-host.
- **Evidence bucket:** copied to a separate, versioned backup target using `abhilekh-backup` credentials, by S3-level replication or mirroring with the chosen provider's tooling or a provider-neutral S3 sync tool (decided in §13). Staging is not backed up.
- **Keycloak DB:** included in the PostgreSQL backups (separate database).
- **Restore procedure (documented and tested before release, TESTING_STRATEGY §9):**
  1. Restore PostgreSQL to a point in time.
  2. Restore the evidence bucket. Object Lock must be enabled on the **target** bucket before restoring.
  3. Run reconciliation and expect **zero missing objects**.
  4. Verify the SHA-256 of a random sample against `document_versions.sha256`.
  5. **Re-map version IDs.** An S3 store assigns new version IDs when objects are restored; verified in T-STORE-10 on both candidates.
     - Each evidence key holds exactly one version (the keys are per-version UUIDs), so `(bucket, key)` stays the locator.
     - The restore writes a manifest `key → source version ID → restored version ID, SHA-256`.
     - `document_versions.storage_object_version_id` is rewritten from that manifest. `document_versions` is immutable (trigger), so this is the documented **restore-only** owner procedure (trigger disabled inside one transaction, re-enabled, audited). It is rehearsed in the restore drill. Alternatively, the restore re-establishes the IDs by keeping the original store's data volume.
- RPO and RTO targets are not defined in the sources (Q-25).

## 12. Original-evidence preservation summary

| Threat | Control |
|---|---|
| A new version overwrites the original | New key per version; version 1 never changes; unique key constraint |
| An application bug or compromise deletes or overwrites an object | No delete permission on evidence; Object Lock retention (GOVERNANCE); bucket versioning; reads pinned to object version ID |
| Metadata changed to point at different bytes | `document_versions` immutable (trigger + no UPDATE grant); `current_version_id` can only point at versions of the same document (composite FK) |
| Accidental document "deletion" | No delete endpoint (405 + audit); archive only |
| Silent corruption | SHA-256 stored at ingest; V2 verification; backups; provider bit-rot protection where available (§13.2 S3) |
| Privileged operator abuse | Separate ops credentials; governance-bypass deletes only through a documented manual procedure. **Not fully preventable in V1**, which is stated honestly; COMPLIANCE mode or external anchoring are V2 options (Q-18) |

## 13. Object-store provider selection (Q-06 — evaluated 2026-12-04; recommendation awaiting approval)

### 13.1 Constraints from the product-owner decision

- **Preferred:** an **actively maintained** S3-compatible object store supporting versioning and Object Lock (Option D).
- **Excluded:** unmaintained MinIO community images for production; building and maintaining our own MinIO distribution.
- **Allowed for evaluation:** commercial MinIO AIStor, if licensing, support and cost are acceptable.
- **AGPLv3 software** must not be adopted for production until its licensing obligations have been reviewed and approved.
- The backend keeps the S3 abstraction (AD-05) so the provider stays replaceable.

### 13.2 Evaluation criteria

**Must-have (any failure disqualifies):**

| # | Criterion |
|---|---|
| M1 | S3 API compatibility with AWS SDK v3 for the operations used: PutObject, multipart upload / abort / list parts, CopyObject (server-side), GetObject with `VersionId` and ranges, HeadObject, ListObjectsV2, DeleteObject with governance bypass |
| M2 | Bucket versioning, with version IDs returned on write and copy |
| M3 | S3 Object Lock: lock-enabled bucket creation, **bucket default retention in GOVERNANCE mode**, enforcement that rejects deletion or overwrite of locked versions, and bypass only for an identity explicitly granted `s3:BypassGovernanceRetention` |
| M4 | Per-identity policies able to express the exact permission split in §6 (app: put/get but no delete or list on evidence; full staging access) |
| M5 | Lifecycle rules: object expiration and abort-incomplete-multipart on the staging bucket |
| M6 | Actively maintained: regular releases within the last 6 months, a published security-advisory or CVE process, an identifiable maintainer or vendor |
| M7 | License acceptable to the organization. AGPLv3 only after the review required by the product owner |
| M8 | Runs as a pinned, published container image on Docker Desktop (Windows 16 GB): single-node footprint ≤ ~1 GiB RAM for development; a documented production topology with redundancy |
| M9 | Supports a backup or replication path to a separate target that preserves versions |

**Should-have (scored):**

| # | Criterion |
|---|---|
| S1 | `x-amz-checksum-sha256` support |
| S2 | Server-side encryption with a development static key (Q-05 Option A) and a KMS integration path (Option B, V2) |
| S3 | Erasure coding or bit-rot protection in production topology |
| S4 | Object Lock legal hold (useful for V6) |
| S5 | Operational maturity: documentation, monitoring endpoints, health checks, community or vendor support |
| S6 | Data residency fit with the deployment model (Q-26) |

### 13.3 Candidates to evaluate

Feature claims are **to be verified** by the conformance suite; nothing here is assumed true.

| Candidate | License | Notes to verify |
|---|---|---|
| Ceph Object Gateway (RGW) | LGPL | Mature and widely deployed; Object Lock, versioning, lifecycle, bucket policies, SSE with KMS integration. **Heavy** to operate; development footprint may exceed M8 (a single-node demo image may help) |
| SeaweedFS (S3 gateway) | Apache 2.0 | Lightweight. Maturity of versioning and Object Lock support must be verified (M2, M3) |
| RustFS | Apache 2.0 | Young project positioned as MinIO-compatible. Production maturity and maintenance track record are the key risk (M6) |
| Zenko CloudServer (Scality) | Apache 2.0 | S3 server with versioning and Object Lock. Maintenance cadence and backend options to verify |
| MinIO AIStor (commercial) | Commercial | Functionally closest to the original design. Licensing, support and cost need approval |
| Managed S3 (public or sovereign cloud) | Service terms | Full Object Lock semantics. Only if the deployment model and data-residency rules allow it (Q-26) |
| *Excluded:* MinIO community image (unmaintained) and self-built MinIO | AGPLv3 | Per product-owner decision |
| *Excluded until licence review:* Garage | AGPLv3 | Also likely lacks M2/M3, to be confirmed only if the licence is approved |

### 13.4 Evaluation method (time-boxed spike, needs approval to run)

1. For each shortlisted candidate (expected 2–3 after a desk review against M6/M7/M8), run it locally from a pinned image.
2. Run the **storage conformance suite** (TESTING_STRATEGY §7.6, T-STORE-01…12) using the backend's actual S3 client configuration and the §6 identities.
3. Measure memory and disk footprint, and record the results in `docs/versions/V1/design/OBJECT_STORE_EVALUATION.md` (to be created by the spike).
4. Recommend one provider for product-owner approval. The selection closes Q-06.

The conformance suite is then **kept in CI** against the selected provider, so a provider upgrade or replacement is re-verified automatically.

### 13.5 Outcome (2026-12-04)

The spike ran on the two candidates that passed the desk review: **SeaweedFS 4.56** and **RustFS 1.0.7**. Full report: `OBJECT_STORE_EVALUATION.md`.

- Both passed every conformance test (T-STORE-01…16; 53 tests, repeated 3–4 times): M1–M5, M7 and M9.
- **Recommended: SeaweedFS**, under the approved rule "prefer SeaweedFS if both pass and its permission model meets the requirements without workarounds". Its standard IAM policies met every permission requirement.
- Conditions before production:
  - 1.5 GiB memory limit (the peak was 959 MiB);
  - stronger readiness checks and bounded retries of idempotent reads (transient HTTP 500/503 for seconds after a restart);
  - the admin/worker lifecycle scheduler, demonstrated by a 48-hour expiry soak;
  - the anti-"allow-all" bootstrap guard.
- RustFS is the documented alternative. It had better restart behaviour and lower memory, but it is a younger project.
- The development stack runs SeaweedFS **provisionally** (Compose profile `storage`) until the product owner approves.
