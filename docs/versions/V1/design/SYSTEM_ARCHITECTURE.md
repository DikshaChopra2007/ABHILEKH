# ABHILEKH V1 — System Architecture

**Release:** V1 — Case and Document Management
**Status:** REVISED 2026-12-03 after product-owner decisions on Q-01–Q-06 — awaiting approval of the revised design (see [IMPLEMENTATION_READINESS.md](IMPLEMENTATION_READINESS.md))
**Sources of truth:** `docs/product/prd.md` (master PRD), `docs/versions/V1/SCOPE.md`, `docs/versions/V1/REQUIREMENTS.md`, `docs/versions/V1/IMPLEMENTATION_PLAN.md`

## Design document set

| Document | Purpose |
|---|---|
| SYSTEM_ARCHITECTURE.md (this) | Components, boundaries, flows, architectural decisions |
| [DATABASE_DESIGN.md](DATABASE_DESIGN.md) | Relational model, constraints, indexes, retention |
| [BACKEND_DESIGN.md](BACKEND_DESIGN.md) | NestJS module structure, guards, transactions, errors |
| [API_DESIGN.md](API_DESIGN.md) | REST contract |
| [AUTHORIZATION_DESIGN.md](AUTHORIZATION_DESIGN.md) | Authentication, RBAC, department, case and document authorization |
| [DOCUMENT_STORAGE_DESIGN.md](DOCUMENT_STORAGE_DESIGN.md) | Upload/download lifecycle, S3-compatible object store, provider selection, hashing, versioning, consistency |
| [AUDIT_AND_SECURITY_DESIGN.md](AUDIT_AND_SECURITY_DESIGN.md) | Audit model, security controls |
| [INFRASTRUCTURE_DESIGN.md](INFRASTRUCTURE_DESIGN.md) | Docker Compose, configuration, backups |
| [TESTING_STRATEGY.md](TESTING_STRATEGY.md) | Test levels and test catalogue |
| [TRACEABILITY_MATRIX.md](TRACEABILITY_MATRIX.md) | Requirement → design → test mapping |
| [IMPLEMENTATION_READINESS.md](IMPLEMENTATION_READINESS.md) | Findings, open questions, readiness verdict |

**Labelling conventions used in every document:**

- **AD-nn**: architectural decision (proposed here, approved together with this document).
- **Q-nn**: open question requiring product-owner approval (the register is in IMPLEMENTATION_READINESS.md).
- **[ASSUMPTION]**: something the source documents do not state, proposed by the design.
- **[FUTURE Vn]**: an extension point only. Nothing labelled this way is built in V1.

---

## 1. System context

ABHILEKH V1 is one web application. Authorized personnel use it to manage investigation cases, departments, users and case documents. Every important action is audited.

```mermaid
flowchart LR
    U[Authorized personnel<br/>browser] -->|HTTPS| FE[Next.js frontend<br/>BFF]
    FE -->|OIDC Auth Code + PKCE| KC[Keycloak<br/>identity provider]
    FE -->|HTTPS REST<br/>Bearer access token| BE[ABHILEKH backend<br/>NestJS modular monolith]
    BE -->|JWKS fetch| KC
    BE -->|Admin REST API<br/>service account| KC
    BE -->|SQL / TLS| PG[(PostgreSQL<br/>application DB)]
    BE -->|S3 API / TLS| S3[(S3-compatible<br/>object store<br/>provider per Q-06)]
    BE -.->|clamd INSTREAM<br/>optional, Q-08| AV[ClamAV]
    KC -->|SQL| KCDB[(PostgreSQL<br/>keycloak DB)]
```

External actors: only human users. V1 has no integrations with outside systems (ICJS, CCTNS, eCourts and the like are V7 and need official authorization, see PRD §9).

## 2. Major components

| Component | Responsibility | Trust level |
|---|---|---|
| Next.js frontend (BFF) | UI. Runs the OIDC login. Keeps tokens on the server side and passes access tokens to the backend. **It is not a security control** (AD-02, Q-10). | Untrusted for authorization |
| NestJS backend | The only enforcement point for application authorization, validation, audit, and access to storage and the database | Trusted |
| Keycloak | Authentication, credentials, MFA, sessions, brute-force protection, token issuance | Trusted for identity only |
| PostgreSQL (`abhilekh` DB) | Metadata, authorization data, case data, version records, hashes, audit events | Trusted store |
| PostgreSQL (`keycloak` DB) | Keycloak's own storage, a separate database and DB role | Owned by Keycloak |
| S3-compatible object store (provider selected per Q-06, DOCUMENT_STORAGE_DESIGN §13) | Original document bytes (evidence bucket) and incoming uploads (staging bucket) | Trusted store; never reachable from browsers |
| ClamAV (optional, Q-08) | Malware scanning of staged uploads | Trusted helper on the internal network |

Not in V1: Redis, BullMQ, Python/FastAPI, Hyperledger Fabric, OCR/AI/RAG, Socket.IO/Yjs, a reverse proxy beyond what deployment needs (Q-26), or any separate microservice.

## 3. Architectural decisions

| ID | Decision | Rationale | Trade-off |
|---|---|---|---|
| AD-01 | **One NestJS modular monolith**, deployed as one process | PRD §6.4 and §7 forbid premature microservices; one transactional boundary over PostgreSQL | Modules must keep their boundaries by convention and lint rules, not network isolation |
| AD-02 | **The backend is a pure OIDC resource server.** The frontend runs Authorization Code + PKCE as a confidential BFF client and never exposes tokens to browser JavaScript (Q-10) | Keeps tokens out of reach of XSS, and the backend stays stateless | Next.js needs server-side session storage (encrypted cookie) |
| AD-03 | **Application authorization data lives in PostgreSQL**, not in Keycloak roles or groups | Revocation takes effect immediately, department- and case-scoped roles are possible, and changes are audited | Two systems to administer. Keycloak holds identity only |
| AD-04 | **Roles are reference data in the DB. Role→permission mapping is versioned code** | V1 explicitly excludes a configurable policy engine (SCOPE §2 Module 3). Code review and tests guard every permission change | Changing a permission needs a deployment. [FUTURE V2] a `role_permissions` table |
| AD-05 | **Binaries in an S3-compatible object store; metadata, hashes and storage references in PostgreSQL.** Storage is reached through the standard S3 API (AWS SDK for JavaScript v3), not a vendor SDK | DOC-006/DOC-007. The S3 API keeps the store replaceable. Q-06 approved Option D: a maintained S3-compatible provider, selected by evaluation; the unmaintained MinIO community image is not used in production | None significant |
| AD-06 | **Two buckets:** `staging` (temporary, auto-expiring) and `evidence` (versioned, Object Lock). **The application credential cannot delete from `evidence`** | Preserves original evidence even if the application is compromised. Orphans in staging clean themselves up | Orphaned evidence objects (rare) need an operator with separate credentials |
| AD-07 | **Uploads stream through the backend** (no presigned PUT in V1) | Authoritative validation, hashing and audit happen before anything is accepted. NFR-PERF-003 is met by streaming | Backend bandwidth. Acceptable at V1 scale |
| AD-08 | **Downloads and previews stream through the backend** (no presigned GET in V1) | Every access is authorized and audited (RBAC-005, AUD-005). A leaked URL cannot grant access | Backend bandwidth |
| AD-09 | **Audit events go in an append-only PostgreSQL table.** They are written in the same transaction as the change they record; document content access fails closed if its audit write fails. **V1 audit is not described as immutable** | AUD-001…AUD-009 and PRD §5.3 honesty requirement | A privileged DBA can still alter rows. Tamper evidence is [FUTURE V2] |
| AD-10 | **Separate database roles:** `abhilekh_owner` (migrations) and `abhilekh_app` (runtime, **no DELETE or TRUNCATE on any table**, INSERT/SELECT only on append-only tables) | Defence in depth for AUD-007 and DOC-016 | Test fixtures need owner credentials to reset data |
| AD-11 | **No Redis or BullMQ in V1** (Q-23) | No V1 requirement needs asynchronous jobs once scanning is synchronous (AD-12). Rate limiting works in memory with one backend instance | Running more than one backend instance needs Redis-backed throttling ([FUTURE]) |
| AD-12 | **Malware scanning, if adopted (Q-08), is synchronous during upload** | Nothing becomes available before it is scanned (DOC-020), with no queue infrastructure | Upload latency grows with file size; limited by the size cap (Q-07) |
| AD-13 | **No hard deletes in the application.** Lifecycle uses status changes: deactivate, end, archive, revoke, remove | CASE-016, DEPT-006, PRD §2.3 "prevent unauthorized deletion" | Data grows; retention and disposal are [FUTURE V6] |
| AD-14 | **Optimistic concurrency** (`row_version` + `If-Match`) for metadata edits; **row locks** for counters, version creation and lifecycle transitions | No lost updates. Version numbers stay correct under concurrency | Clients must handle 409/412 |
| AD-15 | **REST under `/api/v1`, RFC 9457 Problem Details errors, offset pagination (cursor pagination for audit)** | API-001…API-007 | — |
| AD-16 | **Grant expiry is enforced at access time (`expires_at > now()`) and recorded by an in-process sweep** (`@nestjs/schedule`, every `GRANT_EXPIRY_SWEEP_SECONDS`, `FOR UPDATE SKIP LOCKED`) that writes `document.grant_expired` with a SYSTEM actor | Q-03 (mandatory expiry, audited expiry) | Expiry audit lags up to one interval (default 300 s); access is never granted during the lag. No Redis/BullMQ needed |

## 4. Modular monolith structure

```mermaid
flowchart TB
    subgraph Platform["Platform / cross-cutting (no domain logic)"]
        CFG[config]
        COMMON[common<br/>errors, pagination, request context]
        PRISMA[database<br/>PrismaService, tx helper]
        STORAGE[storage<br/>S3 object store adapter]
        SCAN[malware-scan<br/>scanner port]
        IDP[identity-provider<br/>Keycloak Admin adapter]
        HEALTH[health]
    end
    subgraph Security["Security core"]
        AUTH[auth<br/>token validation, actor resolution]
        AUTHZ[authorization<br/>permission matrix, policies]
        AUDIT[audit<br/>writer + query]
    end
    subgraph Domain["Domain modules"]
        USERS[users]
        DEPTS[departments]
        REF[reference-data<br/>categories, roles]
        CASES[cases]
        DOCS[documents]
    end
    AUTH --> PRISMA
    AUTH --> AUDIT
    AUTHZ --> PRISMA
    USERS --> AUTHZ & AUDIT & IDP & PRISMA
    DEPTS --> AUTHZ & AUDIT & PRISMA
    REF --> AUTHZ & AUDIT & PRISMA
    CASES --> AUTHZ & AUDIT & PRISMA & DEPTS
    DOCS --> AUTHZ & AUDIT & PRISMA & STORAGE & SCAN & CASES
    AUDIT --> PRISMA
```

**Dependency rules (enforced by an ESLint import-boundary rule, see BACKEND_DESIGN §3):**

1. Domain modules may depend on security-core and platform modules, never the other way round.
2. `audit` depends only on `database` and `common`, so every module can call it without cycles.
3. `documents` may call `cases` only through the exported `CaseAccessService` (case lookup and lifecycle checks). It never touches the `cases` tables directly.
4. Only the `storage` module talks to the object store. Only the `identity-provider` module talks to the Keycloak Admin API.
5. No module reads another module's tables through Prisma, except `authorization` (read-only queries on membership and role tables) and `audit` query (its own table).

Module responsibilities are specified in [BACKEND_DESIGN.md §2](BACKEND_DESIGN.md).

## 5. Communication

| From → To | Protocol | Authentication | Notes |
|---|---|---|---|
| Browser → Frontend | HTTPS | Encrypted, HttpOnly, Secure, SameSite=Lax session cookie | CSRF protection on the BFF's state-changing routes |
| Frontend → Keycloak | HTTPS (OIDC) | Confidential client + PKCE (S256) | Authorization Code Flow only. No implicit or password grant |
| Frontend (server) → Backend | HTTPS REST | `Authorization: Bearer <access token>` | The backend sets no cookies, so the API is not exposed to CSRF |
| Backend → Keycloak | HTTPS | JWKS (public). Admin API: client-credentials service account (`abhilekh-backend-admin`) | JWKS cached, refetched when an unknown `kid` arrives |
| Backend → PostgreSQL | TCP + TLS (production) | `abhilekh_app` credentials | Pooled through Prisma |
| Backend → object store | HTTPS (production) | Access key of the `abhilekh-app` object-store identity (least-privilege bucket policy) | Not reachable from the public network |
| Backend → ClamAV | TCP (internal network only) | None. Network isolation | Optional (Q-08) |

## 6. Authentication and authorization flow

```mermaid
sequenceDiagram
    autonumber
    participant B as Browser
    participant F as Next.js BFF
    participant K as Keycloak
    participant A as Backend
    participant D as PostgreSQL
    B->>F: GET /cases
    F->>K: Authorization Code + PKCE (if no session)
    K-->>F: code → tokens (access 5 min, refresh)
    F->>A: GET /api/v1/cases  Bearer <access token>
    A->>A: JwtAuthGuard: verify signature (JWKS), alg, iss, aud, exp/nbf, typ, azp
    A->>D: resolve actor by keycloak_subject
    D-->>A: user + status + active role assignments + memberships
    alt not provisioned / not ACTIVE
        A->>D: audit DENIED
        A-->>F: 403 Problem
    end
    A->>A: PermissionGuard (coarse permission for the route)
    A->>D: query with authorization predicate (only cases the actor may see)
    A-->>F: 200 page of cases
    F-->>B: rendered UI
```

Key properties (detailed in [AUTHORIZATION_DESIGN.md](AUTHORIZATION_DESIGN.md)):

- **Deny by default.** A global guard rejects every route that lacks either `@Public()` or `@RequirePermission(...)`. A test lists every route and fails the build if one has neither.
- **The actor is re-resolved from the DB on every request.** Deactivating a user or revoking a role takes effect on the next request, whatever the token's remaining lifetime.
- **Resource-level checks run in services**, against the loaded resource (case or document), before any data is returned. Listing endpoints apply the authorization predicate inside the SQL query, so pagination counts never leak hidden rows.

## 7. Document upload flow (summary)

Full detail: [DOCUMENT_STORAGE_DESIGN.md §4](DOCUMENT_STORAGE_DESIGN.md).

```mermaid
sequenceDiagram
    autonumber
    participant F as Client
    participant A as Backend
    participant S as Object store (staging)
    participant V as ClamAV (opt.)
    participant E as Object store (evidence)
    participant D as PostgreSQL
    F->>A: POST /cases/{id}/documents (multipart, metadata first, file last)
    A->>D: authorize (case member, role, case writable)
    A->>S: stream bytes (SHA-256 + size cap + first-bytes capture)
    A->>A: validate extension / MIME / signature / structure
    A->>V: scan staged object (if enabled)
    A->>E: server-side copy → evidence key (Object Lock retention applies)
    A->>D: BEGIN: re-authorize, insert document + version, case event, audit SUCCESS; COMMIT
    A->>S: delete staged object (best effort; lifecycle expiry is the backstop)
    A-->>F: 201 document + version metadata
```

Failures before the commit leave no metadata at all (DOC-018). The staged object expires automatically. If the commit fails after the copy, the result is an orphaned evidence object with no metadata, which the reconciliation job reports (DOCUMENT_STORAGE_DESIGN §8).

## 8. Document download and preview flow (summary)

1. Authenticate the request and resolve the actor.
2. Load the document and version. Return 404 if the version does not exist, does not belong to the document, or the actor cannot see the case. This avoids confirming that hidden resources exist.
3. Check the document-level permission `document:preview` or `document:download` against case membership, case role, app role and any explicit grant (Q-03).
4. **Write the audit event (`document.preview` / `document.download`, SUCCESS). If the write fails, return 503 and send no bytes** (fail closed).
5. Stream the object from the `evidence` bucket with hardened headers (DOCUMENT_STORAGE_DESIGN §9).

## 9. Audit logging flow

- **Mutations:** the domain service writes its `case_events` row (where applicable) and its `audit_events` row **through the same Prisma transaction client**. Both persist or neither does.
- **Denials and failures:** written by `AuditService.recordOutsideTransaction()` from the exception filter or guard, in its own short transaction, so the rollback of the failed operation does not erase the record.
- **Reads of document content:** written synchronously before streaming starts (fail closed).
- **Authentication events:** see AUDIT_AND_SECURITY_DESIGN §2.3 (Q-11).

## 10. Transaction boundaries and failure handling (summary)

Full detail: [BACKEND_DESIGN.md §9](BACKEND_DESIGN.md).

| Operation | Boundary | Failure behaviour |
|---|---|---|
| Create case | One DB transaction: reference counter → case → lead membership → case event → audit | Any error rolls everything back (CASE-017) |
| Add/remove/change member, assign lead | One DB transaction with case row lock | Constraint violation → 409 |
| User provisioning | DB row (PENDING_PROVISIONING) → Keycloak create → DB activate. Two transactions plus an external call, with a retry endpoint | No half-provisioned ACTIVE user is possible (CHECK constraint) |
| Upload document or version | Storage steps outside the transaction, then **one short DB transaction** | No metadata without an evidence object. Orphaned objects are reported |
| Download | No write transaction except the audit insert, which happens before streaming | Audit failure → 503 |
| Deactivate user | DB transaction (status + audit) first, then Keycloak disable and session logout (best effort, retried, logged) | The DB status alone is enough to block access (AUTH-007) |

## 11. Development and deployment architecture

- **Development:** Docker Compose runs PostgreSQL, Keycloak, the S3-compatible object store (development image per DOCUMENT_STORAGE_DESIGN §13), an init container for bucket setup and, optionally, ClamAV. The backend runs on the host (`npm run start:dev`) or in Compose. See [INFRASTRUCTURE_DESIGN.md](INFRASTRUCTURE_DESIGN.md).
- **Production (proposed, Q-26):** a reverse proxy terminates TLS. Frontend and backend run as containers. PostgreSQL and the object store run on encrypted volumes (Q-05 Option C), or as managed or hardened instances. Keycloak runs in production mode with HTTPS. Only the reverse proxy is publicly reachable.

```mermaid
flowchart LR
    subgraph public["Public network"]
        RP[Reverse proxy<br/>TLS termination]
    end
    subgraph app["Application network"]
        FE[frontend]
        BE[backend]
        KC[keycloak]
    end
    subgraph data["Data network (no public access)"]
        PG[(postgres)]
        MO[(objectstore)]
        AV[clamav]
    end
    RP --> FE
    RP --> KC
    RP -->|/api| BE
    FE --> BE
    BE --> PG & MO & AV & KC
    KC --> PG
```

## 12. Security boundaries

| Boundary | Control |
|---|---|
| Internet → platform | TLS everywhere (NFR-SEC-001); only the proxy is exposed; rate limiting |
| Browser → backend data | Bearer token validation; deny-by-default guards; per-resource policy checks |
| Backend → storage | Least-privilege object-store policy (no delete or list on evidence); keys built from UUIDs only, never from user input |
| Backend → DB | `abhilekh_app` role without DELETE or TRUNCATE; append-only tables protected by grants and triggers |
| Admins → evidence | Super Admins and Department Admins get **no** document content access through their admin role (least privilege) |
| Operators → raw stores | Separate operator credentials, outside the application's environment. Their use is an operational procedure (break-glass), outside the application audit |

## 13. Extensibility for V2–V7 (no premature build)

| Future need | V1 hook | Not built in V1 |
|---|---|---|
| V2 blockchain integrity anchoring | `document_versions.sha256` is computed for every version; versions are immutable rows; a later `integrity_records` table can reference `document_versions.id` | Fabric network, chaincode, verification UI |
| V2 tamper-evident audit | `audit_events` has a monotonic `id`; hash-chain columns can be added in a migration without changing the API | Hash chain, external audit sink |
| V2 encryption and KMS | Storage access goes through one adapter; SSE settings are bucket-level configuration | KMS/KES rollout beyond the Q-05 decision |
| V2 ABAC (classification, expiry, hierarchy) | `PolicyService` evaluates against a resource context object; `document_access_grants.expires_at` (mandatory since Q-03 approval; V2 generalises it) | Policy engine, classification labels |
| V3 OCR / extraction | Derived artefacts would go in **new** tables referencing `document_versions.id` and in a separate bucket; originals are never touched (PRD §5.1, §5.6) | Any AI service |
| V5 collaboration | Annotations would reference versions; working copies would be new documents or versions, never edits of evidence | Realtime infrastructure |
| V6 legal hold and retention | Nothing is hard-deleted; the evidence bucket supports Object Lock legal hold | Hold workflows, disposal |
| V7 interoperability | Departments are first-class; case membership already records `via_department_id` | `case_departments`, external APIs |
| Scale-out | Stateless backend; in-memory throttling can switch to Redis | Redis, BullMQ, more instances |
