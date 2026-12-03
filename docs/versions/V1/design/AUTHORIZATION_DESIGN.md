# ABHILEKH V1 — Authentication and Authorization Design

**Status:** PROPOSED — **security-critical**. The permission matrix (§5–§7) needs explicit product-owner approval (Q-01, Q-02, Q-03, Q-04, Q-15).
**Principle:** Keycloak decides **who you are**. The ABHILEKH backend decides **what you may do**. The frontend decides nothing that matters for security.

---

## 1. Requirements addressed

AUTH-001…AUTH-009, DEPT-004, DEPT-005, RBAC-001…RBAC-008, CASE-012, DOC-014, API-004, NFR-SEC-004, NFR-SEC-005. PRD §2.1 ("a user's role alone must not automatically grant unrestricted access"), §5.3. SCOPE §3 ("No role should automatically receive unrestricted access to all cases").

## 2. Keycloak integration

### 2.1 Realm and clients

| Item | Configuration |
|---|---|
| Realm | `abhilekh` |
| Client `abhilekh-web` | Used by the Next.js BFF. **Confidential**, Standard Flow (Authorization Code) only, **PKCE S256 required**. Implicit flow, direct access grants (password grant) and service accounts all disabled. Exact redirect URIs (no wildcards). Post-logout redirect URI allow-listed |
| Client `abhilekh-api` | Represents the backend as an **audience**. Bearer-only semantics: no login flows enabled. An audience mapper on `abhilekh-web` adds `abhilekh-api` to the `aud` claim of access tokens |
| Client `abhilekh-backend-admin` | Confidential, **service account only**. Realm-management roles limited to `manage-users`, `view-users` and `query-users`. Used only by the backend's `identity-provider` module for provisioning, enable/disable, session logout and credential-reset actions. The secret is supplied through the environment (never tracked) |
| Token lifetimes | Access token **5 min**. SSO session idle 30 min, max 10 h [ASSUMPTION — needs security sign-off]. Refresh token rotation on (revoke refresh token, max reuse 0) |
| Brute-force detection | On: temporary lockout after 5 failures, escalating wait [ASSUMPTION]. This is the account-lockout control of PRD §4.1 |
| MFA (AUTH-009) | OTP (TOTP) available. A conditional OTP flow is **required for users in the Keycloak group `mfa-required`**, which the backend keeps in sync for `SUPER_ADMIN`, `DEPARTMENT_ADMIN` and `AUDITOR` [proposal] and is configurable for everyone else |
| User self-service | Account console profile editing **disabled**; username editing disabled (`editUsernameAllowed=false`). The user may only manage credentials and OTP (Q-27). Email is managed by administrators through ABHILEKH |
| Self-registration | **Disabled** ("administrator-controlled provisioning", PRD §4.1) |
| Events | Login events and admin events enabled with storage expiry [ASSUMPTION 90 days] (Q-11) |

Keycloak **realm roles and groups are not used for application authorization** (AD-03). The only group, `mfa-required`, controls an authentication policy, not access to data.

### 2.2 OIDC Authorization Code Flow with PKCE (BFF)

```mermaid
sequenceDiagram
    autonumber
    participant B as Browser
    participant F as Next.js BFF (server)
    participant K as Keycloak
    participant A as Backend API
    B->>F: GET /login
    F->>F: create state, nonce, code_verifier → store in encrypted temp cookie
    F-->>B: 302 to Keycloak /auth?response_type=code&client_id=abhilekh-web&code_challenge=S256(...)&state&nonce&scope=openid
    B->>K: authenticate (password + OTP if required)
    K-->>B: 302 to F /callback?code&state
    B->>F: /callback
    F->>F: verify state
    F->>K: POST /token (code, code_verifier, client secret)
    K-->>F: id_token, access_token (5 min), refresh_token
    F->>F: validate id_token (iss, aud, nonce, signature)
    F->>F: store tokens server-side and set an HttpOnly Secure SameSite=Lax session cookie
    B->>F: page request (cookie)
    F->>A: API call with Authorization: Bearer access_token
```

Tokens never reach browser JavaScript. The BFF refreshes access tokens on the server. This is **Q-10**. It does not change the backend contract, which is the same for any OIDC client.

### 2.3 Access-token validation (backend, every request) — AUTH-002, AUTH-006

Implemented in `JwtAuthGuard` with the `jose` library and a remote JWKS:

| Check | Rule | Failure |
|---|---|---|
| Presence | `Authorization: Bearer <token>`. Exactly one scheme | 401 `AUTH_TOKEN_MISSING` |
| Algorithm | Header `alg` must be in the allow-list `["RS256"]`. `none` and HS* are rejected. `kid` must resolve in the JWKS | 401 `AUTH_TOKEN_INVALID` |
| Signature | Verified with the realm public key from JWKS. JWKS cached (10 min) and refreshed on an unknown `kid`, with a cooldown so attackers cannot use it to hammer Keycloak | 401 |
| Issuer | `iss` must equal the configured `OIDC_ISSUER` exactly (`https://<kc-host>/realms/abhilekh`) | 401 |
| Audience | `aud` must contain `abhilekh-api` | 401 |
| Authorized party | `azp` must be in the configured allow-list (`abhilekh-web`) | 401 |
| Token type | Claim `typ` must be `Bearer`. ID tokens and refresh tokens are rejected | 401 |
| Time | `exp` in the future; `nbf`/`iat` not in the future; clock tolerance **30 s** | 401 `AUTH_TOKEN_EXPIRED` |
| Subject | `sub` present, ≤ 255 characters | 401 |

Every 401 produces a structured log line, and an `auth.token_rejected` audit event that is **rate-limited per source IP** (AUDIT_AND_SECURITY_DESIGN §2.4). The token itself is never logged.

### 2.4 Identity mapping — AUTH-003, AUTH-007, AUTH-008

After the token is validated, `ActorResolver` loads, in **one query** (no cross-request cache, so revocation takes effect immediately):

`users` by `keycloak_subject = sub` + active `user_role_assignments` + `department_memberships` + the status of the departments involved.

| Situation | Result |
|---|---|
| No user with that `sub` | 403 `USER_NOT_PROVISIONED`; audit `auth.access_denied` (DENIED, `actor_subject` recorded) |
| User `PENDING_PROVISIONING` | 403 `USER_NOT_ACTIVE` (this cannot normally happen: no `sub` exists yet) |
| User `DEACTIVATED` | 403 `USER_NOT_ACTIVE`; audit DENIED (AUTH-007) |
| User `ACTIVE` | `request.actor` is set to an immutable `Actor` object |

**Mapping is by `sub` only.** The backend **never links identities by email or username** (doing so would allow account takeover through attribute collisions). `sub` is written to `users.keycloak_subject` by the provisioning flow (§3) and cannot change afterwards (DATABASE_DESIGN I-2).

`Actor` shape (in memory, per request):

```text
Actor {
  userId, keycloakSubject, username, sessionId,
  platformRoles: Set<Role>,                         // SUPER_ADMIN, AUDITOR
  departmentRoles: Map<departmentId, Set<Role>>,    // only ACTIVE memberships of ACTIVE departments
  memberships: Map<departmentId, {status, departmentStatus}>
}
```

Department-scoped roles held in an **INACTIVE department** or through an **ENDED membership** are left out of `departmentRoles` (DEPT-005, DEPT-006).

## 3. User provisioning and lifecycle (Workflow A) — AUTH-004, DEPT-003

```mermaid
sequenceDiagram
    autonumber
    participant Ad as Admin (SA or DA)
    participant A as Backend
    participant D as PostgreSQL
    participant K as Keycloak Admin API
    Ad->>A: POST /users {username, email, fullName, departmentId, roles[]}
    A->>A: authorize user:provision in target department; validate requested roles are grantable by the actor
    A->>D: TX1: insert user PENDING_PROVISIONING + membership + role assignments + audit user.provision (outcome SUCCESS, metadata stage=REQUESTED)
    A->>K: create user (username, email, enabled=true, attribute abhilekh_user_id=<id>, requiredActions per Q-16)
    K-->>A: Keycloak user id (= sub)
    A->>D: TX2: set keycloak_subject, status ACTIVE, audit user.provision stage=COMPLETED
    alt Keycloak call or TX2 fails
        A-->>Ad: 202 with status PENDING_PROVISIONING, problem detail
        Note over A,K: POST /users/{id}/provisioning/retry looks up the Keycloak user by attribute abhilekh_user_id (idempotent), then completes TX2
    end
```

- **Credential setup (Q-16):** the proposal is the Keycloak "execute actions" email (`UPDATE_PASSWORD`, plus `CONFIGURE_TOTP` for MFA-required roles), which needs SMTP. The alternative, if SMTP is not available, is an admin-set temporary password with `UPDATE_PASSWORD` required. ABHILEKH never stores or sees passwords.
- **Deactivation:** TX (status DEACTIVATED + reason + audit). Then Keycloak `enabled=false` and logout of all of the user's sessions, with retries. The DB status alone blocks access immediately. Keycloak disablement stops new logins.
- **Reactivation:** the reverse. Role assignments are **not** restored automatically, because revoked rows stay revoked.
- **Logout (AUTH-005):** the BFF calls `POST /api/v1/auth/logout`, which records `auth.logout`, marks `auth_sessions.ended_at`, and asks Keycloak to end that session (`sid`). The BFF then destroys its own session and performs RP-initiated logout. **Limitation:** an access token already issued stays cryptographically valid for at most 5 minutes. The backend therefore **rejects tokens whose `sid` is recorded as ended in `auth_sessions`** (a lookup that needs no additional infrastructure). That closes the gap for logout but not for a token stolen before logout: such a token still dies within 5 minutes.

## 4. Authorization model overview

```mermaid
flowchart TD
    R[Request] --> G1{Valid token?}
    G1 -- no --> X401[401]
    G1 -- yes --> G2{Actor ACTIVE?}
    G2 -- no --> X403a[403 + audit]
    G2 -- yes --> G3{Route declares @Public or @RequirePermission?}
    G3 -- neither --> X500[Startup/test failure — never reaches prod]
    G3 -- yes --> G4{Coarse permission held via any role?}
    G4 -- no --> X403b[403 + audit]
    G4 -- yes --> S[Service loads the resource]
    S --> P{Resource policy:<br/>department scope / case membership /<br/>case role / case state / document grant}
    P -- not visible --> X404[404 + audit DENIED]
    P -- visible, action not allowed --> X403c[403 + audit DENIED]
    P -- allowed --> OK[Perform operation + audit SUCCESS]
```

**Layers (all must allow, deny if any is uncertain — RBAC-007):**

1. **Authentication:** valid token, ACTIVE user.
2. **Role layer (RBAC):** an application role grants a *capability*. For admin operations the role's scope must cover the target department, or be PLATFORM.
3. **Department layer:** administrative actions are limited to departments where the actor holds the admin role. Cases belong to exactly one owning department.
4. **Case layer:** case data is visible only to active `case_members` (and, in limited form, to the owning department's admins). The case role limits what a member may do.
5. **Case state layer:** archived and CLOSED cases are read-only (Q-04).
6. **Document layer:** checked again for every document operation (RBAC-005), including explicit grants for `RESTRICTED_VIEWER` (Q-03).

**Permissions** are string constants in code (AD-04), for example `case:update`. The matrix below is the single source, implemented as a typed constant `PERMISSION_MATRIX` with unit tests that assert every cell.

## 5. Application roles (RBAC-001)

| Role | Scope | Purpose in V1 |
|---|---|---|
| `SUPER_ADMIN` | PLATFORM | Platform administration: departments, any user, Department Admin appointments, categories. **No case or document content access through this role** |
| `AUDITOR` | PLATFORM (Q-15) | Read the audit trail. **No case or document content access** |
| `DEPARTMENT_ADMIN` | DEPARTMENT | Administer users, memberships and roles inside their department. Oversee **metadata** of cases owned by the department and fix assignments. **No document content access** unless also assigned as a case member through another role |
| `INVESTIGATING_OFFICER` | DEPARTMENT | Create cases in their department; lead or investigate cases |
| `POLICE_OFFICER` | DEPARTMENT | Work on assigned cases; upload authorized records |
| `FORENSIC_EXPERT` | DEPARTMENT | Contribute forensic documents to assigned cases |
| `PROSECUTOR` | DEPARTMENT | Review assigned case records |
| `COURT_AUTHORITY` | DEPARTMENT | View explicitly shared documents of assigned cases (Q-03) |

A user may hold several roles, for example `DEPARTMENT_ADMIN` and `INVESTIGATING_OFFICER` in the same department. Capabilities are the union across roles, but every case and document action still requires membership (§7).

## 6. Administrative and department-level permissions

### 6.1 Matrix (PROPOSED — Q-01, Q-15)

Legend: ✅ allowed · **D** only within departments where the actor holds `DEPARTMENT_ADMIN` · ❌ denied.

| Permission | SUPER_ADMIN | DEPARTMENT_ADMIN | AUDITOR | IO / PO / FE / PR / CA |
|---|---|---|---|---|
| `department:read` (list/view) | ✅ | D (own) | ✅ (names only, for audit filters) | own departments (name/code only) |
| `department:create` / `department:update` / `department:deactivate` | ✅ | ❌ | ❌ | ❌ |
| `department.member:manage` (add or end membership) | ✅ | D | ❌ | ❌ |
| `user:read` | ✅ | D (members of own department) | ✅ (identity fields only) | self only (`/me`) |
| `user:provision` | ✅ | D (into own department) | ❌ | ❌ |
| `user:update` (profile fields) | ✅ | D (members of own dept, **not** users holding SUPER_ADMIN/AUDITOR/DEPARTMENT_ADMIN) | ❌ | ❌ |
| `user:deactivate` / `user:activate` | ✅ | D (same restriction as above) | ❌ | ❌ |
| `role:assign-platform` (SUPER_ADMIN, AUDITOR) | ✅ | ❌ | ❌ | ❌ |
| `role:assign-department-admin` | ✅ | ❌ | ❌ | ❌ |
| `role:assign-department` (IO, PO, FE, PR, CA) | ✅ | D | ❌ | ❌ |
| `category:manage` (case and document categories) | ✅ | ❌ | ❌ | ❌ |
| `audit:read` | ❌ (Q-15) | ❌ (Q-15) | ✅ | ❌ |

Two self-service permissions, `self:read` (`GET /me`) and `self:logout` (`POST /auth/logout`), are held implicitly by every ACTIVE user. Reference-data reads (`GET /roles`, category lists) use `reference:read`, which is also held by every ACTIVE user. So does `document:delete-attempt`, which exists only so that a deletion attempt reaches its handler, gets audited and is rejected with 405 (API_DESIGN §9).

### 6.2 Anti-escalation rules (RBAC-006)

1. **Nobody may change their own roles, status or memberships.** Requests where `target userId == actor.userId` are denied (403 `SELF_MODIFICATION_FORBIDDEN`), including for Super Admins.
2. A Department Admin can grant only the five operational department roles, only in departments they administer, and only to users with an ACTIVE membership there.
3. A Department Admin cannot modify, deactivate or re-role a user who holds any administrative role (`SUPER_ADMIN`, `AUDITOR`, `DEPARTMENT_ADMIN`) anywhere.
4. Only a Super Admin can create Super Admins. **The last active Super Admin cannot be deactivated or have the role revoked** (409 `LAST_SUPER_ADMIN`).
5. Every grant and revoke writes `role.assign` / `role.revoke` audit events with the before and after state (RBAC-008).

### 6.3 Case membership eligibility (Q-02)

A user can be assigned a case role only if, at assignment time **and at every later access**:

- the user is ACTIVE;
- they hold an **eligible app role** (table below) in some department `X` where their membership is ACTIVE and `X` is ACTIVE; `X` is stored as `case_members.via_department_id`;
- **[PROPOSED for Q-02]** `X` is the case's owning department, **or** the case role is `CONTRIBUTOR` (Forensic Expert), `REVIEWER` (Prosecutor) or `RESTRICTED_VIEWER` (Court Authority). These three roles naturally belong to other departments (forensic lab, prosecution, court). This makes cross-department participation explicit, per person, and audited, without a "participating department" grant that would open the case to a whole department.

| Case role | Eligible app roles (in `via_department_id`) |
|---|---|
| `LEAD_INVESTIGATOR` | `INVESTIGATING_OFFICER` (owning department only) |
| `INVESTIGATOR` | `INVESTIGATING_OFFICER`, `POLICE_OFFICER` (owning department only) |
| `CONTRIBUTOR` | `POLICE_OFFICER` (owning dept), `FORENSIC_EXPERT` (any dept) |
| `REVIEWER` | `PROSECUTOR` (any dept) |
| `RESTRICTED_VIEWER` | `COURT_AUTHORITY` (any dept) — only if Q-03 is accepted |

If the eligible role is later revoked, or the membership or department becomes inactive, the case membership row **stays** (history) but grants **nothing** until fixed. Department Admins can list such "ineffective assignments".

## 7. Case-level and document-level permissions

### 7.1 Case-role matrix (PROPOSED — Q-01, Q-03, Q-04)

Applies to **active case members** whose eligibility (§6.3) currently holds. "DA" is a Department Admin of the case's **owning** department who is *not* a member.

| Permission | LEAD | INVESTIGATOR | CONTRIBUTOR | REVIEWER | RESTRICTED_VIEWER | DA (non-member) |
|---|---|---|---|---|---|---|
| `case:read` (details) | ✅ | ✅ | ✅ | ✅ | ✅ (summary fields) | ✅ metadata only |
| `case:update` (title, description, category, priority) | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ |
| `case:change-status` | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ |
| `case:archive` | ✅ | ❌ | ❌ | ❌ | ❌ | ✅ |
| `case:reopen` | ❌ | ❌ | ❌ | ❌ | ❌ | ✅ ("with appropriate authorization", Q-04) |
| `case.member:read` | ✅ | ✅ | ✅ | ✅ | ❌ | ✅ |
| `case.member:manage` (add/remove/change non-lead members) | ✅ | ❌ | ❌ | ❌ | ❌ | ✅ |
| `case.lead:assign` (swap lead) | ❌ | ❌ | ❌ | ❌ | ❌ | ✅ |
| `case.history:read` | ✅ | ✅ | ✅ | ✅ | ❌ | ✅ |
| `document:list` / `document:read-metadata` | ✅ | ✅ | ✅ | ✅ | granted docs only | ✅ metadata only |
| `document:upload` (new document) | ✅ | ✅ | ✅ | ❌ | ❌ | ❌ |
| `document:version-create` | ✅ | ✅ | own documents only | ❌ | ❌ | ❌ |
| `document:update-metadata` | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ |
| `document:archive` / `document:restore` | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ |
| `document:preview` | ✅ | ✅ | ✅ | ✅ | granted docs only | ❌ |
| `document:download` | ✅ | ✅ | ✅ | ✅ | granted docs only | ❌ |
| `document.grant:manage` (Q-03) | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ |
| `document.access-history:read` | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ |

An `AUDITOR` reads document access history through `/audit-events?documentId=…`, not through the case.
A `SUPER_ADMIN` has **no** row in this table: no case visibility through the role (SCOPE §3).

**Case creation** (`case:create`): an actor with `INVESTIGATING_OFFICER` in the target owning department, where both membership and department are ACTIVE. The creator becomes `LEAD_INVESTIGATOR` automatically in the same transaction, unless they nominate another eligible Investigating Officer as lead, in which case the creator becomes `INVESTIGATOR` [PROPOSED, Q-01].

### 7.2 Case-state gating (Q-04)

| Case state | Allowed |
|---|---|
| `NEW`, `UNDER_INVESTIGATION`, `UNDER_REVIEW`, `PENDING` | Everything in §7.1 |
| `CLOSED` (not archived) | Read operations; `case:change-status` back to `UNDER_INVESTIGATION` is **only through `case:reopen`**; `case:archive`. **No uploads, versions or metadata edits** |
| Archived (always CLOSED) | Read operations only (preview and download still allowed: evidence remains accessible); `case:reopen` (clears archive and moves to `UNDER_INVESTIGATION`, reason required) |

Document `ARCHIVED` status: hidden from default listings and **read-only** (no new versions), but still previewable and downloadable by members who could access it before.

### 7.3 Document-level authorization (RBAC-005)

Every document operation **re-evaluates** the policy against the document's case. Nothing is inherited from a previous list call or from the URL structure:

```text
canAccessDocument(actor, document, action):
  member = activeEffectiveMembership(actor, document.caseId)   // §6.3 eligibility re-checked
  if member is null:
     if actor is DA of the owning dept (case is visible to them as metadata):
        if action in {document:list, document:read-metadata}: allow
        else: FORBIDDEN (403)          // content, upload, version etc. are not DA capabilities
     else: NOT_VISIBLE (404)
  if member.caseRole == RESTRICTED_VIEWER:
     require activeGrant(document.id, actor.userId) where (expires_at is null or > now()) else NOT_VISIBLE (404)
  require CASE_ROLE_MATRIX[member.caseRole] contains action  else FORBIDDEN (403)
  require caseStateAllows(case, action) and documentStateAllows(document, action) else CONFLICT (409 CASE_READ_ONLY)
  if action == version-create and member.caseRole == CONTRIBUTOR: require document.createdBy == actor.userId else FORBIDDEN
  allow
```

For version-specific content routes, the version must belong to the document (`document_versions.document_id = :documentId`), otherwise 404. This blocks IDOR attacks that pair a permitted document ID with a foreign version ID.

### 7.4 Classification-based restrictions

**V1 requires none.** SCOPE Module 3 excludes an "advanced attribute-based authorization platform", and document categories in SCOPE Module 5 are organizational labels. In V1 a **document category is not a security control**. Forensic Experts are not limited to `FORENSIC_REPORT` documents; their access comes from case assignment. If the product owner wants category-based limits in V1 (for example "Forensic Experts see only forensic categories"), that is a scope change. [FUTURE V2 ABAC] `PolicyService` already receives the document (including its category) as context, so such a rule would be a local change.

## 8. Case lifecycle state machine (Q-04)

```mermaid
stateDiagram-v2
    [*] --> NEW
    NEW --> UNDER_INVESTIGATION
    UNDER_INVESTIGATION --> UNDER_REVIEW
    UNDER_INVESTIGATION --> PENDING
    UNDER_REVIEW --> UNDER_INVESTIGATION
    UNDER_REVIEW --> PENDING
    PENDING --> UNDER_INVESTIGATION
    PENDING --> UNDER_REVIEW
    NEW --> CLOSED
    UNDER_INVESTIGATION --> CLOSED
    UNDER_REVIEW --> CLOSED
    PENDING --> CLOSED
    CLOSED --> ARCHIVED: archive (LEAD or DA)
    CLOSED --> UNDER_INVESTIGATION: reopen (DA, reason)
    ARCHIVED --> UNDER_INVESTIGATION: reopen (DA, reason)
```

`ARCHIVED` is not a value of `case_status`. It is `is_archived = true` with `status = CLOSED` (DATABASE_DESIGN I-8). The PRD names the five statuses but not their transitions, so **the transitions above are a proposal** (Q-04).

## 9. Server-side enforcement mechanics

| Mechanism | Purpose |
|---|---|
| Global `JwtAuthGuard` (APP_GUARD) | Authentication on every route unless `@Public()` (only health endpoints) |
| Global `ActorGuard` | Resolves and checks the actor (§2.4) |
| Global `PermissionGuard` | Requires `@RequirePermission(p)` metadata on every non-public handler. **A missing declaration means deny.** The role layer is checked here: does any of the actor's roles carry `p` in any scope? |
| `PolicyService` (`CasePolicy`, `DocumentPolicy`, `AdminPolicy`) | Resource-level decisions in services after the resource is loaded. Returns `Allow`, `NotVisible` or `Forbidden(reason)`. Never throws raw errors from Prisma |
| `AuthorizedQueryBuilder` | Produces Prisma `where` fragments for listings (case membership join, department scope) so pagination happens **after** filtering |
| Route-coverage test | Enumerates Nest's router at test time: every route has exactly one of `@Public` / `@RequirePermission`, and the public list equals the approved list |
| Matrix test | Generated test cases: every (role × case role × permission × case state) cell asserted |

**Errors:** a resource the actor may not know about → **404**. A resource the actor can see but may not act on → **403**. Both are audited with outcome `DENIED` and a `reason_code`.

## 10. Permission revocation

| Change | Effective | Mechanism |
|---|---|---|
| User deactivated | Next request | Actor re-resolved from the DB every request; Keycloak disable plus session logout |
| Role revoked | Next request | Same |
| Membership ended or department deactivated | Next request | Actor excludes those roles; case eligibility re-evaluated |
| Removed from case | Next request | Policy reads active `case_members` |
| Grant revoked or expired | Next request | Policy checks `revoked_at` and `expires_at` |
| Logout | Next request (via `auth_sessions.ended_at`) | §3 |

No authorization data is cached across requests in V1. The cost is about two indexed queries per request, which is acceptable at V1 scale. [FUTURE] a short-TTL cache with explicit invalidation.

## 11. IDOR and privilege-escalation prevention

| Threat | Control |
|---|---|
| Changing `caseId` / `documentId` / `versionId` in URLs | Every handler loads by ID **and** runs the policy. Version ↔ document and document ↔ case consistency are checked. 404 for anything not visible. Negative tests for every route (TESTING_STRATEGY §5) |
| Body-supplied foreign keys (e.g. `categoryId`, `userId` in member add) | Validated for existence, active state and eligibility. The `caseId` in the body is ignored, because the case always comes from the route |
| Mass assignment | DTO allow-lists (`whitelist: true, forbidNonWhitelisted: true`). Server-controlled fields (`status`, `createdBy`, `referenceNumber`, `rowVersion`, hashes, storage keys) are never accepted from clients |
| Token-claim trust | Only `sub`, `sid` and the standard validation claims are used. **Roles in the token are ignored** |
| Enumeration via listing counts | Authorization predicate applied in SQL before counting |
| Self-escalation | §6.2 rules |
| Admin reading evidence | Admin roles carry no document permissions |
| Stale frontend state | The backend is authoritative. The frontend uses `/me` only to adjust the UI |

## 12. Items needing product-owner approval

- **Q-01:** the whole matrix in §6.1 and §7.1, in particular: Department Admins see case metadata but not documents; Super Admins have no case access; Investigating Officers alone create cases; Contributors version only their own documents; Reviewers may download.
- **Q-02:** cross-department eligibility (§6.3).
- **Q-03:** Court Authority via `RESTRICTED_VIEWER` + explicit document grants, or defer the Court Authority's functional access to a later release.
- **Q-04:** state machine and read-only rules (§7.2, §8).
- **Q-15:** auditor scope (platform-only in V1?) and whether Super Admin or Department Admin may read audit records.
- **Q-16:** provisioning and credential setup method.
- **Q-27:** Keycloak self-service restrictions.
