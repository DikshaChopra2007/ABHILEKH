# ABHILEKH V1 — Document Storage and Integrity Design

**Status:** PROPOSED — awaiting approval. Depends on Q-05 (encryption at rest), Q-06 (MinIO distribution), Q-07 (limits and formats), Q-08 (malware scanning), Q-09 (preview), Q-14 (duplicates), Q-18 (Object Lock retention), Q-21 (no deletion).

**Integrity scope statement.** V1 computes and stores a SHA-256 hash of every stored version, and keeps the original bytes in an object store the application cannot overwrite or delete. **V1 does not provide blockchain anchoring, independent verification, or cryptographic proof of immutability.** Those belong to V2 (PRD Module 3). A stored hash shows which bytes were recorded. It does not establish that a document is authentic or true (PRD §3.4).

---

## 1. Principles

1. **Original evidence is never overwritten or deleted by the application.** Every version is a new object under a new key, and the application credential has no delete permission on the evidence bucket (AD-06).
2. **Nothing is available before it is validated** (and scanned, if enabled).
3. **No metadata without bytes, and no partially written metadata.** The DB commit is the last step (DOC-018, NFR-REL-002).
4. **The browser never talks to MinIO.** All access goes through the backend, with authorization and audit (AD-07, AD-08).
5. **Storage keys never contain user input.**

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
| V8 | Malware scan (if `SCAN_MODE=required`) | After V7 | 422 `MALWARE_DETECTED` (audited, object left to expire) / 503 `SCAN_UNAVAILABLE` |
| V9 | Duplicate check: same `sha256` already exists in this case (Q-14) | Before commit | Proposed: **warn, do not block** |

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
    A->>E: CopyObject staging/{uploadId} → cases/{caseId}/documents/{documentId}/versions/{versionId}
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

**Why the DB commit comes after the copy:** a committed version row must always point at existing bytes. The reverse order (commit, then copy) could produce metadata for missing content, which is exactly what DOC-018 forbids.

## 5. MinIO buckets and object keys

| Bucket (configurable names) | Purpose | Versioning | Object Lock | Lifecycle | Encryption |
|---|---|---|---|---|---|
| `abhilekh-staging` | Temporary landing area for uploads | Off | Off | Expire objects after 1 day; abort incomplete multipart after 1 day | SSE (Q-05) |
| `abhilekh-evidence` | Original and versioned document bytes | **On** (required by Object Lock) | **On, set at bucket creation** (cannot be enabled later). Default retention **GOVERNANCE**, period per Q-18 | None | SSE (Q-05) |

**Evidence key format:** `v1/cases/{caseId}/documents/{documentId}/versions/{versionId}`

- Contains only server-generated UUIDs. No filename, extension or user text, so path traversal and key injection are impossible.
- `v1/` is a key-layout version, so future layouts can coexist.
- `caseId` in the key is safe because documents never move between cases (DATABASE_DESIGN §4.14).
- Keys are never reused: a new `versionId` means a new key. The unique `(storage_bucket, storage_key)` constraint is the backstop.

**Staging key format:** `uploads/{uploadId}`.

**Bucket hardening:**

- No anonymous or public policies.
- The MinIO Console is not exposed beyond localhost in development, nor publicly in production.
- TLS on the S3 endpoint in production.

## 6. Storage access policies

| MinIO identity | Used by | Permissions |
|---|---|---|
| `abhilekh-app` | Backend runtime | `staging`: `s3:PutObject`, `s3:GetObject`, `s3:DeleteObject`, `s3:AbortMultipartUpload`, `s3:ListMultipartUploadParts`. `evidence`: `s3:PutObject`, `s3:GetObject`, `s3:GetObjectVersion`, `s3:GetObjectRetention`, `s3:GetBucketObjectLockConfiguration` (read-only startup check). **No** `s3:DeleteObject*`, `s3:PutObjectRetention`, `s3:BypassGovernanceRetention`, `s3:PutBucket*` or `s3:ListBucket` on evidence |
| `abhilekh-ops` | Operators only: reconciliation cleanup, restore | Evidence: list, get, `s3:BypassGovernanceRetention` + delete **for confirmed orphans only** (procedure §8). Credentials kept outside the application environment |
| `abhilekh-backup` | Backup job | Read-only list and get on evidence; write to the backup target |
| root | Bootstrap only (init container) | Root credentials are not used by any running service |

`ListBucket` is denied to the app on evidence, so a compromised app cannot enumerate evidence keys. It already knows the keys it needs from the DB.

## 7. Metadata persistence, hashing and versioning

- **SHA-256** is computed by the backend over the exact byte stream it writes to staging, which is the same content later copied to evidence. Stored as lowercase hex in `document_versions.sha256` (DATABASE_DESIGN §4.15).
- [OPTIONAL, recommended — cheap] Send `x-amz-checksum-sha256` (S3 flexible checksums) so MinIO verifies the bytes it receives. Compatibility with the chosen MinIO release is checked in the Phase 3 spike. If it is unsupported, V1 relies on the in-app hash and TLS.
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
- Optional integrity spot-check: none in V1. Full re-hash verification is V2.

## 10. Encryption at rest (NFR-SEC-002, Q-05)

NFR-SEC-002 is a MUST. **How it is met depends on a decision (Q-05).** Options:

| Option | What it covers | New components | Assessment |
|---|---|---|---|
| A. MinIO SSE-S3 using MinIO's built-in single static key (`MINIO_KMS_SECRET_KEY`), with bucket default encryption | Evidence and staging objects | None | **Development only.** The key sits in the MinIO environment, and MinIO documents this mode as unsuitable for production |
| B. MinIO SSE-KMS via MinIO KES + an external KMS/HSM or Vault | Objects, with proper key management and rotation | KES + KMS | Production-grade, but key management is V2 scope ("Enhanced encryption and key management") |
| C. Host or volume encryption (BitLocker/LUKS or encrypted cloud volumes) for the MinIO **and** PostgreSQL data volumes | Objects, the database, WAL and backups at the volume level | None (operating system) | Simple. Protects against disk and media theft, not against a compromised host |

**Proposal:** V1 = **C for PostgreSQL and MinIO volumes in production, plus A in development** (so code paths and headers are exercised), with **B planned for V2**. Backups are encrypted separately (§11). This must be approved, because "encrypted at rest" will be claimed only in this precise sense.

## 11. Backup and restoration (NFR-REL-004)

- **Consistency approach:** evidence objects are immutable and only ever added. So a backup taken as **(1) PostgreSQL first, (2) evidence bucket second** always yields object storage that is a superset of what the DB references. A restore is therefore consistent: some objects may be unreferenced (the newest uploads after the DB snapshot, which reconciliation will report), but no DB row lacks its object.
- **PostgreSQL:** nightly `pg_dump -Fc` (V1 baseline) plus WAL archiving for point-in-time recovery [proposed, Q-25]. Backups encrypted (e.g. `age`/GPG or an encrypted target) and stored off-host.
- **MinIO evidence:** `mc mirror` (or site replication) to a separate backup target with versioning, using `abhilekh-backup` credentials. Staging is not backed up.
- **Keycloak DB:** included in the PostgreSQL backups (separate database).
- **Restore procedure (documented and tested before release, TESTING_STRATEGY §9):**
  1. Restore PostgreSQL to a point in time.
  2. Restore the evidence bucket (Object Lock must be enabled on the **target** bucket before restoring).
  3. Run reconciliation and expect **zero missing objects**.
  4. Verify the SHA-256 of a random sample against `document_versions.sha256`.
- RPO and RTO targets are not defined in the sources (Q-25).

## 12. Original-evidence preservation summary

| Threat | Control |
|---|---|
| A new version overwrites the original | New key per version; version 1 never changes; unique key constraint |
| An application bug or compromise deletes or overwrites an object | No delete permission on evidence; Object Lock retention (GOVERNANCE); bucket versioning; reads pinned to object version ID |
| Metadata changed to point at different bytes | `document_versions` immutable (trigger + no UPDATE grant); `current_version_id` can only point at versions of the same document (composite FK) |
| Accidental document "deletion" | No delete endpoint (405 + audit); archive only |
| Silent corruption | SHA-256 stored at ingest; V2 verification; backups |
| Privileged operator abuse | Separate ops credentials; governance-bypass deletes only through a documented manual procedure. **Not fully preventable in V1**, which is stated honestly; COMPLIANCE mode or external anchoring are V2 options (Q-18) |
