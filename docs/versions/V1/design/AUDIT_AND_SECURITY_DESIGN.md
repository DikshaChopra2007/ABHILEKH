# ABHILEKH V1 — Audit and Security Design

**Status:** REVISED 2026-12-03 after approval of Q-01–Q-06 — awaiting approval of the revised design.
**Implementation status (2026-12-04):**
- The audit-table protection in §2.6 is **implemented and verified** in the baseline migration (`database/prisma/migrations/`), by tests T-DB-05…11 run as the real `abhilekh_app` role.
- Malware scanning (§7) is **implemented and verified** in the infrastructure (T-SCAN, T-INT). The backend does not exist yet.
- Results: INFRASTRUCTURE_VERIFICATION.md.
**Phase 6 (M0, 2026-12-07):** the audit rules of the Phase 6 decisions (Q-15, D-2b, D-6, P-15 and §10 of [PHASE_6_FINAL_DESIGN_PROPOSAL.md](PHASE_6_FINAL_DESIGN_PROPOSAL.md), all approved) are recorded in §2.2, §2.4, §2.6, §2.6a and §2.8 below.
**Honesty statement (PRD §5.3):** V1 audit records are stored in an append-only PostgreSQL table, protected against modification by the application and by ordinary users. **They are not cryptographically tamper-evident or immutable.** A database superuser or operator can alter them. Tamper evidence (hash chaining, external anchoring or WORM export) is planned for V2.

---

## 1. Scope

Requirements: AUD-001…AUD-009, RBAC-008, NFR-SEC-001…006, API-002, API-007, DOC-005, DOC-020, NFR-REL-004, plus PRD §6.1 security NFRs that V1 must lay the foundation for (rate limiting, input validation, monitoring).

## 2. Audit design

### 2.1 Event structure

Each event is one row in `audit_events` (DATABASE_DESIGN §4.17):

| Element | Columns | Notes |
|---|---|---|
| **Actor** | `actor_type`, `actor_user_id`, `actor_subject`, `actor_username`, `session_id` | `ANONYMOUS` for requests with no valid token. `SYSTEM` for scripts and jobs, including the grant-expiry sweep (AD-16) |
| **Action** | `action` | Dotted code from the catalogue in §2.2 |
| **Resource** | `resource_type`, `resource_id`, plus `department_id`, `case_id`, `document_id`, `document_version_id` | Context columns make the trail searchable by case or document |
| **Timestamp** | `occurred_at` | Set by the database clock only (AUD-003) |
| **Outcome** | `outcome`, `reason_code` | `SUCCESS`, `FAILURE` (error after authorization), `DENIED` (authorization or authentication refusal) |
| **Context** | `request_id`, `ip_address`, `user_agent`, `http_method`, `route`, `metadata` | `metadata` is allow-listed per action (§2.5) |

### 2.2 Auditable actions catalogue (AUD-001, AUD-004)

| Area | Action codes | Outcomes recorded |
|---|---|---|
| Authentication (Q-11) | `auth.login` (first sight of a new session), `auth.logout`, `auth.token_rejected`, `auth.access_denied` (unprovisioned, inactive user or ended session) | S / D |
| Users | `user.provision`, `user.provision_retry`, `user.update`, `user.activate`, `user.deactivate`, `user.credential_reset`, `user.idp_sync_failed`, **`user.idp_sync`** (identity re-sync, BL-P5-01, Phase 6), **`user.read` (DENIED only**: a refused user-directory read; approved 2026-12-07, M1–M4 audit) | S / F / D |
| Roles (RBAC-008) | `role.assign`, `role.revoke` | S / D |
| Departments | `department.create`, `department.update`, `department.deactivate`, `department.reactivate`, `department.membership_add`, `department.membership_end`, **`department.read` (DENIED only**: a refused department or member-list read; approved 2026-12-07, M1–M4 audit) | S / D |
| Reference data | `category.create`, `category.update` | S / D |
| Cases | `case.create`, `case.read` (**DENIED only**), `case.update`, `case.status_change`, `case.archive`, `case.reopen` | S / F / D |
| Case assignments (CASE-011) | `case.member_add`, `case.member_role_change`, `case.member_remove`, `case.lead_assign` | S / D |
| Documents | `document.upload`, `document.version_create`, `document.metadata_update`, `document.archive`, `document.restore`, `document.read` (**DENIED only**), `document.delete_attempt` (always DENIED) | S / F / D |
| Document access (AUD-005) | `document.preview`, `document.download` | S / D (fail closed) |
| Sharing (Q-03, approved) | `document.grant_create` (records grantee, document, `expires_at`, reason), `document.grant_revoke` (records revoker and reason; `MEMBER_REMOVED` when caused by member removal), `document.grant_expired` (actor `SYSTEM`, written by the sweep or by grant creation). Access attempts with an expired or revoked grant are audited as `document.preview`/`document.download` DENIED with `reasonCode` `GRANT_EXPIRED` or `GRANT_REVOKED` | S / D |
| Audit | `audit.query`, `audit.read` | S / D |
| Operations | `storage.reconciliation_run`, `system.bootstrap_super_admin` (CLI only, D-7; DENIED with `SUPER_ADMIN_EXISTS` when refused), `system.seed_reference_data` | S / F / D |

**Not audited, by design** (to keep the trail meaningful): successful list and read calls on case and document **metadata**. They are frequent and low-risk, and the PRD and SCOPE list document access, not metadata reads. This is a decision for the product owner to confirm (part of Q-11). Denied reads **are** audited.

### 2.3 Authentication events (Q-11)

Keycloak performs login, so the backend cannot observe password or OTP failures. The design:

1. **Login success:** the backend records `auth.login` the first time it sees a token with a new `sid` (insert into `auth_sessions`, `ON CONFLICT DO NOTHING`; an audit row is written only if a row was actually inserted). A small in-process LRU of known `sid`s avoids a DB write on every request.
2. **Logout:** `POST /auth/logout` records `auth.logout` and ends the session (AUTHORIZATION_DESIGN §3). Session expiry without an explicit logout is not observable in V1 and is not recorded.
3. **Failed logins and lockouts** stay in **Keycloak's event store** (login events enabled, 90-day expiry [ASSUMPTION]), where Keycloak administrators can review them. Pulling them into `audit_events` is deferred to [FUTURE V2 security monitoring]. This is how "login and logout events **where available**" (SCOPE Module 6) is met honestly.

### 2.4 Authentication and authorization failure logging (AUD-006)

| Failure | Where recorded | Flood protection |
|---|---|---|
| Missing, invalid or expired token (401) | App log (always) + `audit_events` `auth.token_rejected` | At most **1 audit row per source IP per reason per minute**, with an aggregated `count` in metadata (in-memory window). App-log lines are also rate-limited |
| Unprovisioned or inactive user, ended session | `auth.access_denied` DENIED | Same as above, keyed by subject |
| Permission or policy denial (403/404/409) | The attempted action with outcome DENIED + `reason_code` (e.g. `NOT_CASE_MEMBER`, `ROLE_NOT_HELD`, `CASE_READ_ONLY`, `SELF_MODIFICATION_FORBIDDEN`; Phase 6: `ROLE_NOT_GRANTABLE`, `TARGET_IS_ADMINISTRATOR`, `CROSS_DEPARTMENT_USER`, `LAST_SUPER_ADMIN`, `NOT_ACTIVE`, `USER_NOT_ACTIVE`, `DEPARTMENT_INACTIVE`) | Not sampled: these come from authenticated users and matter most. **Accepted risk (R-4, approved 2026-12-07):** until request rate limiting arrives in Phase 10 (BL-P5-04), a signed-in user can generate many DENIED rows; each names the user |
| Validation failure on a mutating request | Recorded only for uploads (`FAILURE` + reason). Ordinary 400s are application-log only | — |

### 2.5 Sensitive-data handling (AUD-009)

- **Never recorded** (in audit metadata or application logs):
  - access, refresh or ID tokens; `Authorization` and `Cookie` headers
  - passwords, OTPs, client secrets, object-store access keys
  - document bytes or extracted text
  - full request bodies; query strings of content URLs
- **Metadata allow-list per action** (enforced by `MetadataSanitizer`), for example:
  - `case.update` → `{changedFields: [...], before: {...}, after: {...}}`, limited to case metadata fields; description values truncated to 200 characters
  - `document.upload` → `{versionNumber, sha256, sizeBytes, detectedMimeType, extension, categoryCode, duplicateOf?}`. The original filename **is** recorded (it is document metadata, not content)
  - `audit.query` → the filter values
- String values truncated (≤ 500 characters), keys outside the allow-list dropped, total ≤ 8 KiB (DB CHECK).
- IP addresses and user agents are personal data. Visible only to auditors through `/audit-events`. The case-lead access-history view omits them.

### 2.6 Protection of audit records (AUD-007, AUD-008)

| Layer | Control |
|---|---|
| API | No endpoint creates, updates or deletes audit events. Only `GET` with `audit:read`. **Q-15 (approved 2026-12-06): only users holding the platform-level `AUDITOR` role read audit records; Super Admins and Department Admins get no audit-reading permission through their roles.** Auditors get no general department or user directory access; information inside an authorized audit record may be shown with it (D-2b). The audit API is Phase 9; Phase 6 defines the role and `audit:read` only |
| Application role | `abhilekh_app` has `SELECT` and a column-level `INSERT` on `audit_events` (every column except `id`, which is `GENERATED ALWAYS`). No `UPDATE`, `DELETE`, `TRUNCATE`, `REFERENCES` or `TRIGGER`, and no access to the identity sequence. **Verified:** each of these, plus DROP, ALTER, DISABLE TRIGGER, CREATE, `SET ROLE` and `session_replication_role`, is refused with SQLSTATE 42501/428C9 (T-DB-07). `abhilekh_app` cannot connect to any other database (T-DB-10) |
| Event time | Trigger `audit_events_set_occurred_at` (`BEFORE INSERT`) overwrites `occurred_at` with the database clock, so a client-supplied time is never stored (T-DB-07b). It replaces the earlier "no INSERT on `occurred_at`" grant, which is incompatible with Prisma 7 (DATABASE_DESIGN §4.17) |
| Trigger | `audit_events_append_only`: `BEFORE UPDATE OR DELETE ON audit_events` → `RAISE EXCEPTION`. Also active for the owner role, unless the trigger is explicitly disabled. **Verified for the owner** (T-DB-09). Note: the dev PostgreSQL logs DDL only if `log_statement=ddl`, which is a production setting (INFRASTRUCTURE_DESIGN §3) |
| Statement-level | `audit_events_no_truncate`: `BEFORE TRUNCATE` trigger raising an exception (verified, T-DB-09) |
| Separation | Migrations run as `abhilekh_owner`. Superuser credentials are not available to the application |
| Read audit | Every audit query is itself audited |
| Retention | Indefinite in V1. No purge path exists in the application |

### 2.6a Internal audit read for identity re-sync (Q-15 clarification, approved 2026-12-07)

BL-P5-01 (identity re-sync, Phase 6) **may read audit records internally** to find users whose Keycloak state may be out of step (for example after `user.idp_sync_failed`). It is a service-level query inside the module that owns identity sync: no route, no `audit:read` check, and no audit content returned to any caller beyond the list of affected users the function needs. **It grants no user, Super Admin or Department Admin permission to read audit records.**

### 2.7 Audit writing semantics

- **Mutations:** the audit row is in the same transaction as the change. A failed audit insert rolls back the change.
- **Document content access:** the audit row is committed **before** the first byte is sent. If it fails → 503, no content (fail closed).
- **Denials and failures:** written outside the failed transaction. If writing the denial audit itself fails, the denial is still returned and an `error` log is emitted.
- **Ordering:** `id` is monotonic per insert. `occurred_at` comes from the DB clock. Hosts must be NTP-synchronized (§12).

### 2.8 Phase 6 administrative audit rules (P-15 and proposal §10, approved 2026-12-07)

- Every administrative change writes its audit row **in the same transaction** (`AuditService.record(tx)`); every administrative denial is written with outcome `DENIED` and a `reason_code` (`recordOutsideTransaction`), under the attempted action.
- `department_id` is filled whenever a department is involved.
- Metadata is allow-listed per action; values are never free-form objects and never secrets. The per-action allow-lists are in the proposal §10 table, which was amended on 2026-12-08 to match the implemented `METADATA_ALLOW_LIST` (finding B-2). The code list is authoritative. **Department description changes (approved 2026-12-08):** `department.update` records `descriptionBefore` and `descriptionAfter` whenever the request contains `description`. Both values are kept **complete, up to 2000 characters** (the API maximum). This is the single exception to the 500-character limit on audit metadata strings, scoped to these two keys of this one action (`LONG_STRING_LIMITS` in `audit.service.ts`); a longer value is refused, never cut. **Characters are Unicode code points** throughout (2026-12-08 Unicode fix): the 2000-character exception and the 500-character limit count code points, as the API validator and PostgreSQL `VARCHAR` do, not JavaScript UTF-16 units (an emoji is one character, not two), and a value cut to 500 is cut between code points, never inside a surrogate pair (a lone surrogate is invalid in `jsonb`). The database limit on audit metadata is 32768 bytes (raised from 8192 by migration `20261208000000_audit_metadata_size_limit`, approved 2026-12-08).
- **Membership history (D-6):** membership and department-role changes also write rows to the append-only `department_membership_history` table in the same transaction (DATABASE_DESIGN §4.5a). The history table complements the audit trail; it doesn't replace it. Like `audit_events`, it is **append-only by grants and triggers, not cryptographically immutable** (AD-09).
- **Refusals for `PENDING_PROVISIONING` users** (R-11a, D-21): every administrative addition, end, revoke or deactivation refused with 409 `NOT_ACTIVE` is audited DENIED under the attempted action.
- **Provisioning retry (D-12b):** a username or email mismatch is audited, and the user stays `PENDING_PROVISIONING`.
- **Initial Super Admin (D-7):** created by the CLI bootstrap and audited `system.bootstrap_super_admin`. It signs in with a password only until the separate MFA milestone SEC-MFA (D-9) is implemented. This is a recorded limitation.

## 3. Secret management (NFR-SEC-003)

| Secret | Holder | Source |
|---|---|---|
| DB `abhilekh_app` password | backend | Env / Docker secret |
| DB `abhilekh_owner` password | migration job only | Env of the migration command; not in the runtime container |
| Keycloak DB password, Keycloak admin bootstrap password | keycloak | Env / Docker secret; the bootstrap admin is replaced by a named admin after setup |
| `abhilekh-web` client secret | frontend BFF | Env / secret |
| `abhilekh-backend-admin` client secret | backend | Env / secret |
| Object-store `abhilekh-app` access keys | backend | Env / secret |
| Object-store root/admin, ops and backup keys | init container, operators | Not in the backend environment |
| Cursor HMAC key | backend | Env / secret (≥ 32 random bytes) |

Rules:

- Never committed. `.gitignore` covers `.env*` except `.env.example`.
- `.env.example` holds placeholders such as `CHANGE_ME`.
- Startup refuses known placeholder values when `NODE_ENV=production`.
- Rotation procedure documented in INFRASTRUCTURE_DESIGN §8.
- A secret-scanning check (e.g. `gitleaks`) runs in CI [proposal].

## 4. TLS (NFR-SEC-001)

- **Production:** HTTPS only at the reverse proxy (TLS 1.2+, preferably 1.3), with HSTS (`max-age` ≥ 6 months, after verification). Internal hops (backend → PostgreSQL, the object store and Keycloak) use TLS when they cross a host boundary. On a single host with an isolated Docker network, internal TLS is recommended but may be waived by documented decision (Q-26).
- Keycloak runs in production mode with `hostname` configured and HTTPS. The issuer URL in tokens must be the public HTTPS URL.
- **Development:** plain HTTP on `localhost` only, never exposed to other machines (ports bound to 127.0.0.1).

## 5. Encryption at rest (NFR-SEC-002)

**Q-05 decided (2026-12-03):** Option C in production (volume-level encryption of every volume holding PostgreSQL data, object-store data, the Docker data root and backups), Option A in development (object-store server-side encryption with a development-only static key where the provider supports it; synthetic data only), Option B (centralized key management) planned for V2. PostgreSQL has no built-in transparent data encryption, so database encryption at rest is provided at the volume level. Backups are encrypted separately.

The limitations of volume-level encryption are listed precisely in DOCUMENT_STORAGE_DESIGN §10: it protects against loss or theft of disks and snapshots only, not against anyone or anything that can read the mounted filesystem (a compromised host, root user, the database or object-store process, or the application credential). V1 has **no centralized production key management**. The only approved claim wording is: "Stored documents and database files are encrypted at rest at the volume level in production. Centralized key management is planned for V2."

## 6. Input validation (API-002)

- DTO validation with whitelist and reject-unknown (BACKEND_DESIGN §5). Lengths aligned with the DB constraints, so violations become 400s, not DB errors.
- UUIDs validated at the route.
- Enums validated. Sort and filter fields allow-listed.
- No raw SQL built from strings: tagged-template raw queries only, enforced by lint.
- The JSON body limit is 100 KiB for non-upload routes.
- Free text is stored as given (no HTML sanitization at the API). The frontend must escape output. React does this by default; using `dangerouslySetInnerHTML` is forbidden in the frontend phase.

## 7. File upload security (DOC-005, DOC-020)

| Threat | Control |
|---|---|
| Disguised executables or HTML | Allow-list + magic bytes + structural checks + stored detected type; no inline rendering except PDF/JPEG/PNG; `nosniff` |
| Polyglot / script-bearing PDF | Served with `CSP: sandbox`; the frontend uses PDF.js with scripting disabled |
| Macro malware (DOC, renamed DOCM) | `vbaProject.bin` rejection for DOCX (format rule, Q-07). DOC always served as an attachment. ClamAV (Q-08): macro documents that scan clean are **kept, flagged and never previewed**, and are not treated as malware. Any malware signature rejects them (DOCUMENT_STORAGE_DESIGN §3.1) |
| Zip bomb | Without scanning: central-directory ratio and entry-count limits. **With scanning:** member sizes are *measured* under a hard inflate cap, because ClamAV 1.4.7 silently skips oversized members and header sizes can be forged (INFRASTRUCTURE_VERIFICATION §3.3) |
| Files that cannot be fully scanned | Encrypted content, scan-limit hits, timeouts and the clamd size limit are all rejected as `SCAN_INCOMPLETE`, never treated as clean |
| Stale virus definitions | Warn above `SCAN_DEFS_WARN_HOURS` (24 h); reject uploads, failing closed, above `SCAN_DEFS_REJECT_HOURS` (72 h) |
| Path traversal and key injection | UUID-only keys; the filename is display metadata only |
| Header injection via filename | CR/LF and quotes stripped; RFC 5987 encoding |
| Oversized or slow uploads (DoS) | Size cap, streaming counter, per-user and global upload concurrency limits, request timeout, rate limit |
| Malware distribution | `SCAN_MODE=required` in CI, staging and production (Q-08, approved) → fail closed when clamd is unreachable, errors or is killed mid-scan (verified T-SCAN-12/15/17, T-INT-08). `SCAN_MODE=disabled` exists only for local development and records `NOT_SCANNED`, never "clean". **ClamAV cannot guarantee detection.** It is a mitigation, not a guarantee |

## 8. Secure error handling (API-007)

- One Problem Details format. Unknown errors → generic 500 with `requestId` only.
- Prisma, S3 and Keycloak errors are mapped and never passed through (no SQL text, constraint names, bucket names or URLs in responses).
- 404 for inaccessible resources, so their existence is not leaked.
- Swagger and stack traces are disabled in production.

## 9. Rate limiting

In-memory `@nestjs/throttler` (single instance, AD-11) [ASSUMPTION: values to be tuned in Phase 10]:

| Bucket | Limit |
|---|---|
| Default, per authenticated user | 300 requests / minute |
| Unauthenticated, per IP | 60 requests / minute |
| Uploads, per user | 30 / hour, plus at most 2 concurrent |
| Content downloads, per user | 120 / minute |
| Admin mutations, per user | 60 / minute |
| `/audit-events`, per user | 60 / minute |

Trusted proxy configuration (`trust proxy` hops) is set so the client IP comes from the reverse proxy only. Keycloak brute-force protection covers the login endpoint.

## 10. Security testing (summary — detail in TESTING_STRATEGY §8)

- Negative authorization tests for every endpoint (IDOR, cross-department, cross-case, role-escalation, self-modification).
- Token tests: wrong `iss`, `aud`, `alg`, `typ`; expired; `none` algorithm; foreign key; ID token used as access token.
- Upload tests: spoofed extension, spoofed MIME, oversized file, zip bomb, DOCM renamed to DOCX, EICAR test file (scanner).
- Audit tests: required events exist, and the app role cannot UPDATE, DELETE or TRUNCATE.
- Dependency audit (`npm audit` / OSV) and secret scanning in CI. OWASP ZAP baseline against staging before release [proposal].

## 11. Backup and recovery

See DOCUMENT_STORAGE_DESIGN §11 and INFRASTRUCTURE_DESIGN §9. Backups contain sensitive data. They are encrypted, access-restricted, and restore tests are themselves recorded.

## 12. Monitoring requirements (V1 baseline)

| Signal | Source | V1 mechanism |
|---|---|---|
| Liveness and readiness | `/health/*` | Docker health checks; uptime check in production |
| Error rates, latency | pino JSON logs | Log aggregation per deployment choice. Prometheus/Grafana/OpenTelemetry are **not** added in V1 (PRD §7 lists them; introduce when required) |
| Security signals | Audit DENIED events; `auth.token_rejected` counts; Keycloak login-failure events | Documented audit queries an auditor runs (e.g. denials per user per day). Automated alerting is [FUTURE V2] |
| Integrity signals | Reconciliation report (orphans, **missing objects = critical**) | Operator runbook |
| Dependency health | DB connection errors, S3 errors, JWKS refresh failures, ClamAV failures | Error-level log events with stable `event` names |
| Clock | NTP on hosts | Required for token validation and audit timestamps |
