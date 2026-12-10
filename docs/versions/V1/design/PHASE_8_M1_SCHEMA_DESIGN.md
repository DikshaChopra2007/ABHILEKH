# Phase 8 M1: document schema design (database foundation)

**Status:** **APPROVED** (revision 2, 2026-12-10, with two implementation conditions) and **IMPLEMENTED** on the isolated test databases only (migration `20261210000000_documents`). Awaiting your acceptance of M1: [PHASE_8_M1_REPORT.md](../PHASE_8_M1_REPORT.md). The refinements made while implementing are in §12.

**Revision 2:**
- records your decisions on M1-D1…D7 (§11), including the **M1-D3 modification**: manual revocation stays possible while the owning department is INACTIVE;
- clarifies M1-D4 (the database checks format *metadata* only);
- answers your five review points:
  1. gap-free numbering: §3.1;
  2. which roles the protections cover: §4a;
  3. the deferred FK with Prisma and drift verification: §8a;
  4. cross-case references: §2.4b;
  5. atomic grant transitions: §2.4a.

**Sources:**
- `DATABASE_DESIGN.md` §4.8, §4.12–§4.16;
- `DOCUMENT_STORAGE_DESIGN.md` §2–§7, §11–§12;
- `AUTHORIZATION_DESIGN.md` §7.1–§7.3;
- `API_DESIGN.md` §9–§12;
- `PHASE_7_M1_SCHEMA_DESIGN.md` (patterns G-4…G-7, §4, §9, §10);
- the Phase 7 migration `20261209000000_cases`;
- the Phase 8 decisions D-1…D-12 (`PHASE_8_M0_READINESS.md`; register §8.1c).

**Scope of M1:**
- one migration;
- Prisma models;
- database tests.

No backend code, routes or storage calls; those come in M2–M6.

---

## 0. Summary of changes to the database

| Object | Change |
|---|---|
| Enums | New `document_status` (`ACTIVE`, `ARCHIVED`) and `scan_status` (`CLEAN`, `NOT_SCANNED`) |
| `document_categories` | New table, seeded with 9 categories |
| `documents` | New table |
| `document_versions` | New table, immutable |
| `document_access_grants` | New table: column-level UPDATE grants; a grant ends exactly once |
| `case_events` (Phase 7) | **Altered:** new nullable column `related_document_id`; the event-type CHECK widened with 5 `DOCUMENT_*` types; one new CHECK and one new composite FK |
| `audit_events` | **Unchanged.** `document_id` and `document_version_id` already exist, and the action CHECK is a format pattern that document actions already satisfy |
| Phase 4–7 objects | Unchanged, apart from the `case_events` change above |

Nothing stores file bytes: there is no `bytea` column (T-DOC-01).

## 1. Enumerated types

| Enum | Values | Notes |
|---|---|---|
| `document_status` | `ACTIVE`, `ARCHIVED` | The document's own archive flag, independent of the case's |
| `scan_status` | `CLEAN`, `NOT_SCANNED` | `CLEAN` whenever `SCAN_MODE=required` (always outside local development). `NOT_SCANNED` only when scanning is disabled. A rejected or incompletely scanned file never gets a row (DOC-018), so there is no `INFECTED` value |

## 2. Tables

Types follow DATABASE_DESIGN. Text limits are **code points** (`char_length`), matching the backend's `@MaxCodePoints`, as in Phase 7.

### 2.1 `document_categories` (DB §4.8, §4.13; DOC-009)

The same structure and rules as `case_categories`:

| Column | Type | Null | Default | Rules |
|---|---|---|---|---|
| id | uuid | NN | `gen_random_uuid()` | PK |
| code | varchar(40) | NN | — | UQ; CK `^[A-Z][A-Z0-9_]{1,39}$`; immutable |
| name | varchar(100) | NN | — | Non-blank; UQ index on `lower(name)` |
| description | varchar(500) | NULL | — | |
| is_active | boolean | NN | true | Inactive categories can't be newly assigned, but stay valid on existing rows |
| sort_order | integer | NN | 0 | CK 0…100000 |
| is_system | boolean | NN | false | CK `is_system = (code = 'OTHER')`; CK `NOT is_system OR is_active` (OTHER can never be deactivated) |
| created_at / updated_at | timestamptz(3) | NN | trigger | |

**Seed** (SCOPE Module 5; M1-D5), with `sort_order` 10…90:

| Code | Name |
|---|---|
| FIR | FIR |
| INVESTIGATION_REPORT | Investigation Report |
| WITNESS_STATEMENT | Witness Statement |
| FORENSIC_REPORT | Forensic Report |
| CHARGE_SHEET | Charge Sheet |
| COURT_ORDER | Court Order |
| LEGAL_NOTICE | Legal Notice |
| EVIDENCE_RECORD | Evidence Record |
| OTHER | Other |

Only OTHER is a system category, and it can never be deactivated. The others can be renamed or deactivated by a Super Admin through `category:manage` (M1-D5).

**Inactive categories on existing documents are preserved:**
- `category_id` is a RESTRICT FK, and categories are never deleted.
- GD-2 requires an **active** category only for a new document.
- GD-3 checks activeness only when `category_id` **changes**.

So a document keeps its now-inactive category through every other update, archive and restore. It can't be *moved to* an inactive one.

### 2.2 `documents` (DB §4.14; DOC-002, 003, 007, 008, 017)

| Column | Type | Null | Default | Rules |
|---|---|---|---|---|
| id | uuid | NN | app-generated | PK; the Document ID (DOC-002) |
| case_id | uuid | NN | — | FK → cases (RESTRICT); **immutable** (DOC-003) |
| document_number | integer | NN | trigger | UQ `(case_id, document_number)`; CK ≥ 1; assigned by the database (§3.1) |
| title | varchar(300) | NN | — | CK non-blank, ≤ 300 code points |
| description | varchar(4000) | NULL | — | CK ≤ 4000 code points |
| category_id | uuid | NN | — | FK → document_categories |
| status | document_status | NN | `ACTIVE` | CK `(status = 'ARCHIVED') = (archived_at IS NOT NULL)` |
| current_version_id | uuid | NN | — | UQ. **Deferred composite FK** `(current_version_id, id)` → `document_versions(id, document_id)`, `DEFERRABLE INITIALLY DEFERRED` (DOC-017) |
| latest_version_number | integer | NN | 1 | CK ≥ 1 |
| created_by | uuid | NN | — | FK → users; the original uploader (DOC-008); immutable |
| created_at / updated_at | timestamptz(3) | NN | trigger | |
| archived_at | timestamptz(3) | NULL | trigger | |
| archived_by | uuid | NULL | — | FK → users; CK `(archived_by IS NULL) = (archived_at IS NULL)` |
| archive_reason | varchar(1000) | NULL | — | CK set exactly when archived; non-blank |
| row_version | integer | NN | 1 | Set by the trigger (`If-Match`) |

Also UQ `(id, case_id)`, the target of the composite FK from `case_events` (§2.5).

**Indexes:**
- `(case_id, status, created_at DESC)`;
- `(category_id)`;
- `(created_by, created_at DESC)`;
- GIN `(title gin_trgm_ops)`.

**Deletion:** never (Q-21). No DELETE grant, and a trigger also rejects DELETE and TRUNCATE for the owner (§4).

### 2.3 `document_versions` (DB §4.15; DOC-015, 016, 019, 020)

| Column | Type | Null | Default | Rules |
|---|---|---|---|---|
| id | uuid | NN | app-generated | PK; part of the storage key |
| document_id | uuid | NN | — | FK → documents (immediate) |
| version_number | integer | NN | — | CK ≥ 1; UQ `(document_id, version_number)` |
| storage_bucket | varchar(63) | NN | — | CK: S3 bucket-name syntax |
| storage_key | varchar(512) | NN | — | UQ `(storage_bucket, storage_key)`. **The guard requires exactly** `v1/cases/{case_id}/documents/{document_id}/versions/{id}`, built from the row's own ids (ST §5). Contains only UUIDs |
| storage_object_version_id | varchar(255) | **NN** (M1-D2) | — | The object store's version id from `promote()`. Reads are pinned to it. CK non-blank |
| original_filename | varchar(255) | NN | — | Sanitized for display. CK: ≤ 255 **bytes** (`octet_length`), non-blank, no control characters, no `/` or `\`. **Never used as a path** |
| file_extension | varchar(10) | NN | — | CK ∈ {pdf, jpg, jpeg, png, docx, doc} (D-2; M1-D4). **Metadata only:** the database checks what is recorded. It never sees the bytes, so the file signature, structure and content checks (V3–V8) stay the ingestion service's job (M2) |
| declared_mime_type | varchar(127) | NULL | — | What the client sent (informational only) |
| detected_mime_type | varchar(127) | NN | — | Recorded by the ingestion service from the **signature check**, never from the client. CK: consistent with `file_extension` (pdf → `application/pdf`; jpg, jpeg → `image/jpeg`; png → `image/png`; docx → the OOXML type; doc → `application/msword`) |
| size_bytes | bigint | NN | — | CK > 0. No upper bound in the database: `UPLOAD_MAX_BYTES` is configuration, and T-DOC-13 raises it |
| sha256 | char(64) | NN | — | CK `^[0-9a-f]{64}$` |
| scan_status | scan_status | NN | — | |
| scan_engine | varchar(100) | NULL | — | CK set exactly when `CLEAN` |
| scan_signature_version | varchar(100) | NULL | — | CK set exactly when `CLEAN` |
| scanned_at | timestamptz(3) | NULL | — | CK `(scan_status = 'CLEAN') = (scanned_at IS NOT NULL)` |
| **macro_present** | boolean | NN | false | **New (M1-D1).** ST §3.1: clean with macros → accepted, flagged, never previewed (D-3). Must equal the object's `preview=blocked` metadata |
| change_note | varchar(1000) | NULL | — | CK `version_number = 1 OR (change_note IS NOT NULL AND non-blank)` |
| uploaded_by | uuid | NN | — | FK → users (DOC-008) |
| uploaded_at | timestamptz(3) | NN | trigger | Database time (DOC-008) |

Also UQ `(id, document_id)`, the target of the composite FK from `documents`.

**Indexes:**
- `(sha256)` (duplicate detection, DOC-019 / D-4, joined to `documents.case_id`);
- `(uploaded_by, uploaded_at DESC)`;
- GIN `(original_filename gin_trgm_ops)`, for API §9 `q` matching on the current version's filename. Added now so M4 needs no migration.

**Immutability:** the app role has INSERT and SELECT only, and a trigger rejects UPDATE, DELETE and TRUNCATE for every role (§4, GD-5). A new version is always a new row with a new key (DOC-016).

### 2.4 `document_access_grants` (DB §4.16; Q-03, D-6)

| Column | Type | Null | Default | Rules |
|---|---|---|---|---|
| id | uuid | NN | `gen_random_uuid()` | PK |
| document_id | uuid | NN | — | FK → documents |
| grantee_user_id | uuid | NN | — | FK → users |
| granted_by | uuid | NN | — | FK → users |
| granted_at | timestamptz(3) | NN | trigger | |
| expires_at | timestamptz(3) | NN | — | CK `expires_at > granted_at`. The 1-hour minimum and the `GRANT_MAX_DAYS` (90) maximum are enforced by the application (D-6, Q-31), so they can change without a migration |
| reason | varchar(500) | NN | — | Non-blank |
| revoked_at | timestamptz(3) | NULL | trigger | |
| revoked_by | uuid | NULL | — | FK → users; CK `(revoked_at IS NULL) = (revoked_by IS NULL)` |
| revoke_reason | varchar(500) | NULL | — | CK set exactly when revoked; `MEMBER_REMOVED` for the M6 system path |
| expiry_recorded_at | timestamptz(3) | NULL | trigger | CK `expiry_recorded_at IS NULL OR expiry_recorded_at >= expires_at`; CK `revoked_at IS NULL OR expiry_recorded_at IS NULL` (a grant ends exactly once) |

**Indexes:**
- partial UQ `(document_id, grantee_user_id) WHERE revoked_at IS NULL AND expiry_recorded_at IS NULL`: at most one open grant;
- partial IX `(grantee_user_id)` with the same predicate (access checks);
- partial IX `(expires_at)` with the same predicate (the sweep);
- IX `(document_id, granted_at DESC)` (grant listing, all states).

### 2.4a Grant state machine: every transition is one atomic row update (review point 5)

**States** (derived from the columns; nothing else stores the state):

| State | Condition |
|---|---|
| OPEN | `revoked_at IS NULL AND expiry_recorded_at IS NULL`, and `expires_at > now()` |
| EXPIRED (not yet recorded) | `revoked_at IS NULL AND expiry_recorded_at IS NULL`, and `expires_at <= now()`. **Already gives no access:** every access check tests `expires_at > now()` |
| REVOKED | `revoked_at IS NOT NULL` (terminal) |
| EXPIRY RECORDED | `expiry_recorded_at IS NOT NULL` (terminal) |

**Transitions:** exactly two, each a single `UPDATE` of one row.

| Transition | Allowed when (GD-6, checked inside the UPDATE) |
|---|---|
| revoke | `OLD` has both end columns NULL **and** `expires_at > now()` |
| record expiry | `OLD` has both end columns NULL **and** `expires_at <= now()` |

**Why a grant can never be both revoked and expired:**
1. **CHECK (row level):** `revoked_at IS NULL OR expiry_recorded_at IS NULL`. No committed row can have both, whatever path wrote it.
2. **Terminal states:** GD-6 refuses any UPDATE whose `OLD` row already has an end column set (P0001). Nothing can re-open, re-revoke, or turn a revocation into an expiry.
3. **Exclusive time conditions:** revoke needs `expires_at > now()`; expiry needs `expires_at <= now()`. For any one transaction, `now()` is a fixed transaction timestamp, so at most one transition can apply.
4. **Concurrency:** a revoke and the sweep racing on the same grant both target one row.
   - PostgreSQL's row lock makes the second UPDATE wait.
   - Under READ COMMITTED it then re-reads the **committed** row (the "re-check" of `UPDATE … WHERE`), and the BEFORE trigger sees an `OLD` with an end column set.
   - So the second UPDATE either matches no row (the services and the sweep put `revoked_at IS NULL AND expiry_recorded_at IS NULL` in the `WHERE`) or is refused by GD-6. It never succeeds.
   - The sweep also uses `FOR UPDATE SKIP LOCKED` (AD-16), so two sweeps never record the same grant twice (T-GRANT-07).
5. **Atomic with its audit row:** each transition runs in one transaction together with its `audit_events` row (`document.grant_revoke` / `document.grant_expired`). If the audit insert fails, the transition rolls back.
6. **Re-grant after expiry:** the partial UQ still counts an expired-but-unrecorded grant as open. The create transaction must record the old expiry first, then insert the new grant, in one transaction (T-GRANT-08).

### 2.4b Cross-case references are impossible (review point 4)

| Reference | Enforced by | Effect |
|---|---|---|
| `documents.case_id` → `cases.id` | FK (RESTRICT) + GD-3 immutability | A document belongs to exactly one existing case and can never move |
| `document_versions.document_id` → `documents.id` | FK | A version belongs to exactly one document. It has **no case column of its own**, so its case is always its document's case: there is nothing to mismatch |
| `documents (current_version_id, id)` → `document_versions (id, document_id)` | Composite FK (deferred, §8a) | The current version must be a version **of the same document**, so of the same case. A version of another document, from this or any other case, is refused |
| `document_versions.storage_key` | GD-4 (equality with the canonical key built from the document's `case_id`, the `document_id` and the version `id`) | The object key cannot name another case's or document's path |
| `case_events (related_document_id, case_id)` → `documents (id, case_id)` | Composite FK | A case history row can only name a document of that case |
| `document_access_grants.document_id` → `documents.id` | FK | A grant names one existing document; it has no case column, so its case is the document's |
| Grantee and granter belong to **the document's** case | **GD-6 trigger, not an FK** | An FK can't express "an effective member of the same case". GD-6 checks that the grantee is an effective RESTRICTED_VIEWER and the granter an effective LEAD **of the document's case**, under `FOR SHARE` locks |
| `audit_events` | Not enforced | Audit has **no FKs by design** (it must survive anything). Its `case_id`, `document_id` and `document_version_id` are written by the services from the locked rows |

### 2.5 `case_events` (Phase 7 table; altered)

- **New column:** `related_document_id uuid NULL`. A **composite FK** `(related_document_id, case_id)` → `documents(id, case_id)` makes a history row point only at a document of the **same case**. When the column is NULL the FK isn't checked (MATCH SIMPLE).
- **Event types:** the CHECK is widened with the 5 types in DATABASE_DESIGN §4.12: `DOCUMENT_ADDED`, `DOCUMENT_VERSION_ADDED`, `DOCUMENT_UPDATED`, `DOCUMENT_ARCHIVED`, `DOCUMENT_RESTORED`.
- **New CHECK:** `(event_type LIKE 'DOCUMENT\_%') = (related_document_id IS NOT NULL)`.
- **Not in case history (unchanged design):**
  - preview and download: audit only, read through access history;
  - grant events: audit only. RESTRICTED_VIEWERs can't read history, and grant reasons may carry court-order references.
- **Grant:** INSERT on `related_document_id` for the app. The existing append-only trigger is unchanged.
- **Index:** `(related_document_id, id DESC) WHERE related_document_id IS NOT NULL`.

## 3. Database-assigned values

### 3.1 Per-case document number (Q-19): gap-free and concurrency-safe (review point 1)

**No PostgreSQL sequence is used.** A sequence is not transactional: `nextval` is never rolled back, so a failed upload would leave a gap. Instead, the number is computed under a lock by the BEFORE INSERT trigger GD-2:

```sql
-- inside documents_guard_insert(), PL/pgSQL, VOLATILE (the default for trigger functions)
PERFORM 1 FROM cases WHERE id = NEW.case_id FOR UPDATE;           -- statement 1: take the case row lock
SELECT coalesce(max(document_number), 0) + 1 INTO NEW.document_number
  FROM documents WHERE case_id = NEW.case_id;                     -- statement 2: a new snapshot
```

**Why it is gap-free and safe:**

| Property | Argument |
|---|---|
| **Mutual exclusion** | Every document INSERT for case C runs statement 1 first. The row lock on C is held until the inserting transaction commits or rolls back, so two transactions can't be between statement 1 and commit for the same case at once |
| **Sees the previous winner** | The backend runs in READ COMMITTED (Prisma's default; the services set no other isolation level). In a VOLATILE PL/pgSQL function **each statement takes a fresh snapshot**. After waiting on the lock, statement 2 sees the number the previous transaction committed, and computes the next one |
| **No gap on rollback** | If the lock holder rolls back, its row never existed. The waiter computes the same number again, so nothing is skipped. No sequence is involved |
| **No gap later** | Documents are never deleted (no DELETE grant; GD-5 refuses DELETE and TRUNCATE) and `document_number` is immutable (GD-3). A number, once committed, stays |
| **No duplicate, ever** | UQ `(case_id, document_number)` is the backstop. In REPEATABLE READ or SERIALIZABLE (not used by the app, possible from psql), statement 2's snapshot could miss a concurrent commit. The result is a **unique violation** (an error, the insert fails, nothing is written), never a duplicate or a gap |
| **Cost** | `max()` reads the UQ index backwards: one index probe. Uploads in **one** case are serialized at commit; other cases are unaffected |
| **Lock compatibility** | The services already lock the case `FOR UPDATE` first (Phase 7 lock order), so the trigger's lock is re-entrant and adds no new ordering. The app role has the UPDATE privilege on `cases` that `FOR UPDATE` requires |

**Demonstration (T-DB-60):**
1. 20 concurrent transactions insert a document into the same case, each with a short `pg_sleep` after the insert. A random third of them roll back.
2. The committed numbers must be exactly 1…k with no gap and no duplicate (k = the number committed).
3. Repeat 5 times across 3 cases at once.
4. **Isolation variant:** the same race under REPEATABLE READ must yield only successes and unique-violation errors, never a duplicate.

### 3.2 Versions

- The service allocates `latest_version_number + 1` while holding the document row lock (DOC-017).
- In one transaction, it inserts the version row, then updates `documents.current_version_id` and `latest_version_number`.
- GD-7 (§4) checks the result at commit.

## 4. Database guards

These are the second line of defence behind the services, following the Phase 7 conventions:
- **SQLSTATEs:** `23514` for a refused state or eligibility rule; `P0001` for immutability and append-only violations.
- **Error messages** name the rule.
- **Locking:** rows a guard depends on are read `FOR SHARE`, except the case lock in §3.1.
- **Lock order** everywhere:
  1. case;
  2. document;
  3. category, departments, users, memberships and role assignments.

  This is the order Phase 7 services already use, so it adds no deadlock cycle with Phase 6 user and department deactivation (§7, R-3).

**Helper `case_member_effective_role(case_id, user_id) → case_role`** (plpgsql, invoker):
- **What it returns:** the user's **effective** case role, or NULL. "Effective" is AZ §6.3, exactly what G-6 checks at insert:
  - an open `case_members` row;
  - the user is ACTIVE;
  - the via-department is ACTIVE;
  - the user has an ACTIVE membership there;
  - the user holds an unrevoked role there that is eligible for the case role through `case_role_eligible` (cross-department pairings included).
- **Locking:** reads `FOR SHARE`.
- **Parity:** its result must match the backend's `caseAccess` effectiveness (parity test, §8).

| Guard | Fires | Rules |
|---|---|---|
| **GD-1 `document_categories_before_write`** | BEFORE INSERT OR UPDATE | Same as the case category guard: `id`, `code`, `is_system` and `created_at` immutable; sets the timestamps |
| **GD-2 `documents_guard_insert`** | BEFORE INSERT ON documents | <ul><li>Locks the case `FOR UPDATE`.</li><li>The case is not CLOSED; archived cases are always CLOSED (Q-04, AZ §7.2).</li><li>The owning department is ACTIVE (C-9).</li><li>The category is active.</li><li>`created_by` has an effective role of LEAD_INVESTIGATOR, INVESTIGATOR or CONTRIBUTOR (`document:upload`, AZ §7.1). A DA (non-member), REVIEWER or RESTRICTED_VIEWER is refused.</li><li>`status = ACTIVE`; archive fields NULL; `latest_version_number = 1`.</li><li>Sets `document_number` (§3.1), the timestamps and `row_version := 1`.</li></ul> |
| **GD-3 `documents_guard_update`** | BEFORE UPDATE ON documents | <ul><li>(a) `id`, `case_id`, `document_number`, `created_by` and `created_at` are immutable.</li><li>(b) The case is not CLOSED: no metadata edit, new version, archive or restore on a CLOSED or archived case (AZ §7.2).</li><li>(c) The owning department is ACTIVE (C-9).</li><li>(d) **ARCHIVED document:** the only permitted change is **restore** (→ ACTIVE, archive fields cleared, nothing else changed).</li><li>(e) **Archive:** ACTIVE → ARCHIVED with `archived_by` and `archive_reason` set, nothing else changed; `archived_at := now()`.</li><li>(f) **New version:** `latest_version_number` rises by exactly 1, together with `current_version_id`, and only while ACTIVE. It never decreases.</li><li>(g) A changed `category_id` must be active.</li><li>(h) Sets `updated_at` and `row_version := OLD + 1`.</li></ul> |
| **GD-4 `document_versions_guard_insert`** | BEFORE INSERT ON document_versions | <ul><li>The document exists and is ACTIVE.</li><li>Its case is not CLOSED; the owning department is ACTIVE.</li><li>`storage_key` equals the canonical key built from `case_id`, `document_id` and `id` (ST §5).</li><li>`uploaded_by` has an effective role of LEAD_INVESTIGATOR, INVESTIGATOR or CONTRIBUTOR.</li><li>**Contributor rule:** for `version_number ≥ 2` with an effective CONTRIBUTOR, `uploaded_by = documents.created_by` (AZ §7.3).</li><li>Sets `uploaded_at := now()`.</li></ul> |
| **GD-5 immutability / no deletion** | BEFORE UPDATE OR DELETE ON document_versions; BEFORE DELETE ON documents and document_access_grants; BEFORE TRUNCATE on all three | Always rejects (P0001), **also for the owner**. The ST §11 restore re-map is the documented owner-only exception: trigger disabled inside one transaction, re-enabled, audited (Phase 10 runbook) |
| **GD-6 `document_access_grants_guard`** | BEFORE INSERT OR UPDATE | **INSERT:** <ul><li>The document is ACTIVE.</li><li>The case is not CLOSED (Q-32: no access-expanding action on a closed case).</li><li>The owning department is ACTIVE.</li><li>The grantee has an effective RESTRICTED_VIEWER role in the document's case.</li><li>`granted_by` has an effective LEAD_INVESTIGATOR role (Q-30: only the lead creates).</li><li>Revocation and expiry fields are NULL.</li><li>Sets `granted_at := now()`.</li></ul>**UPDATE:** <ul><li>Only ending an open grant, exactly once:<ul><li>**revoke:** `revoked_by` and `revoke_reason` set, allowed only while `expires_at > now()`; `revoked_at := now()`;</li><li>**record expiry:** allowed only when `expires_at <= now()`; `expiry_recorded_at := now()`.</li></ul></li><li>All other columns unchanged (column grants as well).</li><li>Revocation is allowed on CLOSED and archived cases (Q-32) **and while the owning department is INACTIVE (M1-D3, modified):** GD-6 has no case-state or department-status condition on revocation, because revoking reduces access.</li><li>Who may revoke (an effective LEAD or INVESTIGATOR, Q-30) is decided by `DocumentPolicy` in M6, which also writes the `document.grant_revoke` audit row in the same transaction. The database does not repeat that actor check, because the M6 member-removal path legitimately revokes as the removing DA or LEAD.</li><li>Expiry recording is always allowed, independently of the case and department state (bookkeeping by the SYSTEM sweep). Access already ends at `expires_at` whether or not the expiry was recorded.</li></ul> |
| **GD-7 `documents_versions_consistent`** | CONSTRAINT TRIGGER, AFTER INSERT OR UPDATE ON documents and AFTER INSERT ON document_versions; DEFERRABLE INITIALLY DEFERRED | At commit, for every touched document: <ul><li>the current version has `version_number = latest_version_number`;</li><li>the versions are exactly 1…`latest_version_number`, with no gap;</li><li>version 1 was uploaded by `documents.created_by`.</li></ul> |
| **GD-8 `case_events` check** | (CHECK + composite FK, §2.5) | A document history row names a document of the same case |
| **GD-9 `removed_viewer_has_no_open_grant`** (M1-D6) | CONSTRAINT TRIGGER AFTER UPDATE ON case_members; DEFERRABLE INITIALLY DEFERRED | When a RESTRICTED_VIEWER row is closed, at commit that user has **no open grant** on any document of that case. This backs the M6 rule "removing a viewer revokes their grants in the same transaction" (AZ §7.1) |

## 4a. Which database roles these protections cover (review point 2)

Database protections are layered: privileges, then constraints, then triggers. Each layer covers a different set of roles. **The triggers do not protect against the table owner or a superuser who sets out to bypass them.**

| Role | What it can't do | What it **can** still do |
|---|---|---|
| **`abhilekh_app`** (runtime; every application request) | **Fully covered.** No DELETE, TRUNCATE or UPDATE on `document_versions` (privileges). Only the granted columns elsewhere. Every guard fires; CHECKs, FKs and unique indexes apply. As a non-owner it can't `ALTER TABLE … DISABLE TRIGGER`, drop or replace functions, or drop constraints. `session_replication_role` (which skips triggers) can be set only by a superuser | Exactly the DML the guards allow |
| **`abhilekh_owner`** (migrations only; never used by the running app) | Guards fire for its ordinary DML too, so an **accidental** `DELETE`/`UPDATE`/`TRUNCATE` is refused (GD-5) | **Deliberate bypass:** as the table owner it can disable or drop triggers, drop CHECKs and FKs, or alter the tables. The documented ST §11 restore re-map uses exactly this, as an audited owner procedure |
| **Superuser** (`postgres` in the containers) | Nothing reliably | Everything, including `SET session_replication_role = replica` (skips triggers and FK enforcement) |
| `abhilekh_shadow`, test-harness connections | — | Only on the shadow and isolated test databases, never on dev or production data |

**What this means for evidence:**
- The database layer protects evidence *metadata* against the application and its bugs or compromise, which is the threat the design targets.
- Against a privileged database operator it gives **no guarantee**. That remains the residual risk stated in ST §12, addressed operationally:
  - owner and superuser credentials are kept out of the application environment;
  - backups are kept separately;
  - V2 adds external anchoring.
- The **bytes** have an independent layer: Object Lock GOVERNANCE retention in the object store, which the app identity can't bypass. The ops identity can, only through the documented procedure.
- No document claims that triggers make the data tamper-proof.

**Deliberately not in the database:**
- the grant duration limits (configuration, Q-31);
- the upload size limit;
- who may archive, edit metadata or revoke: AZ §7.1 permissions, enforced by `DocumentPolicy` (M3–M6);
- RESTRICTED_VIEWER visibility in listings;
- error codes such as `CASE_READ_ONLY` or `VERSION_CONFLICT`: the database blocks the same changes, but the services produce the codes.

## 5. Database permissions (`abhilekh_app`)

Start with `REVOKE ALL` on every new table and function, then grant:

| Object | Grants |
|---|---|
| document_categories | SELECT, INSERT; UPDATE (`name`, `description`, `is_active`, `sort_order`) |
| documents | SELECT, INSERT; UPDATE (`title`, `description`, `category_id`, `status`, `current_version_id`, `latest_version_number`, `archived_by`, `archive_reason`). The trigger sets the rest. **No DELETE or TRUNCATE** |
| document_versions | SELECT, INSERT (every column except `uploaded_at`, which the trigger sets). **No UPDATE, DELETE or TRUNCATE** |
| document_access_grants | SELECT, INSERT; UPDATE (`revoked_by`, `revoke_reason`, and `revoked_at` / `expiry_recorded_at` as markers, overwritten with `now()` by the trigger). **No DELETE or TRUNCATE**. `expires_at`, `document_id` and `grantee_user_id` can never change (T-GRANT-10) |
| case_events | Adds INSERT (`related_document_id`) |
| Functions | `REVOKE ALL … FROM PUBLIC` on every new function. `EXECUTE` to the app only on `case_member_effective_role` (called by guards as the invoker), the same pattern as `case_role_eligible` in Phase 7 |

**Locking needs privileges (R-2):** `SELECT … FOR SHARE/UPDATE` requires an UPDATE privilege on the locked table. The guards never lock `document_versions` (it is immutable, so nothing needs locking). Every other table they lock already carries a column UPDATE grant.

**No grant to `abhilekh_owner`'s runtime path:** the owner remains migration-only.

## 6. Review against approved decisions and Phase 7 database rules

| Rule | How M1 respects it |
|---|---|
| D-2 (formats) | Extension and MIME allow-list CHECK (M1-D4); size > 0, no database upper bound |
| D-3 (preview) | `macro_present` stored (M1-D1); the inline rule itself is enforced at M5 |
| D-4 (duplicates) | `sha256` index; no uniqueness on the hash, so duplicates are allowed |
| D-5 / Q-21 (no deletion) | No DELETE grant; GD-5 also refuses the owner |
| D-6 (grants) | Expiry mandatory (NN + CK); one open grant (partial UQ); only an effective LEAD creates; only an effective RV receives; ends once; covers all versions (no version column, Q-35) |
| D-1 / D-7 (provider, retention) | No provider- or retention-specific column; the key and the object version id are provider-neutral |
| D-10 | No verification table or action. V2 adds a separate table referencing `document_versions(id, sha256)` |
| D-12 | Phase 7 committed (`069a037`) |
| Q-04 / AZ §7.2 (closed cases read-only) | GD-2, GD-3, GD-4 and GD-6 refuse every access-expanding change on a CLOSED or archived case; revoking a grant stays possible (Q-32) |
| C-9 / D-3 / D-17 (inactive department) | GD-2, GD-3, GD-4 and GD-6 (insert) refuse access-expanding changes while the owning department is INACTIVE. **Grant revocation and expiry recording stay possible** (M1-D3, modified: access-reducing). The effective-role helper refuses an INACTIVE via-department |
| Q-02 (cross-department pairings) | The helper reuses `case_role_eligible`, the Phase 7 function with the parity test T-DB-44 |
| G-4…G-7 (Phase 7 guards) | Not modified. GD-* follow the same structure, SQLSTATEs and `FOR SHARE` pattern |
| `case_events` append-only (Phase 7) | The trigger is kept; the column is added with `ALTER TABLE … ADD COLUMN` (no rewrite; metadata-only for a nullable column) |
| Phase 6 deactivation (D-15) | Phase 6 flows don't touch document rows. A deactivated uploader's rows stay; access ends through effectiveness (P-11, next request) |
| Audit design | No audit schema change. Actions such as `document.upload` fit the existing CHECK; the metadata size limit (32 KiB) applies |
| Grants model (P6/P7) | Owner-only DDL; column-level UPDATE; identity sequences not granted |

## 7. Risks

| # | Risk | Mitigation |
|---|---|---|
| R-1 | **Prisma 7.10.1 can't declare `DEFERRABLE`** (§8a). Declaring the `documents → document_versions` relation could produce a non-deferrable FK or permanent drift (as the B-tree opclass did in Phase 7) | **Verify offline before writing the migration** (`prisma validate` and `migrate diff --from-empty` on a scratch schema; no database), as in Phase 7 §9. Fallback: declare the FK in Prisma and add `ALTER TABLE … ALTER CONSTRAINT … DEFERRABLE INITIALLY DEFERRED` in Part 2, if diff ignores deferrability; otherwise keep the FK hand-written and enforce it with the GD-7 deferred trigger only. The result is reported in the M1 report |
| R-2 | `FOR SHARE` needs an UPDATE privilege | Guards never lock `document_versions`; T-DB tests run as `abhilekh_app` |
| R-3 | Deadlocks with Phase 6 deactivation or Phase 7 member changes | One lock order (§4). A concurrency test repeats T-DB-43 for uploads during user and department deactivation |
| R-4 | The format CHECK makes a new file format need a migration | Intended (formats are a security decision, D-2); recorded |
| R-5 | Trigger cost on uploads | A handful of indexed lookups per insert; uploads are I/O-bound by the object store |
| R-6 | Altering a Phase 7 table (`case_events`) | Additive only (nullable column, widened CHECK, new FK). The Phase 7 suites must stay green; the schema-only diff of Phase 4–7 objects must show only these changes |
| R-7 | The owner and superusers can bypass every database protection (§4a) | Accepted residual risk, as in Phases 6–7: credentials separated from the app, backups, ST §12 wording, V2 anchoring. Never described as tamper-proof |
| R-8 | `pg_trgm` index on filenames | The extension already exists (Phase 7); the shadow database can create it |

## 8. Migration strategy

1. **One migration** `20261210000000_documents`:
   - **Part 1:** Prisma-generated DDL (enums, tables, FKs, indexes Prisma can express).
   - **Part 2:** hand-written, in a block like Phase 7's: CHECKs, partial and expression indexes, deferrable FKs, functions, triggers GD-1…GD-9, the `case_events` changes, grants, the seed, and function hygiene.
   - It runs in one transaction (Prisma's default for PostgreSQL).
2. **Prisma models:** `DocumentCategory`, `Document`, `DocumentVersion` and `DocumentAccessGrant`, plus the `CaseEvent.relatedDocument` relation. Trigger-set fields keep Prisma defaults for typing.
3. **Gates**, on the **isolated test databases only**, through the guarded launcher:

   | Gate | Check |
   |---|---|
   | M-6 atomicity | A new test `00c-phase8-migration-atomicity.test.ts`: a deliberately broken copy fails as a whole and leaves no object; recorded failed, then marked rolled back. **Run before applying** (afterwards it skips by design, like GATE-3 and M-3) |
   | M-7 apply | `database-migrate-deploy` and `sa-isolation-migrate-deploy`, then both `migrate-status` suites |
   | M-8 drift | `database-drift` and `database-migration-diff` both empty |
   | M-9 Phase 4–7 unchanged | `pg_dump --schema-only` diff of pre-existing objects shows only the §2.5 `case_events` changes |
   | M-10 data | Phase 5–7 row counts on the test database unchanged |

4. **Rollback and recovery:**
   - There are no down-migrations (project convention).
   - A failed apply leaves nothing behind (M-6).
   - A defect found after applying to the **test** database is fixed forward with a new migration; applied migrations are never edited.
   - The development database is not touched. Its migration needs your separate approval later, with SQL, effects, backup and restore plan, as in Phases 6–7.

## 8a. The deferred current-version FK with Prisma 7.10.1, and drift verification (review point 3)

**The facts:**
- Prisma's schema language has **no `deferrable` attribute**: `@relation` takes only `fields`, `references`, `onDelete`, `onUpdate` and `map`. So the Prisma-generated `ADD CONSTRAINT … FOREIGN KEY` is created as `NOT DEFERRABLE`.
- `prisma migrate diff`, used by `database-drift` and `database-migration-diff`, builds its picture of each FK from columns, referenced columns, `ON DELETE`/`ON UPDATE` and the constraint name. Whether it also compares deferrability is **not something this design assumes**: gate M-8 measures it (below).

**Plan A (preferred: the FK stays visible to Prisma):**
1. In `schema.prisma`, declare the relation normally:
   - on `Document`: `currentVersion DocumentVersion @relation("CurrentVersion", fields: [currentVersionId, id], references: [id, documentId], onDelete: Restrict, onUpdate: Restrict, map: "documents_current_version_fk")`;
   - on `DocumentVersion`: `@@unique([id, documentId])`.
2. Prisma's Part 1 SQL creates the FK, not deferrable.
3. Hand-written Part 2 adds, in the same migration and transaction: `ALTER TABLE "documents" ALTER CONSTRAINT "documents_current_version_fk" DEFERRABLE INITIALLY DEFERRED;`. PostgreSQL allows changing only deferrability with `ALTER CONSTRAINT`; there is no drop or re-create, and no window without the FK.
4. **The app inserts in this order inside one interactive transaction:**
   1. `documents` (with `current_version_id` = the pre-generated version UUID);
   2. `document_versions`.

   The FK is checked at COMMIT. Prisma's nested `create` is **not** used for this pair, because its insert order is Prisma's choice. The M3 service uses explicit `tx.document.create` then `tx.documentVersion.create`.

**Drift verification (gate M-8)** runs on the isolated stack. The migration-diff check runs **before** the test databases are migrated (it uses the shadow database only); the other three run after applying:

| Check | Command (existing suites) | Pass condition |
|---|---|---|
| Migrations vs schema | `database-migration-diff` (`migrate diff --from-migrations … --to-schema …`, shadow database) | Empty ("This is an empty migration") |
| Database vs schema | `database-drift` (`migrate diff --from-url <test DB> --to-schema … --exit-code`) | Exit 0 |
| Deferrability really present | New T-DB-53b, querying `pg_constraint` (no Prisma involved) | `condeferrable = true AND condeferred = true` for `documents_current_version_fk` |
| Behaviour | T-DB-53 | A document inserted before its version commits; one with no version is refused **at commit**, not at insert |

**Decision point (reported, not assumed):** if M-8 shows that Prisma reports drift because of the deferrability, Plan A is not used. Instead:
- **Plan B:** the relation is left out of `schema.prisma` (`currentVersionId` stays a plain `String @db.Uuid`), and the FK is not created. The same invariant is enforced by GD-7, the deferred constraint trigger already in this design: at commit the current version exists, belongs to the document and has the latest number. Versions can never be deleted (GD-5), so the pointer can't dangle later. Prisma ignores triggers, so Plan B can't drift.
- I would stop and show you the M-8 output before switching.

Plan A is preferred because a real FK is also visible to tools and documentation. **GD-7 is present under both plans**, so the invariant never depends on Prisma.

**Ongoing risk:** a future Prisma migration that re-creates this FK (for example after an `onDelete` change) would silently drop the deferrability. T-DB-53b runs in every database suite, so it would catch that immediately.

## 9. Test plan

**Database tests:** `database/test/08-phase8-documents.test.ts`, run as `abhilekh_app` unless stated, using synthetic rows only.

| ID | Scenario |
|---|---|
| T-DB-50 | Schema: enums equal the TS constants (added in M3), tables and objects exist, 9 categories seeded, no `bytea` column anywhere |
| T-DB-51 | CHECKs: lengths in code points, filename bytes and characters, extension and MIME pairs, sha256 format, scan fields, change note, archive fields, grant end fields |
| T-DB-52 | Uniqueness: document numbers, version numbers, storage key, one open grant; `(id, case_id)` and `(id, document_id)` targets |
| T-DB-53b | `pg_constraint`: `documents_current_version_fk` (Plan A) is `DEFERRABLE INITIALLY DEFERRED`; the composite FKs of §2.4b exist with the expected columns |
| T-DB-53 | Deferred FK and GD-7: a document without a version can't commit; a current version from another document is refused; a version gap is refused; v1 by someone other than the creator is refused; a correct new version commits |
| T-DB-54 | GD-2 grid: case states (NEW…PENDING, CLOSED, archived) × department ACTIVE/INACTIVE × uploader (LEAD, INVESTIGATOR, CONTRIBUTOR, REVIEWER, RV, DA non-member, ineffective member: revoked role, ended membership, inactive via-department, deactivated user) |
| T-DB-55 | GD-3: immutables; archive and restore rules; no edit while archived; no change on a CLOSED case or under C-9; version bump +1 only; `row_version` |
| T-DB-56 | GD-4: canonical key enforced (wrong case, document or version id; extra path); contributor own-document rule; archived document refused |
| T-DB-57 | GD-5: UPDATE/DELETE/TRUNCATE refused for the app, and for the owner's ordinary DML (accidental-change protection only, §4a); the app can't disable triggers or set `session_replication_role` |
| T-DB-58b | Grant transitions (§2.4a): revoke vs record-expiry by time; both end columns never set; a terminal grant can't change; **concurrent revoke and sweep on one grant → exactly one end**; revocation succeeds on a CLOSED case, an archived case and with the owning department INACTIVE (M1-D3); expiry recording likewise |
| T-DB-58 | GD-6: grant insert grid (grantee RV effective or not, granter LEAD or not, case and document states); ends exactly once; revoke vs expiry timing; column grants (app can't change `expires_at`, document or grantee: T-GRANT-10) |
| T-DB-59 | GD-9: closing an RV member row with an open grant fails at commit; revoke and remove in one transaction commits |
| T-DB-60 | Gap-free numbering (§3.1): 20 concurrent inserts with random rollbacks, 5 rounds × 3 cases → committed numbers exactly 1…k; REPEATABLE READ variant → only unique violations, never duplicates; two parallel version inserts → one wins (UQ) |
| T-DB-61 | Concurrency with Phase 6: uploads during user deactivation and department deactivation (no deadlock; outcomes per the commit order) |
| T-DB-62 | Grants: exact table and column privileges for the new tables, function EXECUTE hygiene, owner-only DDL, identity sequences |
| T-DB-63 | Parity: `case_member_effective_role` equals the backend effectiveness rule over the persona grid (as T-DB-44) |
| T-DB-64 | `case_events`: the new types need a related document of the same case; old types refuse one; append-only kept |
| T-DB-65 | Bypass attempts by the runtime role with raw SQL (disable trigger, delete, retarget `current_version_id`, rewrite a version, extend a grant) are refused |
| T-DB-66 | The Prisma 7 client as `abhilekh_app` creates a document and its v1 in one transaction and reads back the trigger-set values |

**Regression**, one suite at a time:
- `database-typecheck` and `database` (all 49 existing tests plus the new ones);
- `backend-typecheck`, `backend-unit` and `backend-e2e` (with real Keycloak);
- `backend-e2e-sa-isolation`.

The regenerated Prisma client must not change Phase 5–7 behaviour.

## 10. Acceptance criteria

1. Every T-DB-50…66 test passes on the isolated test database. All 47 existing database tests still pass; the GATE-3, M-3 and M-6 atomicity tests are skipped by design after their migrations are applied, and reported as such.
2. Gates M-6…M-10 pass; drift and migration diff are empty; both test databases report up to date.
3. Backend typecheck, unit, full e2e (real Keycloak) and SA isolation all pass, unchanged.
4. R-1's outcome (how deferrability is expressed) is verified and reported.
5. The development database, Docker, Keycloak and storage are untouched; nothing is staged or committed.
6. DATABASE_DESIGN, TRACEABILITY (DOC-002, 003, 007, 008, 009, 015, 016, 017) and the M1 report are updated to the implemented behaviour.

## 11. Decisions (your answers, 2026-12-10)

| # | Question | Your decision | Where reflected |
|---|---|---|---|
| M1-D1 | Add `document_versions.macro_present` | **Approved** | §2.3 |
| M1-D2 | `storage_object_version_id` NOT NULL | **Approved** | §2.3 |
| M1-D3 | Manual grant revocation while the owning department is INACTIVE | **Modified:** revocation **must remain possible** when the owning department is inactive, for an actor who is otherwise authorized. It reduces access and must not be blocked by department inactivity alone. Mandatory authorization checks and audit recording are kept. Expiry continues independently | §4 GD-6 (no department or case-state condition on revoke or expiry). **M6 requirement recorded:** under C-9 / U-1, Phase 7 treats a member whose via-department is INACTIVE as read-only (writes get 409 `DEPARTMENT_INACTIVE`). `DocumentPolicy` must therefore exempt `document.grant:revoke`: allow it for an effective-or-read-only LEAD or INVESTIGATOR of the case, still audited |
| M1-D4 | Format allow-list in the database | **Approved with clarification:** the database enforces the allowed format *metadata* (extension and detected MIME pair); file signature and content validation stay with the ingestion service | §2.3 |
| M1-D5 | Seed 9 categories; OTHER protected; inactive categories preserved on existing documents | **Approved** | §2.1 |
| M1-D6 | GD-9 removed Court Authority check | **Approved** | §4 |
| M1-D7 | 5 `DOCUMENT_*` case-history events; grants, preview and download in the audit trail only | **Approved** | §2.5 |

**Still needed:** your final approval of this revised M1 design. After that, M1 implementation follows §8 and §8a, starting with the offline Prisma check and the M-6 atomicity test, on the isolated test databases only.

## 12. Implementation notes (2026-12-10)

Refinements made while implementing revision 2. None changes an approved decision; each is covered by a test.

| # | Design text | Implemented | Why | Test |
|---|---|---|---|---|
| I-1 | §8a: Prisma's behaviour with a deferrable FK was to be measured | **Plan A works.** Prisma 7.10.1 declares the composite relation if the version side is one-to-many (`currentOf Document[]`); Part 2 makes it `DEFERRABLE INITIALLY DEFERRED`; `migrate diff` (shadow) and the drift check both report **no difference** | Measured, not assumed (R-1) | M-8; T-DB-53b |
| I-2 | §5: UPDATE grants on the columns the app sets; "the trigger sets the rest" | As Phase 7: the UPDATE grants also include the trigger-maintained `archived_at`, `updated_at`, `row_version` (documents) and `updated_at` (categories); versions get table-level INSERT (including `uploaded_at`) | Prisma's `@updatedAt` and `@default(now())` always send those columns; the triggers overwrite what is sent | T-DB-55 (`row_version = 77` becomes 2), T-DB-62 |
| I-3 | GD-6: revocation actor checked only by `DocumentPolicy` (M6) | **Also in the database** (approval condition 1): a manual revoke needs an ACTIVE LEAD_INVESTIGATOR or INVESTIGATOR of the case, effective or read-only **only** because the department is INACTIVE; a `MEMBER_REMOVED` revoke must be made by the person who closed the grantee's RESTRICTED_VIEWER row **in the same transaction** | The M1-D3 exception must not become a general bypass | T-DB-58b, T-DB-59 |
| I-4 | Helper `case_member_effective_role(case_id, user_id)` | Third argument `include_inactive_department`: `false` everywhere except the revocation path | Implements I-3 with the same rule as the backend's `READ_ONLY` eligibility | T-DB-63 (parity for both modes) |
| I-5 | §2.2/§2.3: ids "app-generated" | No database default on `documents.id` and `document_versions.id`: Prisma requires the app to send them | The storage key is built from them before the insert | T-DB-66 |
| I-6 | GD-6 timing | Both grant transitions compare with the transaction time rounded to the column precision (`timestamptz(3)`) | Keeps revoke and record-expiry mutually exclusive at millisecond boundaries | T-DB-58b |

**Requirements for later milestones found during M1:**
- **M3 (upload and versions):** take the case row `FOR UPDATE` first in every document transaction (lock order §4). A transaction that took only a share lock on the case (for example by adding a member) and then uploads would upgrade its lock and can deadlock with a twin transaction. Insert the document, then its version, as separate statements (never Prisma's nested create for this pair).
- **M6 (grants):** compute `expires_at` and its limits (1 hour, `GRANT_MAX_DAYS`) from the **database** clock (`now()`), and add `revoked_at IS NULL AND expiry_recorded_at IS NULL` to every ending `UPDATE`. The guards compare with the database's `now()`; the host and the database container clocks can drift apart.
- **M6 (member removal):** close the RESTRICTED_VIEWER row, then revoke its grants with `revoke_reason = 'MEMBER_REMOVED'` as the same actor, in one transaction (GD-6, GD-9). Expired-but-unrecorded grants are recorded, not revoked.

