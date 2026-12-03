 # ABHILEKH V1 — REST API Design

**Status:** PROPOSED (revised 2026-12-03 for the approved Q-01…Q-04 decisions) — awaiting approval of the revision. Permission names refer to AUTHORIZATION_DESIGN §6–§7. The OpenAPI document generated during implementation must match this contract (API-006).

---

## 1. Conventions

### 1.1 Base and versioning

- Base path: `/api/v1`. URI versioning. Breaking changes → `/api/v2`. Additive changes (new optional fields, new endpoints) stay in v1.
- JSON uses `camelCase`. IDs are UUID strings. Timestamps are ISO-8601 UTC (`2026-12-03T10:15:30.123Z`).
- `Content-Type: application/json` for every request except uploads (`multipart/form-data`).

### 1.2 Authentication

Every endpoint requires `Authorization: Bearer <access token>` unless it is marked **Public**. There are exactly two Public endpoints: `/health/live` and `/health/ready`.
Common errors on every authenticated endpoint:

- 401 `AUTH_TOKEN_MISSING` / `AUTH_TOKEN_INVALID` / `AUTH_TOKEN_EXPIRED`
- 403 `USER_NOT_PROVISIONED` / `USER_NOT_ACTIVE` / `SESSION_ENDED` / `PERMISSION_DENIED`
- 429 `RATE_LIMITED`
- 500 `INTERNAL_ERROR`
- 503 `DEPENDENCY_UNAVAILABLE`

These are not repeated per endpoint below.

### 1.3 Pagination, filtering, sorting

- **Offset pagination** (users, departments, cases, documents, members): `?limit=20&offset=0`. Limit 1–100, default 20. Offset ≤ 10 000.
  Response: `{ "data": [...], "page": { "limit": 20, "offset": 0, "total": 137 } }`. `total` counts only rows the actor may see.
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
| 409 | State conflict (read-only case, duplicate active membership, version conflict, last super admin) |
| 412 / 428 | Optimistic concurrency |
| 413 | Upload too large |
| 415 | Unsupported or mismatched file type |
| 422 | Semantically invalid reference (inactive category, ineligible user) |
| 429 | Rate or concurrency limit |
| 503 | Dependency unavailable (DB, storage, scanner, IdP) |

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

### POST `/auth/logout`

- **Purpose:** record the logout, end the observed session and ask Keycloak to end it (AUTH-005).
- **Permission:** authenticated (`self:logout`). An already-ended session is idempotent.
- **Request:** empty. **Response:** 204.
- **Errors:** 503 if Keycloak is unreachable. The session is still marked ended locally, and the response is still 204 with a `Warning` header.

## 4. Users

Common user response (`UserDto`):
`{ id, username, email, fullName, designation, serviceNumber, status, statusReason, primaryDepartmentId, createdAt, updatedAt, rowVersion, idpSyncPending }`.

| Method | Route | Purpose | Permission (scope) |
|---|---|---|---|
| GET | `/users` | List users | `user:read` — SA all; DA own-department members; AUDITOR identity fields |
| POST | `/users` | Provision a user (Workflow A) | `user:provision` in `departmentId` |
| GET | `/users/{userId}` | View user | `user:read` (scoped) |
| PATCH | `/users/{userId}` | Update profile fields | `user:update` (scoped; §6.2 restrictions) |
| POST | `/users/{userId}/deactivate` | Deactivate (AUTH-004) | `user:deactivate` |
| POST | `/users/{userId}/activate` | Reactivate | `user:activate` |
| POST | `/users/{userId}/provisioning/retry` | Finish a pending provisioning | `user:provision` |
| POST | `/users/{userId}/credential-reset` | Trigger a Keycloak required-actions email (Q-16) | `user:update` |
| GET | `/users/{userId}/role-assignments` | Active and historical role grants | `user:read` |
| POST | `/users/{userId}/role-assignments` | Grant a role | `role:assign-*` according to the role |
| POST | `/users/{userId}/role-assignments/{assignmentId}/revoke` | Revoke a role | same as grant |

**GET `/users`**

- Query: `q` (username, fullName, email), `departmentId`, `status`, `role`, `limit`, `offset`, `sort` ∈ {`username`, `fullName`, `createdAt`}.
- 200: paged `UserDto[]`.

**POST `/users`**

- Request:

```json
{ "username": "po.verma", "email": "po.verma@example.test", "fullName": "…", "designation": "Sub-Inspector",
  "serviceNumber": "…", "departmentId": "uuid", "roles": ["POLICE_OFFICER"] }
```

- Validation:
  - `username` must match `^[a-z0-9][a-z0-9._-]{2,63}$`.
  - `email` must be a valid email, stored lowercased, ≤ 320 characters.
  - `fullName` 1–200 characters. `designation` ≤ 120. `serviceNumber` ≤ 64.
  - `departmentId` must be an ACTIVE department.
  - `roles` must be a non-empty subset of the department roles the actor may grant.
- 201 `UserDto` (status `ACTIVE`), or 202 `UserDto` (status `PENDING_PROVISIONING`, Keycloak step pending).
- Errors:
  - 409 `USERNAME_TAKEN` / `EMAIL_TAKEN` / `SERVICE_NUMBER_TAKEN`
  - 403 if outside the actor's department or a role is not grantable
  - 422 `DEPARTMENT_INACTIVE`

**PATCH `/users/{userId}`** (`If-Match`)

- Request: any of `fullName`, `designation`, `serviceNumber`, `email`, `primaryDepartmentId`. Email changes are pushed to Keycloak.
- 200 `UserDto`.
- Errors: 412/428; 409 `EMAIL_TAKEN`; 422 `NOT_A_MEMBER` (for `primaryDepartmentId`); 403 `SELF_MODIFICATION_FORBIDDEN` for status and role fields (those are not in this DTO anyway).

**POST `/users/{userId}/deactivate`**

- Request `{ "reason": "1–500 chars" }`. 200 `UserDto`.
- Errors: 403 `SELF_MODIFICATION_FORBIDDEN`; 409 `LAST_SUPER_ADMIN`; 409 `ALREADY_DEACTIVATED`.

**POST `/users/{userId}/activate`**

- Request `{ "reason": "…" }`. 200. 409 `ALREADY_ACTIVE`.

**POST `/users/{userId}/role-assignments`**

- Request `{ "role": "PROSECUTOR", "departmentId": "uuid|null" }`.
- Validation: `departmentId` is required for department roles and must be null for platform roles. The target must have an ACTIVE membership in that department.
- 201 `{ id, role, departmentId, grantedAt, grantedBy }`.
- Errors: 409 `ROLE_ALREADY_ACTIVE`; 422 `NOT_A_MEMBER`; 403 (escalation rules); 403 `SELF_MODIFICATION_FORBIDDEN`.

**POST `.../revoke`**

- Request `{ "reason": "…" }`. 200.
- Errors: 409 `LAST_SUPER_ADMIN`; 409 `ALREADY_REVOKED`.

## 5. Roles and categories (reference data)

| Method | Route | Purpose | Permission |
|---|---|---|---|
| GET | `/roles` | List the 8 roles with scope | any authenticated user |
| GET | `/case-categories` | List (`?includeInactive=true` for SA) | any authenticated user |
| POST | `/case-categories` | Create `{ code, name, description?, sortOrder? }` | `category:manage` |
| PATCH | `/case-categories/{categoryId}` | Update `name`, `description`, `sortOrder`, `isActive` (`code` immutable) | `category:manage` |
| GET | `/document-categories` | List | any authenticated user |
| POST | `/document-categories` | Create | `category:manage` |
| PATCH | `/document-categories/{categoryId}` | Update | `category:manage` |

- Validation: `code` matches `^[A-Z][A-Z0-9_]{1,39}$`; `name` 1–100 characters, unique case-insensitively.
- Errors: 409 `CATEGORY_CODE_TAKEN` / `CATEGORY_NAME_TAKEN`; 409 `SYSTEM_CATEGORY_PROTECTED` (deactivating `OTHER`).

## 6. Departments and memberships

`DepartmentDto`: `{ id, code, name, description, status, createdAt, updatedAt, rowVersion }`.

| Method | Route | Purpose | Permission |
|---|---|---|---|
| GET | `/departments` | List (`q`, `status`, paging, sort ∈ {`code`, `name`, `createdAt`}) | `department:read` (scoped per AUTHORIZATION_DESIGN §6.1) |
| POST | `/departments` | Create `{ code, name, description? }` | `department:create` |
| GET | `/departments/{departmentId}` | View | `department:read` |
| PATCH | `/departments/{departmentId}` | Update `name`, `description` (`If-Match`; `code` immutable) | `department:update` |
| POST | `/departments/{departmentId}/deactivate` | `{ reason }` (DEPT-006: no data removed) | `department:deactivate` |
| POST | `/departments/{departmentId}/reactivate` | `{ reason }` | `department:deactivate` |
| GET | `/departments/{departmentId}/memberships` | List members (`status`, `role`, `q`, paging) | `department.member:manage` or `user:read` scope |
| POST | `/departments/{departmentId}/memberships` | Add `{ userId }` (reactivates an ENDED row) | `department.member:manage` |
| POST | `/departments/{departmentId}/memberships/{membershipId}/end` | `{ reason }`. Revokes department roles (DATABASE_DESIGN §4.5). Response lists affected case assignments | `department.member:manage` |

- Validation: `code` matches `^[A-Z][A-Z0-9]{1,15}$`; `name` 1–200 characters.
- Errors:
  - 409 `DEPARTMENT_CODE_TAKEN` / `DEPARTMENT_NAME_TAKEN`
  - 409 `DEPARTMENT_INACTIVE` (adding members)
  - 409 `MEMBERSHIP_ALREADY_ACTIVE`
  - 403 `SELF_MODIFICATION_FORBIDDEN`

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

### GET `/cases/{caseId}` (CASE-006, RBAC-004)

- **Permission:** `case:read` + case policy.
- **200** `CaseDto`.
- **Errors:** 404 `CASE_NOT_FOUND` (also returned when the case is not visible).

### PATCH `/cases/{caseId}` (CASE-007, CASE-008)

- **Permission:** `case:update`. Requires `If-Match`.
- **Request:** any of `title`, `description`, `categoryId`, `priority`.
- **200** `CaseDto`.
- **Errors:** 404, 403, 409 `CASE_READ_ONLY`, 412/428, 422.

### POST `/cases/{caseId}/status`

- **Permission:** `case:change-status`.
- **Request:** `{ "expectedStatus": "UNDER_INVESTIGATION", "newStatus": "UNDER_REVIEW", "reason": "optional ≤ 1000" }`. `reason` is required when `newStatus = CLOSED`.
- **200** `CaseDto`.
- **Errors:** 409 `INVALID_STATUS_TRANSITION` / `STATUS_CHANGED_CONCURRENTLY` / `CASE_READ_ONLY`; 422 `REASON_REQUIRED`.

### POST `/cases/{caseId}/archive` (CASE-015, CASE-016)

- **Permission:** `case:archive`.
- **Request:** `{ "reason": "1–1000" }`. Only from CLOSED.
- **200** `CaseDto`.
- **Errors:** 409 `CASE_NOT_CLOSED` / `CASE_ALREADY_ARCHIVED`.

### POST `/cases/{caseId}/reopen` (CASE-015)

- **Permission:** `case:reopen`.
- **Request:** `{ "reason": "1–1000" }`. From CLOSED or archived → `UNDER_INVESTIGATION`, `is_archived = false`.
- **200** `CaseDto`.
- **Errors:** 409 `CASE_NOT_CLOSED`; 422 `REASON_REQUIRED`. Permitted only to a DEPARTMENT_ADMIN of the owning department (approved Q-04).

### GET `/cases/{caseId}/history` (CASE-014)

- **Permission:** `case.history:read`.
- **Query:** `eventType` (multi), `from`, `to`, `limit`, `cursor`.
- **200:** `{ data: [ { id, eventType, occurredAt, actor: {userId, fullName} | null, summary, details, relatedDocumentId, relatedUserId } ], page }`.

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
| GET | `/audit-events` | Search the audit trail | `audit:read` |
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
| Me / auth | 2 |
| Users and roles | 11 |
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
| **Total** | **64** |

Every endpoint carries a permission from AUTHORIZATION_DESIGN, and each is covered by at least one negative authorization test (TESTING_STRATEGY §5).
