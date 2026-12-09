 # ABHILEKH V1 — REST API Design

**Status:** PROPOSED (revised 2026-12-03 for the approved Q-01…Q-04 decisions) — awaiting approval of the revision. Permission names refer to AUTHORIZATION_DESIGN §6–§7. The OpenAPI document generated during implementation must match this contract (API-006).
**Phase 6 (M0, 2026-12-07):** §1, §3, §4, §5, §6, §14 and §15 are updated to the Phase 6 decisions approved on 2026-12-06 and 2026-12-07 ([PHASE_6_FINAL_DESIGN_PROPOSAL.md](PHASE_6_FINAL_DESIGN_PROPOSAL.md) §0–§0e, §9) and the approved implementation plan (C13-12). Where a Phase 6 route below differs from earlier text, the Phase 6 text governs. Error-code names marked *(proposed name)* are fixed in the milestone report that implements them.

---

## 1. Conventions

### 1.1 Base and versioning

- Base path: `/api/v1`. URI versioning. Breaking changes → `/api/v2`. Additive changes (new optional fields, new endpoints) stay in v1.
- JSON uses `camelCase`. IDs are UUID strings. Timestamps are ISO-8601 UTC (`2026-12-03T10:15:30.123Z`).
- `Content-Type: application/json` for every request except uploads (`multipart/form-data`).

### 1.2 Authentication

Every endpoint requires `Authorization: Bearer <access token>` unless it is marked **Public**. There are exactly two Public endpoints: `/health/live` and `/health/ready`.
Common errors on every authenticated endpoint:

- 401 `AUTH_TOKEN_MISSING` / `AUTH_TOKEN_INVALID` / `AUTH_TOKEN_EXPIRED`. **A token without a `sid` claim → 401 `AUTH_TOKEN_INVALID`** (D-12a, approved 2026-12-07; Phase 6 milestone M3)
- 403 `USER_NOT_PROVISIONED` / `USER_NOT_ACTIVE` / `SESSION_ENDED` / `PERMISSION_DENIED`
- 429 `RATE_LIMITED`
- 500 `INTERNAL_ERROR`
- 503 `DEPENDENCY_UNAVAILABLE`

These are not repeated per endpoint below.

### 1.3 Pagination, filtering, sorting

- **Offset pagination** (users, departments, cases, documents, members): `?limit=20&offset=0`. Limit 1–100, default 20. Offset ≤ 10 000.
  Response: `{ "data": [...], "page": { "limit": 20, "offset": 0, "total": 137 } }`. `total` counts only rows the actor may see.
  - **Route-specific exception:** `GET /cases/{caseId}/eligible-members` allows at most **20** rows per page and requires a search term `q` (approved 2026-12-08, F-5). The exact contract is in §8 (Phase 7 M3 note). Every other offset-paginated route keeps the general limit of 1–100.
- **Cursor pagination** (audit events, case history): `?limit=50&cursor=<opaque>`.
  Response: `{ "data": [...], "page": { "limit": 50, "nextCursor": "..." | null } }`. The cursor is an opaque, HMAC-signed encoding of the last `id`, so it cannot be tampered with.
- **Sorting:** `?sort=-createdAt,title` (`-` means descending). Each endpoint lists its allowed fields; anything else → 400 `INVALID_SORT`. A unique tiebreaker (`id`) is always appended.
- **Filtering:** explicit query parameters per endpoint. Unknown query parameters → 400 (`forbidNonWhitelisted`).
- **Text search:** `q`, 2–100 characters. Substring match on the listed fields only (metadata, never file contents: content search is V3).

### 1.4 Concurrency

- Mutable resources return `ETag: "<rowVersion>"` and include `rowVersion` in the body.
- `PATCH` requires `If-Match: "<rowVersion>"`. Missing → 428 `PRECONDITION_REQUIRED`. Stale → 412 `PRECONDITION_FAILED`.
- State-transition `POST`s take `expectedStatus` in the body where noted. Mismatch → 409.

### 1.5 Error format (RFC 9457 Problem Details) — API-003, API-007

```json
{
  "type": "https://abhilekh.example/problems/validation-error",
  "title": "Validation failed",
  "status": 400,
  "code": "VALIDATION_FAILED",
  "detail": "One or more fields are invalid.",
  "requestId": "8f1c2c9e-0b7a-4c55-9b55-3c1f7c2b9a10",
  "errors": [ { "field": "title", "code": "MAX_LENGTH", "message": "must be at most 300 characters" } ]
}
```

`detail` never contains SQL, stack traces, storage keys, bucket names, internal hostnames or another user's data. `type` URIs are stable identifiers. The `abhilekh.example` host is a placeholder, chosen at implementation time.

| Status | Used for |
|---|---|
| 400 | Malformed input, invalid UUID, unknown parameter |
| 401 | Authentication failure |
| 403 | Authenticated but not permitted on a visible resource |
| 404 | Resource does not exist **or is not visible to the actor** |
| 405 | Method deliberately not supported (document deletion) |
| 409 | State conflict (read-only case, duplicate active membership, version conflict, last super admin, **inactive department `DEPARTMENT_INACTIVE` (everywhere, D-17)**, target user not in the required status `USER_NOT_ACTIVE` / `NOT_ACTIVE`) |
| 412 / 428 | Optimistic concurrency |
| 413 | Upload too large |
| 415 | Unsupported or mismatched file type |
| 422 | Semantically invalid reference (inactive category, ineligible user, not a member) |
| 429 | Rate or concurrency limit |
| 503 | Dependency unavailable (DB, storage, scanner, IdP) |

- **UUIDs in any letter case (security remediation F-1/F-2/F-3, 2026-12-08):** an id in a path, query or body may be written in upper, lower or mixed case. The server treats every spelling as the same id: it is put in lowercase form at the edge (route pipe, request DTOs, permission guard) before any decision. So rule 1 (`SELF_MODIFICATION_FORBIDDEN`), repeat detection and department checks cannot be bypassed or confused by letter case. Ids are always returned and stored in lowercase. A malformed id is still a 400. See `PHASE_7_M3_SECURITY_REMEDIATION_REPORT.md`.

### 1.6 Response hardening

All responses send `Cache-Control: no-store`, `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`. No storage URLs, bucket names, object keys, object-store credentials or presigned URLs are ever returned. The `storage*` columns are internal.

---

## 2. Health

| Method | Route | Auth | Purpose | Response |
|---|---|---|---|---|
| GET | `/health/live` | Public | Process is alive | 200 `{ "status": "ok" }` |
| GET | `/health/ready` | Public (minimal output) | DB, object store, JWKS (and ClamAV if enabled) reachable | 200 `{ "status": "ok" }` / 503 `{ "status": "unavailable" }`. Per-dependency detail only in logs |

## 3. Current user and session

### GET `/me`

- **Purpose:** profile, roles and effective capabilities, so the UI can adapt. **Not** a security control.
- **Permission:** any authenticated ACTIVE user (`self:read`).
- **Response 200:**

```json
{ "id": "uuid", "username": "io.sharma", "email": "...", "fullName": "...", "designation": "...",
  "primaryDepartment": { "id": "uuid", "code": "CYB", "name": "..." },
  "memberships": [ { "departmentId": "uuid", "code": "CYB", "status": "ACTIVE" } ],
  "roles": [ { "role": "INVESTIGATING_OFFICER", "departmentId": "uuid" } ],
  "capabilities": ["case:create@<deptId>", "user:provision@<deptId>"] }
```

`memberships` lists the caller's ACTIVE memberships (a user may have several, D-4); `primaryDepartment` is a display default only (D-14) and may be null.

### PATCH `/me` (Phase 6, D-20)

- **Purpose:** the caller changes their own primary department (a display preference).
- **Permission:** `self:update-preferences` (every ACTIVE user).
- **Request:** `{ "primaryDepartmentId": "uuid" | null }` only; any other field → 400.
- **200** the `/me` body. **422 `NOT_A_MEMBER`** unless the value is one of the caller's own ACTIVE memberships. Audited `user.update`. Not a self-modification of roles, status or memberships (AUTHORIZATION_DESIGN §6.2 rule 1).

### POST `/auth/logout`

- **Purpose:** record the logout, end the observed session and ask Keycloak to end it (AUTH-005).
- **Permission:** authenticated (`self:logout`). An already-ended session is idempotent.
- **Request:** empty. **Response:** 204.
- **Errors:** 503 if Keycloak is unreachable. The session is still marked ended locally, and the response is still 204 with a `Warning` header.

## 4. Users

Common user response (`UserDto`):
`{ id, username, email, fullName, designation, serviceNumber, status, statusReason, primaryDepartmentId, createdAt, updatedAt, rowVersion, idpSyncPending }`.

*Phase 6 final verification (approved 2026-12-07; tests T-USER-E04, T-ACC-04, B-KC6-01/05):*
- **`idpSyncPending`** is always present, as a boolean, on every user response: list, view and mutations.
  - **Reads:** it is derived from the audit trail (BL-P5-01; no new column). It is `true` when the user's latest `user.idp_sync_failed` row has no later successful `user.idp_sync` row.
  - **Mutations:** it is `true` if this operation could not update Keycloak **or** the derived value is `true`.
  - **Repair:** use `POST /users/{id}/identity-sync`, or the CLI `users sync-idp --user-id <id> | --all`. CLI `users idp-out-of-sync` lists the affected users.
- **`primaryDepartmentId`** (D-18) is shown to a caller with `user:read` everywhere (Super Admin), or when it is one of the caller's administered departments. Otherwise it is `null`, so a Department Admin never learns of a membership outside their departments.

| Method | Route | Purpose | Permission (scope) |
|---|---|---|---|
| GET | `/users` | List users | `user:read` — SA all; DA users with an ACTIVE membership in a department they administer. **AUDITOR: none** (D-2b) |
| POST | `/users` | Provision a user (Workflow A) | `user:provision` in `departmentId` (DA: a **new** user into own department only, D-5), or `user:provision-platform` (SA; no department, platform roles only, D-10) |
| GET | `/users/{userId}` | View user | `user:read` (scoped). A DA sees only the memberships and roles in their own departments (D-18) |
| PATCH | `/users/{userId}` | Update profile fields | `user:update` + P-14 (AUTHORIZATION_DESIGN §6.4); `primaryDepartmentId` additionally needs `user:set-primary-department` (**SA only**, D-20) |
| POST | `/users/{userId}/deactivate` | Deactivate (AUTH-004) | `user:deactivate` (**SA only**, D-8) |
| POST | `/users/{userId}/activate` | Reactivate | `user:activate` (**SA only**, D-8a) |
| POST | `/users/{userId}/provisioning/retry` | Finish a pending provisioning | SA; or a DA under **P-14** + rule 3 |
| POST | `/users/{userId}/credential-reset` | Trigger a Keycloak required-actions email (Q-16), `UPDATE_PASSWORD` only (D-12, BL-P5-12) | `user:update` + P-14 |
| POST | `/users/{userId}/identity-sync` | Re-apply the Keycloak enabled state and email (BL-P5-01, Phase 6) | `user:update` + P-14 |
| GET | `/users/{userId}/role-assignments` | Active and historical role grants (D-18 filtering) | `user:read` |
| POST | `/users/{userId}/role-assignments` | Grant a role | `role:assign-*` according to the role |
| POST | `/users/{userId}/role-assignments/{assignmentId}/revoke` | Revoke a role | same as grant |

**P-14 (approved 2026-12-07):** a DA may update a profile or email, reset credentials, re-sync identity or retry provisioning only when the target has at least one ACTIVE membership and every ACTIVE membership is in a department the DA administers; otherwise SA only, and the DA gets **403 `CROSS_DEPARTMENT_USER`**. A DA never acts on a user holding SA, AUD or DA anywhere (**403 `TARGET_IS_ADMINISTRATOR`**, rule 3).

**`PENDING_PROVISIONING` targets (approved 2026-12-07):** `deactivate`, role grant, role revoke, and the membership add, reinstate and end routes (§6) → **409 `NOT_ACTIVE`**, nothing changed, audited DENIED (D-21 deferred; R-11a). Only `POST /users` itself (provisioning TX1) and the Super Admin bootstrap CLI write memberships or grants for a PENDING user.

**GET `/users`**

- Query: `q` (username, fullName, email), `departmentId`, `status`, `role`, `limit`, `offset`, `sort` ∈ {`username`, `fullName`, `createdAt`}.
- 200: paged `UserDto[]`.
- **`departmentId` filter (D-18, approved 2026-12-07):** a Department Admin may filter only by a department they administer. Any other id, whether it exists or not, gives 404 `DEPARTMENT_NOT_FOUND` and an audited `user.read` DENIED row (`NOT_VISIBLE`). The filter can therefore not be used to learn other departments' memberships. A Super Admin may filter by any department.

**POST `/users`**

- Request:

```json
{ "username": "po.verma", "email": "po.verma@example.test", "fullName": "…", "designation": "Sub-Inspector",
  "serviceNumber": "…", "departmentId": "uuid", "roles": ["POLICE_OFFICER"] }
```

`departmentId` may be omitted **only** by a Super Admin (`user:provision-platform`) when every requested role is a platform role (D-10); the user then has no membership.

- Validation:
  - `username` must match `^[a-z0-9][a-z0-9._-]{2,63}$`.
  - `email` must be a valid email, stored lowercased, ≤ 320 characters.
  - `fullName` 1–200 characters. `designation` ≤ 120. `serviceNumber` ≤ 64.
  - `departmentId`, when given, must be an ACTIVE department.
  - `roles` must be a non-empty subset of the roles the actor may grant (a DA: operational roles only, rule 2).
- 201 `UserDto` (status `ACTIVE`), or 202 `UserDto` (status `PENDING_PROVISIONING`, Keycloak step pending).
- Errors:
  - 409 `USERNAME_TAKEN` / `EMAIL_TAKEN` / `SERVICE_NUMBER_TAKEN`
  - 403 if outside the actor's department, or 403 `ROLE_NOT_GRANTABLE` if a role is not grantable
  - **409 `DEPARTMENT_INACTIVE`** (D-17; was 422)

**PATCH `/users/{userId}`** (`If-Match`)

- Request: any of `fullName`, `designation`, `serviceNumber`, `email`, `primaryDepartmentId`. Email changes are pushed to Keycloak (saga).
- `primaryDepartmentId` is SA-only (D-20); it must be one of the target's ACTIVE memberships, or null. Users change their own through `PATCH /me`.
- 200 `UserDto`.
- Errors: 412/428; 409 `EMAIL_TAKEN`; 422 `NOT_A_MEMBER` (for `primaryDepartmentId`); 403 `PERMISSION_DENIED` (a DA sending `primaryDepartmentId`); 403 `CROSS_DEPARTMENT_USER` (P-14); 403 `TARGET_IS_ADMINISTRATOR` (rule 3); 403 `SELF_MODIFICATION_FORBIDDEN` for status and role fields (those are not in this DTO anyway).

**POST `/users/{userId}/deactivate`**

- Request `{ "reason": "1–500 chars" }`. **Super Admin only** (D-8).
- **Effect (D-15):** in one transaction, ends every ACTIVE membership and revokes every active role assignment (cause `USER_DEACTIVATED`, platform roles included), clears the primary department, ends sessions, writes history and audit rows; then disables the Keycloak account. Nothing is deleted.
- 200 `UserDto` plus `membershipsEnded`, `rolesRevoked`.
- Errors: 403 `SELF_MODIFICATION_FORBIDDEN`; 403 `PERMISSION_DENIED` (not an SA); 409 `LAST_SUPER_ADMIN`; 409 `ALREADY_DEACTIVATED`; **409 `NOT_ACTIVE` for a `PENDING_PROVISIONING` user, unchanged from Phase 5 (D-21 deferred)**.

**POST `/users/{userId}/activate`**

- Request `{ "reason": "…" }`. **Super Admin only** (D-8a). **Status only: no membership, role or primary department is restored** (D-15). 200. 409 `ALREADY_ACTIVE`.

**POST `/users/{userId}/provisioning/retry`**

- Completes a pending provisioning (Phase 5 behaviour). **D-12b (approved 2026-12-07):** an existing Keycloak account is linked only when **both** its username and email match the ABHILEKH user; otherwise the user stays `PENDING_PROVISIONING` and the mismatch is audited. Retry adds no membership or role. Authorization: SA, or a DA under P-14; a platform-only PENDING user → SA only. **Responses:** 200 `UserDto` when the user is now ACTIVE; 202 `UserDto` (`idpSyncPending: true`) when Keycloak is still unavailable and the user stays PENDING; 409 `NOT_PENDING_PROVISIONING` (unaudited) for a user who is not pending.

**POST `/users/{userId}/credential-reset`**

- Sends the Keycloak `UPDATE_PASSWORD` required-actions email (D-12; `CONFIGURE_TOTP` waits for SEC-MFA, D-9). Without SMTP configured: a clear error, *(proposed name)* 503 `CREDENTIAL_EMAIL_UNAVAILABLE`, audited FAILURE.
- *Implemented contract (Phase 6, C-2, approved 2026-12-07; verified against Keycloak 26.8.2 in B-KC6-02):*

  | Outcome | Response | Audit |
  |---|---|---|
  | Email sent | 202 `{ requested: true, actions: ["UPDATE_PASSWORD"] }` | SUCCESS |
  | Keycloak could not send the email (no mail server, or sending failed; Keycloak answers 500 "Failed to send execute actions email") | 503 `CREDENTIAL_EMAIL_UNAVAILABLE` | FAILURE |
  | Keycloak refused the request (400: the account has no email or is disabled there) | 409 `CREDENTIAL_RESET_REJECTED`, with advice to run identity sync | FAILURE |
  | Keycloak unreachable, or any other error | 503 `IDP_UNAVAILABLE` | FAILURE |
  | Target not ACTIVE | 409 `USER_NOT_ACTIVE`, unaudited (a state conflict) | none |

  No configuration flag was added. The 202 success path needs SMTP (Phase 10), so it is **not yet verified against a real mail server**.

**POST `/users/{userId}/identity-sync`** (Phase 6, BL-P5-01)

- Re-applies the user's enabled state and email to Keycloak; idempotent. 200. Audited `user.idp_sync`.
- The CLI equivalents (BL-P5-01, Phase 6) are:
  - `node build/src/cli/users.js idp-out-of-sync` lists the users whose `idpSyncPending` is true;
  - `node build/src/cli/users.js sync-idp --user-id <uuid> | --all` re-syncs them, and exits 1 if any sync failed.
- **State conflicts are not audited (decision 2026-12-07):** these "already in that state" answers write no audit row: `ALREADY_ACTIVE`, `ALREADY_DEACTIVATED`, department `ALREADY_ACTIVE` / `ALREADY_INACTIVE`, `USER_NOT_ACTIVE`, `NOT_PENDING_PROVISIONING`, identity-sync `NOT_ACTIVE` for a user with no Keycloak account yet, and (decision 2026-12-07, second part) `MEMBERSHIP_ALREADY_ACTIVE` and `ROLE_ALREADY_ACTIVE`, and (decision 2026-12-08) `MEMBERSHIP_NOT_ACTIVE` (membership already ended) and `ALREADY_REVOKED` (role already revoked). Policy refusals stay audited DENIED; for example, a PENDING target gives `NOT_ACTIVE` / `NOT_DEACTIVATED`.

**POST `/users/{userId}/role-assignments`**

- Request `{ "role": "PROSECUTOR", "departmentId": "uuid|null" }`.
- Validation: `departmentId` is required for department roles and must be null for platform roles. The target must have an ACTIVE membership in that department, and the department must be ACTIVE.
- Who may grant: SA, AUD → SA only; DA → SA only; IO, PO, FE, PR, CA → SA, or a DA of that department (rule 2).
- 201 `{ id, role, departmentId, grantedAt, grantedBy }`. `grantedBy` comes from the token, never from the body (rule 9).
- Errors: 409 `ROLE_ALREADY_ACTIVE`; 422 `NOT_A_MEMBER`; 403 `ROLE_NOT_GRANTABLE`; 403 `TARGET_IS_ADMINISTRATOR`; 403 `SELF_MODIFICATION_FORBIDDEN`; 409 `DEPARTMENT_INACTIVE`; 409 `USER_NOT_ACTIVE` (DEACTIVATED target); **409 `NOT_ACTIVE` (`PENDING_PROVISIONING` target, R-11a)**.

**POST `.../revoke`**

- Request `{ "reason": "…" }` (mandatory). 200.
- Errors: 409 `LAST_SUPER_ADMIN`; 409 `ALREADY_REVOKED`; 403 `SELF_MODIFICATION_FORBIDDEN`; **409 `NOT_ACTIVE` (`PENDING_PROVISIONING` target; D-21 deferred, R-13)**.

## 5. Roles and categories (reference data)

| Method | Route | Purpose | Permission |
|---|---|---|---|
| GET | `/roles` | List the 8 roles with scope | any authenticated user (`reference:read`) |
| GET | `/case-categories` | List (`?includeInactive=true` for SA) | any authenticated user |
| POST | `/case-categories` | Create `{ code, name, description?, sortOrder? }` | `category:manage` |
| PATCH | `/case-categories/{categoryId}` | Update `name`, `description`, `sortOrder`, `isActive` (`code` immutable) | `category:manage` |
| GET | `/document-categories` | List | any authenticated user |
| POST | `/document-categories` | Create | `category:manage` |
| PATCH | `/document-categories/{categoryId}` | Update | `category:manage` |

- **Not in Phase 6 (D-16, approved):** the category routes and `category:manage` arrive with Phase 7 (case categories) and Phase 8 (document categories).
- Validation: `code` matches `^[A-Z][A-Z0-9_]{1,39}$`; `name` 1–100 characters, unique case-insensitively.
- Errors: 409 `CATEGORY_CODE_TAKEN` / `CATEGORY_NAME_TAKEN`; 409 `SYSTEM_CATEGORY_PROTECTED` (deactivating `OTHER`).
- **Phase 7 M2 (case categories implemented 2026-12-08):**
  - `GET /case-categories` returns active categories ordered by `sortOrder`, then name. `includeInactive=true` is honoured for `category:manage` holders only; for anyone else it is ignored.
  - PATCH takes no `If-Match` (the table has no row version) and 404 `CATEGORY_NOT_FOUND` for an unknown id. `SYSTEM_CATEGORY_PROTECTED` is audited DENIED. A PATCH that changes nothing writes no audit row.

## 6. Departments and memberships

`DepartmentDto`: `{ id, code, name, description, status, createdAt, updatedAt, rowVersion }`.

| Method | Route | Purpose | Permission |
|---|---|---|---|
| GET | `/departments` | List (`q`, `status`, paging, sort ∈ {`code`, `name`, `createdAt`}) | `department:read` (scoped per AUTHORIZATION_DESIGN §6.1; AUDITOR none, D-2b) |
| POST | `/departments` | Create `{ code, name, description? }` | `department:create` |
| GET | `/departments/{departmentId}` | View | `department:read` |
| PATCH | `/departments/{departmentId}` | Update `name`, `description` (`If-Match`; `code` immutable) | `department:update` |
| POST | `/departments/{departmentId}/deactivate` | `{ reason }` (DEPT-006: no data removed) | `department:deactivate` |
| POST | `/departments/{departmentId}/reactivate` | `{ reason }` | `department:deactivate` |
| GET | `/departments/{departmentId}/memberships` | List members (`status`, `role`, `q`, paging) | `department.member:read` (in that department; split from the earlier "`department.member:manage` or `user:read` scope") |
| POST | `/departments/{departmentId}/memberships` | Add an existing user `{ userId }`; an ENDED row is reinstated (same row; no role restored) | `department.member:add-existing` (**SA only**, D-5, D-5a) |
| POST | `/departments/{departmentId}/memberships/{membershipId}/end` | `{ reason }` (**mandatory**, D-8). Revokes that department's roles only; the account and other memberships are untouched (DATABASE_DESIGN §4.5). From Phase 7 the response lists affected case assignments | `department.member:manage` (in that department) |

A Department Admin creates memberships only by provisioning a new user into their own department (`POST /users`, D-5). A DA can't end the membership of a user who holds SA, AUD or DA anywhere (403 `TARGET_IS_ADMINISTRATOR`). The membership must belong to the department in the URL, else 404.

- Validation: `code` matches `^[A-Z][A-Z0-9]{1,15}$`; `name` 1–200 characters; `description` at most 2000 characters, counted as **Unicode code points** (the way PostgreSQL `VARCHAR(2000)` counts them): an emoji, a CJK Ext-B character or a Devanagari letter is one character each, and an emoji's variation selector (U+FE0F) is a character of its own. A longer value → 400 `VALIDATION_FAILED`, field code `MAX_LENGTH` (Unicode defect fix, 2026-12-08).
- Errors:
  - 409 `DEPARTMENT_CODE_TAKEN` / `DEPARTMENT_NAME_TAKEN`
  - 409 `DEPARTMENT_INACTIVE` (adding members; D-17)
  - 409 `MEMBERSHIP_ALREADY_ACTIVE`
  - 409 `USER_NOT_ACTIVE` (adding a DEACTIVATED user)
  - **409 `NOT_ACTIVE` (adding, reinstating or ending a membership of a `PENDING_PROVISIONING` user; R-11a, R-13)**
  - 409 `ALREADY_INACTIVE` / `ALREADY_ACTIVE` (department deactivate / reactivate)
  - 400 (missing end reason)
  - 403 `SELF_MODIFICATION_FORBIDDEN`; 403 `TARGET_IS_ADMINISTRATOR`

## 7. Cases

`CaseSummaryDto`: `{ id, referenceNumber, title, category: {id, code, name}, owningDepartment: {id, code, name}, priority, status, isArchived, lead: {userId, fullName} | null, createdAt, updatedAt }`
`CaseDto` = summary + `{ description, createdBy, statusChangedAt, closedAt, archivedAt, archiveReason, documentCount, myCaseRole, rowVersion }`. For a `RESTRICTED_VIEWER`, `description` is omitted, and `documentCount` counts only documents with a live grant to that user. Unshared documents are never revealed, not even as a count.

### GET `/cases` (CASE-012, CASE-013)

- **Permission:** `case:read`. Results are restricted in SQL to cases where the actor is an effective member, plus cases owned by departments the actor administers.
- **Query:**
  - `q` (reference prefix or title substring)
  - `status` (multi), `priority` (multi), `categoryId`, `owningDepartmentId`, `leadUserId`
  - `createdFrom`, `createdTo` (ISO dates)
  - `archived` = `false` (default) | `true` | `any`
  - `assignedToMe` (bool)
  - `limit`, `offset`, `sort` ∈ {`createdAt`, `updatedAt`, `priority`, `referenceNumber`, `title`, `status`}. Default `-updatedAt`.
- **200:** paged `CaseSummaryDto[]`.
- **Errors:** 400 `INVALID_FILTER`.
- **Phase 7 M2 (implemented 2026-12-08):**
  - `status` and `priority` take repeated parameters or comma-separated values.
  - `createdFrom` / `createdTo` are inclusive; a date-only `createdTo` covers that whole day (UTC). `createdFrom` after `createdTo` → 400 `INVALID_FILTER`; a malformed value → 400 `VALIDATION_FAILED`.
  - `q` matches LIKE wildcards (`%`, `_`) literally.
  - SA and AUDITOR → 403 (they hold no `case:read`), audited `case.read` DENIED.

### POST `/cases` (CASE-001…005, CASE-017)

- **Permission:** `case:create` in `owningDepartmentId`.
- **Request:**

```json
{ "title": "…", "description": "…", "categoryId": "uuid", "owningDepartmentId": "uuid",
  "priority": "HIGH" }
```

- **Validation:** `title` 1–300 characters; `description` ≤ 10 000; category active; department ACTIVE; `priority` from the enum. Any other property (including `leadUserId`) → 400: **the creator always becomes `LEAD_INVESTIGATOR`** (approved Q-01).
- **201** `CaseDto` + `Location`. Status is `NEW`, the reference is generated by the server, and `myCaseRole = LEAD_INVESTIGATOR`.
- **Errors:** 403 (not an Investigating Officer in `owningDepartmentId`); 422 `CATEGORY_INACTIVE` / `DEPARTMENT_INACTIVE`.
- **Phase 7 M2 (implemented 2026-12-08; this governs over the line above):**
  - **409 `DEPARTMENT_INACTIVE`**, not 422 (D-17: 409 everywhere). It applies whenever the caller is an IO of the named department and that department is INACTIVE, whatever roles the caller holds elsewhere (D-M2-1, approved 2026-12-08).
  - **422 `CATEGORY_NOT_FOUND`** for an unknown `categoryId`; 422 `CATEGORY_INACTIVE` for an inactive one.
  - `owningDepartmentId` that the caller holds no IO role in (unknown ids included) → 403, so a department's existence is not confirmed.

### GET `/cases/{caseId}` (CASE-006, RBAC-004)

- **Permission:** `case:read` + case policy.
- **200** `CaseDto`.
- **Errors:** 404 `CASE_NOT_FOUND` (also returned when the case is not visible).
- **Phase 7 M2 (implemented 2026-12-08):**
  - A `RESTRICTED_VIEWER` (with no other access to the case) receives `CaseSummaryDto` + `{ myCaseRole, documentCount }` only: no `description`, `createdBy`, `archiveReason` or `rowVersion` (the approved "summary fields only", Q-03, K-1).
  - Its `lead` is `{ fullName }`, without `userId` (D-M2-2, approved 2026-12-08). The same applies to its rows in `GET /cases`, and its `leadUserId` filter never matches those cases.
  - Any UUID version is accepted in the path (D-M2-4). A malformed id → 400 for every caller; an unknown id → 404.
  - The owning department's DA who is not a member receives `CaseDto` with `myCaseRole: null`.
  - SA, AUDITOR, non-members and other departments' DAs get the same 404 body as a random id, audited `case.read` DENIED (reason `PERMISSION_DENIED`, `NOT_CASE_MEMBER` or `CASE_NOT_FOUND`).

### PATCH `/cases/{caseId}` (CASE-007, CASE-008)

- **Permission:** `case:update`. Requires `If-Match`.
- **Request:** any of `title`, `description`, `categoryId`, `priority`.
- **200** `CaseDto`.
- **Errors:** 404, 403, 409 `CASE_READ_ONLY`, 412/428, 422.
- **Phase 7 M2 (implemented 2026-12-08):**
  - Check order as in the M1 design §5: 404 → 403 `CASE_ROLE_FORBIDDEN` → 409 `DEPARTMENT_INACTIVE` (owning department INACTIVE, C-9; or the member's only via-department INACTIVE, U-1) → 409 `CASE_READ_ONLY` → 428/412 → 422 `CATEGORY_NOT_FOUND` / `CATEGORY_INACTIVE`. So a CLOSED case answers 409 even without `If-Match`.
  - An empty body → 400 (`NO_FIELDS`); `null` is refused for `title`, `categoryId` and `priority`; `description: null` clears it.
  - Values equal to the current ones change nothing: 200, the same `rowVersion`, no history or audit row.

### POST `/cases/{caseId}/status`

- **Permission:** `case:change-status`.
- **Request:** `{ "expectedStatus": "UNDER_INVESTIGATION", "newStatus": "UNDER_REVIEW", "reason": "optional ≤ 1000" }`. `reason` is required when `newStatus = CLOSED`.
- **200** `CaseDto`.
- **Errors:** 409 `INVALID_STATUS_TRANSITION` / `STATUS_CHANGED_CONCURRENTLY` / `CASE_READ_ONLY`; 422 `REASON_REQUIRED`.
- **Phase 7 M5 (implemented 2026-12-09):**
  - LEAD only. The owning department's DA and other members → 403 `CASE_ROLE_FORBIDDEN`; non-members → 404.
  - `expectedStatus` and `newStatus` are required; `reason` is trimmed, ≤ 1,000 code points. Response 200 `CaseDto` + `ETag`.
  - Order after the M1 design §5 steps 1–5: 409 `CASE_READ_ONLY` (CLOSED or archived: leaving CLOSED only through reopen) → 409 `STATUS_CHANGED_CONCURRENTLY` (the current status differs from `expectedStatus`) → 409 `INVALID_STATUS_TRANSITION` (not a Q-04 transition, including the current status) → 422 `REASON_REQUIRED` (closing without a reason, or a blank one).
  - Audited DENIED: `CASE_READ_ONLY`, `INVALID_STATUS_TRANSITION` and `STATUS_CHANGED_CONCURRENTLY` (both with `statusBefore` = the actual status and `statusAfter` = the requested one; the latter decided by the user on 2026-12-09). Not audited: `REASON_REQUIRED` (an input problem).

### POST `/cases/{caseId}/archive` (CASE-015, CASE-016)

- **Permission:** `case:archive`.
- **Request:** `{ "reason": "1–1000" }`. Only from CLOSED.
- **200** `CaseDto`.
- **Errors:** 409 `CASE_NOT_CLOSED` / `CASE_ALREADY_ARCHIVED`.
- **Phase 7 M5 (implemented 2026-12-09):** LEAD or the owning department's DA. A missing or blank reason → **422 `REASON_REQUIRED`** (after the state checks), as for reopen. `CASE_NOT_CLOSED` is audited; `CASE_ALREADY_ARCHIVED` is not (a repeat that changes nothing). The case stays readable; listings hide it unless `archived=true|any`.

### POST `/cases/{caseId}/reopen` (CASE-015)

- **Permission:** `case:reopen`.
- **Request:** `{ "reason": "1–1000" }`. From CLOSED or archived → `UNDER_INVESTIGATION`, `is_archived = false`.
- **200** `CaseDto`.
- **Errors:** 409 `CASE_NOT_CLOSED`; 422 `REASON_REQUIRED`. Permitted only to a DEPARTMENT_ADMIN of the owning department (approved Q-04).
- **Phase 7 M5 (implemented 2026-12-09):** the lead and other members → 403 `CASE_ROLE_FORBIDDEN`; another department's DA → 404. A missing or blank reason → 422 `REASON_REQUIRED` (not 400), checked after `CASE_NOT_CLOSED`. Archive fields and `closedAt` are cleared; the audit row records `wasArchived`. While the owning department is INACTIVE the DA can't see the case (404, C-9).

### GET `/cases/{caseId}/history` (CASE-014)

- **Permission:** `case.history:read`.
- **Query:** `eventType` (multi), `from`, `to`, `limit`, `cursor`.
- **200:** `{ data: [ { id, eventType, occurredAt, actor: {userId, fullName} | null, summary, details, relatedDocumentId, relatedUserId } ], page }`.
- **Phase 7 M3 (implemented 2026-12-08):** newest first (keyset on `id`, returned as a string); `limit` 1–200, default 50; `from`/`to` inclusive (a date-only `to` = the whole day, UTC), `from` after `to` → 400 `INVALID_FILTER`; `eventType` comma-separated or repeated. The cursor is HMAC-SHA256-signed and bound to the case; tampered, foreign or expired (key changed) → 400 `INVALID_CURSOR`. The key is `CURSOR_SIGNING_KEY` (required in production; elsewhere a random key per process start). `relatedDocumentId` is always null until Phase 8. Refusals audited as `case.read` DENIED with `permission: case.history:read`.

## 8. Case assignments and membership

`CaseMemberDto`: `{ id, user: {id, username, fullName, designation}, caseRole, viaDepartment: {id, code}, responsibility, assignedAt, assignedBy, removedAt, removedBy, removalReason, effective: true|false }`.

| Method | Route | Purpose | Permission |
|---|---|---|---|
| GET | `/cases/{caseId}/members` | Active members (`?includeRemoved=true` for history) | `case.member:read` |
| GET | `/cases/{caseId}/eligible-members` | Search users eligible for a role: `?caseRole=REVIEWER&q=…` (Workflow C) | `case.member:manage` |
| POST | `/cases/{caseId}/members` | Assign `{ userId, caseRole, viaDepartmentId, responsibility? }` (not `LEAD_INVESTIGATOR`) | `case.member:manage` |
| PATCH | `/cases/{caseId}/members/{memberId}` | Change `caseRole` and/or `responsibility`. Closes the row and inserts a new one. Returns the new row | `case.member:manage` |
| POST | `/cases/{caseId}/members/{memberId}/remove` | `{ reason }`. Cannot remove the lead | `case.member:manage` |
| POST | `/cases/{caseId}/lead` | `{ newLeadUserId, viaDepartmentId, previousLeadNewRole: "INVESTIGATOR" \| "REMOVE", reason }` | `case.lead:assign` |

- **Validation:** `caseRole` from the enum; eligibility rules, including the approved cross-department pairings (AUTHORIZATION_DESIGN §6.3); `responsibility` ≤ 500; `reason` 1–500.
- **Case state (Q-04, Q-32):** on CLOSED or archived cases, add, change-role and lead swap → 409 `CASE_READ_ONLY`. **Remove is permitted** (it reduces access).
- **Side effect of removal:** removing a `RESTRICTED_VIEWER` revokes all their open grants on this case's documents in the same transaction (`document.grant_revoke`, reason `MEMBER_REMOVED`).
- **Errors:**
  - 409 `CASE_MEMBER_ALREADY_ACTIVE` / `CANNOT_REMOVE_LEAD` / `CASE_READ_ONLY`
  - 422 `USER_NOT_ELIGIBLE` (with a reason code: `INACTIVE_USER`, `ROLE_NOT_HELD`, `CROSS_DEPARTMENT_NOT_ALLOWED`)
  - 404 member not in this case
  - 403 `SELF_MODIFICATION_FORBIDDEN` (a lead cannot change their own case role)

Changes are recorded in `case_events` and `audit_events` (CASE-011).

- **Phase 7 M3 (implemented 2026-12-08; pending product-owner review, see `PHASE_7_M3_REPORT.md` §5):**
  - `CaseMemberDto` also carries `endCause` (`REMOVED` / `ROLE_CHANGED` / `LEAD_CHANGED`, null while open). `effective` is false for a closed row and for an open row the user no longer qualifies for (§6.3, re-checked on every request; a D-3 read-only row counts as effective).
  - `GET /members`: ordered by `assignedAt`. `GET /eligible-members`: `caseRole` and `q` required (F-5, 2026-12-08: `q` is trimmed, then 2–100 characters; missing, empty or whitespace-only → 400, so the route is a search, never a directory); `q` matches username, full name or designation (case-insensitive substring; `%` and `_` are literal); offset paging with `limit` 1–20 (default 20; stricter than §1.3 for this route) and `offset` ≤ 10 000; no `sort`; one row per (user, ACTIVE via-department) pairing: `{ user: {id, username, fullName, designation}, viaDepartment: {id, code, name}, currentCaseRole }`; owning department first; the caller is left out; never e-mail addresses.
  - `POST /members` → 201 `CaseMemberDto`. `PATCH` → 200 (the new row; nothing to change → the row as it is, no write). `POST …/remove` → 204. `POST /lead` → 200 `{ lead: CaseMemberDto, previousLead: CaseMemberDto | null }` (`previousLead` is the old lead's new INVESTIGATOR row).
  - 404 `CASE_MEMBER_NOT_FOUND`: unknown member id, a row of another case, or a closed row (unaudited, like an unknown id elsewhere).
  - `SELF_MODIFICATION_FORBIDDEN` (AUTHORIZATION_DESIGN §6.2 rule 1) covers every member route: adding oneself, changing or removing one's own row, and a lead swap that names the caller as new or previous lead.
  - The lead's row through `PATCH` → 409 `CANNOT_REMOVE_LEAD` (the lead changes only through `POST /lead`).
  - `POST /lead` naming the current lead → 409 `CASE_MEMBER_ALREADY_ACTIVE` (unaudited). `viaDepartmentId` other than the owning department → 422 `CROSS_DEPARTMENT_NOT_ALLOWED` (or `ROLE_NOT_HELD`). Previous lead no longer eligible for `INVESTIGATOR` → 422 with `errors[0].field = previousLeadNewRole`.
  - 422 `USER_NOT_ELIGIBLE`: the reason code is `errors[0].code`; an unknown user or department answers `ROLE_NOT_HELD` (no probing). An INACTIVE via-department → 409 `DEPARTMENT_INACTIVE` (D-3, D-17). 422 refusals are audited DENIED with the reason code. Refused adds and lead swaps record the intended target on the DENIED row (`userId` / `newLeadUserId` and `viaDepartmentId`, canonical; remediation F-6).
  - Removing a `RESTRICTED_VIEWER` revokes document grants from Phase 8 (no grants exist yet).

## 9. Documents — metadata and upload

`DocumentDto`:

```json
{ "id": "uuid", "caseId": "uuid", "documentNumber": 4, "title": "…", "description": "…",
  "category": { "id": "uuid", "code": "FIR", "name": "FIR" }, "status": "ACTIVE",
  "currentVersion": { "id": "uuid", "versionNumber": 2, "originalFilename": "fir_scan.pdf", "mimeType": "application/pdf",
                      "sizeBytes": 482113, "sha256": "…64 hex…", "scanStatus": "CLEAN", "uploadedBy": {…}, "uploadedAt": "…" },
  "versionCount": 2, "createdBy": {…}, "createdAt": "…", "updatedAt": "…", "archivedAt": null, "rowVersion": 3,
  "duplicateWarnings": [ { "documentId": "uuid", "versionId": "uuid", "documentNumber": 1 } ] }
```

`duplicateWarnings` appears only in upload responses (DOC-019, Q-14).

| Method | Route | Purpose | Permission |
|---|---|---|---|
| GET | `/cases/{caseId}/documents` | List documents in a case | `document:list` |
| POST | `/cases/{caseId}/documents` | Upload a new document (version 1) | `document:upload` |
| GET | `/documents` | Search documents across all cases visible to the actor | `document:list` |
| GET | `/documents/{documentId}` | Metadata | `document:read-metadata` |
| PATCH | `/documents/{documentId}` | Update `title`, `description`, `categoryId` (`If-Match`) | `document:update-metadata` |
| POST | `/documents/{documentId}/archive` | `{ reason }` | `document:archive` |
| POST | `/documents/{documentId}/restore` | `{ reason }` | `document:archive` |
| DELETE | `/documents/{documentId}` | **Always rejected.** Records `document.delete_attempt` (DENIED) | `document:delete-attempt` (held by every ACTIVE user, so the attempt reaches the handler and gets audited; the handler always returns 405) |

**GET `/cases/{caseId}/documents`** (DOC-013)

- Query: `q` (title, original filename of the current version), `categoryId` (multi), `uploadedBy`, `uploadedFrom`, `uploadedTo`, `status` = `ACTIVE` (default) | `ARCHIVED` | `any`, `limit`, `offset`, `sort` ∈ {`createdAt`, `updatedAt`, `title`, `documentNumber`}.
- 200: paged `DocumentDto[]`. A `RESTRICTED_VIEWER` sees only documents with a live grant to them (not revoked, not expired). `total`, filters and `q` matching are evaluated after that restriction, so unshared documents cannot be discovered by counting or searching. The same rule applies to `GET /documents`.
- 404 if the case is not visible.

**GET `/documents`**: the same filters plus `caseId` (multi). Same authorization predicate across cases.

**POST `/cases/{caseId}/documents`** (DOC-001…009, DOC-018…020)

- `Content-Type: multipart/form-data`. **Fields first, `file` last:**

| Part | Required | Rules |
|---|---|---|
| `categoryId` | yes | active document category |
| `title` | no | 1–300 characters; defaults to the filename without its extension |
| `description` | no | ≤ 4000 |
| `file` | yes | exactly one; size ≤ `UPLOAD_MAX_BYTES` (Q-07); extension, MIME and signature consistent (DOCUMENT_STORAGE_DESIGN §3) |

- **201** `DocumentDto` + `Location: /api/v1/documents/{id}`.
- **Errors:**
  - 400 `MULTIPART_INVALID` / `FIELD_AFTER_FILE` / `MULTIPLE_FILES`
  - 404 case
  - 403
  - 409 `CASE_READ_ONLY`
  - 413 `FILE_TOO_LARGE`
  - 415 `UNSUPPORTED_FILE_TYPE` / `FILE_SIGNATURE_MISMATCH` / `FILE_STRUCTURE_INVALID`
  - 422 `CATEGORY_INACTIVE` / `MALWARE_DETECTED`
  - 429 `UPLOAD_CONCURRENCY_LIMIT`
  - 503 `STORAGE_UNAVAILABLE` / `SCAN_UNAVAILABLE`

**DELETE `/documents/{documentId}`**: 405 `DOCUMENT_DELETION_NOT_PERMITTED`, with `Allow: GET, PATCH`. The attempt is audited whether or not the document is visible. The response is identical either way, so it reveals nothing.

## 10. Document versions

`DocumentVersionDto`: `{ id, documentId, versionNumber, isCurrent, originalFilename, fileExtension, mimeType, sizeBytes, sha256, scanStatus, scannedAt, changeNote, uploadedBy, uploadedAt }`.

| Method | Route | Purpose | Permission |
|---|---|---|---|
| GET | `/documents/{documentId}/versions` | Full history, newest first (DOC-015) | `document:read-metadata` |
| GET | `/documents/{documentId}/versions/{versionId}` | One version | `document:read-metadata` |
| POST | `/documents/{documentId}/versions` | Upload a new version (Workflow F) | `document:version-create` |

**POST `/documents/{documentId}/versions`** (DOC-015…017)

- Multipart. Fields first:
  - `expectedCurrentVersionNumber` (required integer): must equal the current latest, otherwise 409 `VERSION_CONFLICT`.
  - `changeNote` (required, 1–1000).
  - `file` (last).
- The new file may be of any allowed type; it does not have to match the previous version's type.
- **201** `DocumentVersionDto` (now current). Earlier versions are untouched.
- **Errors:** as for upload, plus 409 `VERSION_CONFLICT` / `DOCUMENT_ARCHIVED`, and 403 for a contributor on someone else's document.

There is **no** endpoint to edit, replace or delete a version, or to set an older version as current. Rolling back means uploading the older file as a new version, which keeps the record linear ([FUTURE] an explicit "restore as new version").

## 11. Secure preview and download (DOC-011, DOC-012, DOC-014, RBAC-005, AUD-005)

| Method | Route | Purpose | Permission |
|---|---|---|---|
| GET | `/documents/{documentId}/content?disposition=inline\|attachment` | Stream the current version | `document:preview` (inline) / `document:download` (attachment) |
| GET | `/documents/{documentId}/versions/{versionId}/content?disposition=…` | Stream a specific version | same |

- `disposition` defaults to `attachment`. `inline` is allowed only for `application/pdf`, `image/jpeg` and `image/png` (Q-09). Any other type → 415 `PREVIEW_NOT_SUPPORTED`.
- **200** binary stream with these headers:
  - `Content-Type` = the stored `detected_mime_type`, `Content-Length`
  - `Content-Disposition: inline|attachment; filename="<ascii-fallback>"; filename*=UTF-8''<rfc5987>`
  - `ETag: "<sha256>"`, `X-Content-SHA256: <sha256>`
  - `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`
  - `Content-Security-Policy: default-src 'none'; sandbox`, `Cross-Origin-Resource-Policy: same-origin`
- **No `Range` support in V1**, so each request is exactly one audited access.
- **Errors:**
  - 404 (document or version not visible, or the version belongs to another document)
  - 403
  - 415 `PREVIEW_NOT_SUPPORTED`
  - 503 `AUDIT_UNAVAILABLE` / `STORAGE_UNAVAILABLE`, both raised before any byte is sent

## 12. Document access grants (Court Authority — Q-03 approved)

`GrantDto`: `{ id, documentId, grantee: {userId, username, fullName}, grantedBy, grantedAt, expiresAt, reason, state: "ACTIVE" | "EXPIRED" | "REVOKED", revokedAt, revokedBy, revokeReason }`.

| Method | Route | Purpose | Permission |
|---|---|---|---|
| GET | `/documents/{documentId}/access-grants` | List grants (`?state=ACTIVE\|EXPIRED\|REVOKED`) | `document.grant:read` (LEAD, INVESTIGATOR) |
| POST | `/documents/{documentId}/access-grants` | Create a grant | `document.grant:create` (LEAD) |
| POST | `/documents/{documentId}/access-grants/{grantId}/revoke` | Revoke `{ reason: 1–500 }` | `document.grant:revoke` (LEAD, INVESTIGATOR — Q-30) |

**POST `/documents/{documentId}/access-grants`**

- Request: `{ "granteeUserId": "uuid", "expiresAt": "2027-01-15T18:30:00Z", "reason": "Court order ref … (1–500)" }`.
- Validation:
  - `expiresAt` is **required**, must be in the future (≥ now + 1 hour) and ≤ now + `GRANT_MAX_DAYS` (Q-31, proposed 90 days).
  - The grantee must be an **effective `RESTRICTED_VIEWER`** of the document's case.
  - The document must be ACTIVE, and the case neither CLOSED nor archived (Q-32).
- **201** `GrantDto`. Audited as `document.grant_create`.
- Errors:
  - 400 `EXPIRY_REQUIRED`
  - 422 `EXPIRY_OUT_OF_RANGE` / `GRANTEE_NOT_RESTRICTED_VIEWER`
  - 409 `GRANT_ALREADY_ACTIVE` / `CASE_READ_ONLY` / `DOCUMENT_ARCHIVED`
  - 403 / 404

**POST `.../revoke`**

- 200 `GrantDto`. Audited as `document.grant_revoke`.
- Allowed on CLOSED and archived cases (Q-32).
- Errors: 409 `GRANT_ALREADY_REVOKED` / `GRANT_ALREADY_EXPIRED`.

**Expiry** needs no endpoint. Access stops at `expiresAt`, and the expiry sweep records `document.grant_expired` (AD-16). Renewal is a new grant (Q-31). There is no endpoint to edit `expiresAt`, so an expiry cannot be quietly extended.

## 13. Document access history (PRD §2.3)

GET `/documents/{documentId}/access-history`

- **Permission:** `document.access-history:read` (case lead).
- **Query:** `action` ∈ {`document.preview`, `document.download`, `document.upload`, `document.version_create`, `document.metadata_update`}, `from`, `to`, `limit`, `cursor`.
- **200:** `{ data: [ { occurredAt, action, outcome, actor: {userId, username, fullName}, versionId } ], page }`. Drawn from `audit_events` with document-related, non-sensitive fields only (no IP or user agent).

## 14. Audit records (AUD-008)

| Method | Route | Purpose | Permission |
|---|---|---|---|
| GET | `/audit-events` | Search the audit trail | `audit:read` (**held only by `AUDITOR`**, Q-15; Super Admins and Department Admins don't hold it; **implemented in Phase 9**) |
| GET | `/audit-events/{eventId}` | One event (by `event_id` UUID) | `audit:read` |

**GET `/audit-events`**

- Query:
  - `from`, `to` (required range, at most 93 days per query) [ASSUMPTION]
  - `actorUserId`, `action` (multi, prefix allowed, e.g. `document.`), `outcome` (multi)
  - `resourceType`, `resourceId`, `caseId`, `documentId`, `departmentId`, `requestId`
  - `limit` (≤ 200), `cursor`
- 200: `{ data: [ AuditEventDto ], page }` where `AuditEventDto` is all columns of DATABASE_DESIGN §4.17 except the internal `id`.
- **Every audit query is itself audited** (`audit.query`, with the filter values as metadata).
- There are no write endpoints for audit events (AUD-007). Export and reports are not in V1 scope.

## 15. Endpoint count and coverage

Totals:

| Area | Endpoints |
|---|---|
| Health | 2 |
| Me / auth | 3 (with `PATCH /me`, Phase 6) |
| Users and roles | 12 (with `identity-sync`, Phase 6) |
| Roles and categories | 7 |
| Departments | 9 |
| Cases | 8 |
| Case members | 6 |
| Documents | 8 |
| Versions | 3 |
| Content | 2 |
| Grants | 3 |
| Access history | 1 |
| Audit | 2 |
| **Total** | **66** |

Every endpoint carries a permission from AUTHORIZATION_DESIGN, and each is covered by at least one negative authorization test (TESTING_STRATEGY §5).
