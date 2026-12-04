# Object-store conformance suite (Q-06, T-STORE)

A disposable evaluation harness that checks whether an S3-compatible provider
meets ABHILEKH's evidence-storage requirements
(`docs/versions/V1/design/DOCUMENT_STORAGE_DESIGN.md`). It uses synthetic
random data only, its own Compose projects, and loopback ports. It never
touches the main `abhilekh` stack.

| Provider  | Compose file           | S3 endpoint            | Restore target         |
|-----------|------------------------|------------------------|------------------------|
| SeaweedFS | `compose/seaweedfs.yml`| `127.0.0.1:19000`      | `127.0.0.1:19001`      |
| RustFS    | `compose/rustfs.yml`   | `127.0.0.1:19100`      | `127.0.0.1:19101`      |

## Run

```powershell
npm ci
npm run gen-env          # creates git-ignored .env.eval with random evaluation-only keys
docker compose -f compose/seaweedfs.yml --env-file .env.eval up -d seaweedfs
$env:PROVIDER = "seaweedfs"
npm run run-all -- 3     # setup + all tests, 3 times, with memory sampling
```

Each run creates fresh buckets. Objects under GOVERNANCE retention cannot be
removed without the bypass permission, so runs never reuse buckets.

## What is tested

| ID | Test |
|----|------|
| T-STORE-01 | Basic put/get/head/delete; versioning is enabled on the evidence bucket |
| T-STORE-02 | 200 MiB multipart round trip (SHA-256); list parts; abort; 100 MiB multipart into the locked bucket |
| T-STORE-03 | Promotion by CopyObject from staging to evidence; ranged GET by VersionId |
| T-STORE-04 | Overwrite keeps the original version byte-identical; a delete marker does not destroy the locked version |
| T-STORE-05 | Bucket default GOVERNANCE retention (1 day) is applied to new versions |
| T-STORE-06 | Bypass matrix: only an identity holding `s3:BypassGovernanceRetention` *and* sending the header can delete a locked version |
| T-STORE-07 | The app identity is denied delete, list, retention, lock, lifecycle and policy changes on evidence |
| T-STORE-08 | Least privilege across identities and buckets (allow-only policies prove deny-by-default) |
| T-STORE-09 | Staging lifecycle (expire 1 day, abort multipart uploads after 1 day) is stored. Expiry itself is not observable in a short run |
| T-STORE-10 | Backup with the read-only identity; restore into an empty instance; SHA-256 manifest matches |
| T-STORE-11 | Wrong SHA-256 / Content-MD5 checksums are rejected and nothing is stored |
| T-STORE-12 | Graceful restart and SIGKILL: every version is still readable and intact |
| T-STORE-13 | Unsigned (anonymous) requests are denied |
| T-STORE-14 | Object Lock and permissions are still enforced after restart and kill |
| T-STORE-15 | Kill during a multipart upload: no partial object; the upload can be aborted or retried |
| T-STORE-16 | The whole suite three times (`run-all`) |

The outputs go to `.runtime/` (git-ignored):

- `*-observations.jsonl`: exact provider answers, with no secrets or content.
- `*-jest.json`: per-run results.
- `*-summary.json`: the run summary and memory figures.
- `*-restore-manifest.json`: the restore manifests.

## Cleanup (only after the evaluation has been reviewed)

```powershell
docker compose -f compose/seaweedfs.yml --profile restore down --volumes
docker compose -f compose/rustfs.yml --profile restore down --volumes
```
