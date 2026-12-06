# ABHILEKH — Third-Party Licence Record

**Purpose:** Records every third-party component the V1 infrastructure uses, with exact versions, licences and how ABHILEKH uses each one (Q-34). Update this file whenever a pinned version changes.
**Last updated:** 2026-12-04
**Legal review:** items marked **⚖ LEGAL REVIEW** must be reviewed before any release or distribution. This record is an engineering inventory, **not legal advice**.

## 1. Container images (run as separate processes)

| Component | Exact version (tag @ digest) | Licence | Use | Modified? |
|---|---|---|---|---|
| PostgreSQL | `postgres:17.12-alpine@sha256:f9cf3e1f0066f0eb0c48707d864f0ac5941e9ff454a072077d97a4d278d07d73` | PostgreSQL License (permissive). Image also contains Alpine packages under their own licences | Database server | No |
| Keycloak | `quay.io/keycloak/keycloak:26.8.2@sha256:7e66a96e4739239070aeaf72e4c5decf0f7f682cfc725b9f7ea2b336eaba38b3` | Apache-2.0 | Identity provider | No (realm configuration only) |
| ClamAV | `clamav/clamav:1.4.7@sha256:55e069d518bf0306ed598f1b8a3c686ec48dfa58361af2515ecc95df1ae0e9a8` | **GPL-2.0** (ClamAV). Bundled components under LGPL-2.1, YARA (BSD-3), bzip2, curl, file, getopt, LLVM, LZMA, PCRE, regex, **UnRAR**, zlib licences | Malware scanning daemon, reached over TCP (clamd protocol) | No |
| SeaweedFS (provisional, Q-06 pending) | `chrislusf/seaweedfs:4.56@sha256:01e431db4f26c46be5c9a038e52931e7a067066b4d1fa3cbf08f720481f8466d` | Apache-2.0 (image label `org.opencontainers.image.licenses`) | S3-compatible object store | No |
| RustFS (evaluation only) | `rustfs/rustfs:1.0.7@sha256:69bd3c4d8d79b74723bfd68c9fbd9085155d4d4b44a5a136d87502f3075cc68c` | Apache-2.0 (image label) | Evaluated, not used in the stack | No |

## 2. ClamAV (Q-08, Q-34)

**How ABHILEKH uses ClamAV:**

- The official, **unmodified** image runs as a **separate container**.
- The backend talks to `clamd` over a TCP socket using clamd's documented text protocol (`zINSTREAM`, `zVERSION`, `zPING`).
- No ClamAV code, library (`libclamav`) or header is linked, imported, copied or bundled into ABHILEKH code. The scanning client (`tools/scan-conformance/src/clamd.js`) is original code that implements the wire protocol.

**Licence notices preserved:**

- The official image ships **no licence files**. The licence texts of the exact source release (tag `clamav-1.4.7`) are therefore kept in this repository under [`third_party/licenses/clamav-1.4.7/`](third_party/licenses/clamav-1.4.7/):
  - `COPYING.txt` (GPL-2.0);
  - `COPYING.LGPL`, `COPYING.YARA`, `COPYING.bzip2`, `COPYING.curl`, `COPYING.file`, `COPYING.getopt`, `COPYING.llvm`, `COPYING.lzma`, `COPYING.pcre`, `COPYING.regex`, `COPYING.unrar`, `COPYING.zlib`.
- They were taken verbatim from `https://github.com/Cisco-Talos/clamav/tree/clamav-1.4.7`, where the corresponding source code is available.

**⚖ LEGAL REVIEW — required before release or distribution.** Do **not** assume that container separation resolves every GPL obligation:

1. **Distribution of the image.** If ABHILEKH ever ships or hands over the ClamAV image, an image export, a VM or an appliance containing it (for example, an on-premises delivery), that counts as *distribution*. GPL-2.0 §3 then applies: the licence must be provided and the complete corresponding source made available (or a written offer given) for every GPL/LGPL component in the image. This also covers the Alpine base packages. Pulling the public image at deployment time from Docker Hub is a different situation, and legal should confirm which model applies.
2. **"Separate program" analysis.** Our position is that communicating with `clamd` over a socket, using its documented protocol, creates no derivative work. Legal should confirm this for the delivery model, including any future custom image built `FROM clamav/clamav`.
3. **Virus-definition (signature database) terms.**
   - The signature files (`main.cvd`, `daily.cvd`/`daily.cld`, `bytecode.cvd`) are published by Cisco Talos and fetched from `database.clamav.net` by `freshclam`. They are a separate work from the engine, with their own terms of use.
   - Those terms cover the official mirror's acceptable use and rate limits; the dev configuration checks 12 times a day.
   - **Redistribution of the signature files** needs review. The official image already embeds a signature snapshot; shipping that image, or a mirror, redistributes the signatures.
   - Large or commercial deployments may need a private mirror.
   - Review the current terms on the ClamAV website before release.
4. **UnRAR licence** (`COPYING.unrar`): permits use for decompression only, and restricts use of the code to re-create the RAR compression algorithm. ABHILEKH only runs the unmodified daemon. Legal should confirm that this is acceptable.

## 3. Node.js packages (exact versions; installed only in the tools, database and storage packages)

| Package | Version | Licence | Where |
|---|---|---|---|
| prisma | 7.10.1 | Apache-2.0 | `database/` (dev) |
| @prisma/client | 7.10.1 | Apache-2.0 | `database/` |
| @prisma/adapter-pg | 7.10.1 | Apache-2.0 | `database/` |
| pg | 8.23.1 | MIT | `database/`, `tools/infra-check/` |
| @types/pg | 8.23.1 | MIT | `database/` (dev) |
| tsx | 4.23.15 | MIT | `database/`, `storage/` (dev) |
| typescript | 5.9.3 | Apache-2.0 | `database/`, `storage/` (dev) |
| @types/node | 24.19.4 | MIT | `database/`, `storage/` (dev) |
| @aws-sdk/client-s3 | 3.1184.0 | Apache-2.0 | `storage/`, `tools/storage-conformance/`, `tools/infra-check/` |
| @aws-sdk/lib-storage | 3.1184.0 | Apache-2.0 | `storage/`, `tools/storage-conformance/` |
| @smithy/signature-v4 | 5.7.5 | Apache-2.0 | `tools/storage-conformance/` |
| @aws-crypto/sha256-js | 5.2.0 | Apache-2.0 | `tools/storage-conformance/` |
| jest | 30.5.2 | MIT | `tools/storage-conformance/` (dev) |
| @nestjs/common, @nestjs/core, @nestjs/platform-express | 11.2.12 | MIT | `backend/` |
| @nestjs/swagger | 11.4.8 | MIT (bundles swagger-ui-dist 5.34.1, Apache-2.0) | `backend/` |
| @nestjs/testing | 11.2.12 | MIT | `backend/` (dev) |
| express (via platform-express) | 5.2.1 | MIT | `backend/` |
| nestjs-pino | 5.3.2 | MIT | `backend/` |
| pino | 10.4.0 | MIT | `backend/` |
| pino-http | 11.0.0 | MIT | `backend/` |
| zod | 4.6.7 | MIT | `backend/` |
| jose | 6.2.19 | MIT | `backend/` (access-token verification, JWKS; Phase 5). No dependencies of its own |
| class-validator | 0.15.1 | MIT | `backend/` |
| class-transformer | 0.5.1 | MIT | `backend/` |
| reflect-metadata | 0.2.2 | Apache-2.0 | `backend/` |
| rxjs | 7.8.2 | Apache-2.0 | `backend/` |
| @types/express | 5.0.6 | MIT | `backend/` (dev) |
| typescript, @types/node | 5.9.3, 24.19.4 | Apache-2.0, MIT | `backend/` (dev) |

- Transitive dependencies are pinned by each package's `package-lock.json`.
- `tools/scan-conformance/` has **no** third-party dependencies.
- `backend/` transitive licences (checked 2026-12-05 from the installed `package.json` files):
  - MIT, Apache-2.0, ISC, BSD-2/3-Clause, 0BSD, Unlicense and BlueOak-1.0.0 (`graceful-fs`);
  - **PSF-2.0** (`argparse` 3.0.4, via `@nestjs/swagger` → `js-yaml`; permissive);
  - **EPL-2.0** (`elkjs` 0.11.1). It is pulled in through `@prisma/client` 7.10.1, which declares `prisma` (the CLI) as a **peer dependency**; npm installs peers automatically, and the CLI depends on `@prisma/studio-core` 0.33.0 (the Prisma Studio GUI) → `elkjs`. So it is installed even with `--omit=dev`. It is **not loaded at runtime**: no file in `@prisma/client`, `@prisma/adapter-pg`, `database/dist` or `backend/dist` references it, and a booted backend has no `elkjs`, `studio-core` or Prisma CLI module in its module cache (checked 2026-12-05). It is kept: removing it would mean fighting npm's peer resolution for no runtime gain. ⚖ Include it in the release licence report, and check whether the production image can exclude Prisma Studio.
  - `npm audit --omit=dev`: 0 vulnerabilities.
- A full transitive licence report (for example `npx license-checker --production`) is to be generated in CI before release [proposal].

## 4. Licence policy reminders

- No AGPL-licensed component is used. Any AGPL component needs product-owner and legal approval first (INFRASTRUCTURE_DESIGN §2).
- The unmaintained MinIO community image must not be used (product-owner decision).
