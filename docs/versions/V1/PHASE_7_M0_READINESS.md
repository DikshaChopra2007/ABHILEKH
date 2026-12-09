# Phase 7 (Case Management): M0 readiness report

**Date:** 2026-12-08 · **Status:** M0 inspection complete. **No code, schema or test was changed.** The four open decisions in §6 were **decided by the product owner on 2026-12-08** (all as recommended). Next: the M1 schema and audit design.

## 1. Starting point

**Repository:**
- Branch `main`, HEAD `96933d1` (Phase 6, accepted).
- Not staged or committed: the dev-database migration record (`DEV_DATABASE_PHASE6_MIGRATION.md`), the `PROJECT_STATUS.md` status update, and the corrected development-database note in `docs/versions/V1/CLAUDE.md` (§9.1 and §13). Every other rule in that file is unchanged.

**Development database:** Phase 6 schema, 4 migrations, verified against the test database (2026-12-08).

**Documents:**
- `docs/product/PRODUCT_ROADMAP.md` and `FEATURES.md` don't exist; `docs/product/` holds only `prd.md`. There is no root `CLAUDE.md`.
- **Approval status of the case design:**
  - **Approved:** the case-role matrix, eligibility, state gating and the lifecycle state machine (AUTHORIZATION_DESIGN §6.3, §7.1, §7.2 and §8; Q-01…Q-04, 2026-12-03).
  - **Still PROPOSED:** the case tables (DATABASE_DESIGN §4.8–§4.12), the case API (API_DESIGN §5, §7, §8) and the case audit catalogue (AUDIT_AND_SECURITY_DESIGN §2.2).
  - As in Phase 6 (M0b), M1 produces a column-level schema and audit design for approval.

## 2. What Phase 6 already provides (reused, not rebuilt)

| Foundation | Where | Use in Phase 7 |
|---|---|---|
| `case:*` and `case.*:*` permission constants, scope `CASE` | `security/authorization/permissions.ts` | Route `@RequirePermission` |
| `case:create` on `INVESTIGATING_OFFICER` (DEPT) | `permission-matrix.ts` | Creation check in the named department |
| `CASE_ROLE_MATRIX`, DA non-member permissions | `case-role-matrix.ts` | CasePolicy decisions |
| `caseMembershipEligibility` (FULL / READ_ONLY / NONE, D-3) and `eligibleViaDepartmentForAssignment` (Q-02 pairings) | `case-role-matrix.ts` (unit-tested, D-11) | Assignment and every access |
| `PermissionGuard` with deny-by-default, plus the coarse CASE check | `permission.guard.ts`, `permission-matrix.ts` | The guard refuses early; the service decides per case |
| Actor with `departmentRoles` / `readOnlyDepartmentRoles`, re-resolved every request | `security/auth` | Revocation effective on the next request |
| `AuditService.record(tx)` (in the transaction), `refuse` / `withDenialAudit`, allow-listed metadata | `security/audit` | Case audit rows; DENIED rows |
| `DomainError` family, Problem Details, `If-Match` / ETag helpers, `SearchQueryDto` paging | `platform/common` | Errors, concurrency and listing |
| Test support: fake issuer, `fx.persona(roles, departments)`, matrix and route-coverage tests | `backend/test` | Persona × route matrix extended to case routes |
| `pg_trgm` 1.6 installed (trusted extension) | dev DB | Title substring search (GIN) |

**Not present yet:**
- the `cases` module (controller, service, policy, query builder, DTOs);
- the case tables and migration;
- the `case.*` audit actions in `METADATA_ALLOW_LIST` / `AuditAction`;
- `category:manage` and the `/case-categories` routes (D-16: they arrive in Phase 7).

## 3. Requirement → implementation checklist

| Req | Implementation (planned) | Tests (TESTING_STRATEGY IDs) | Milestone |
|---|---|---|---|
| CASE-001 create | `POST /cases`: `case:create` in `owningDepartmentId`, department ACTIVE, creator becomes `LEAD_INVESTIGATOR` in the same transaction | T-CASE-01, 01b, 02 | M2 |
| CASE-002 unique id | `reference_number` UNIQUE; per-department-and-year counter `case_reference_sequences` (row-lock upsert, rollback leaves no gap) | T-CASE-01, concurrency, DB unique test | M1/M2 |
| CASE-003 title and metadata | DTO allow-list: `title` ≤ 300, `description` ≤ 10,000 (code points, `@MaxCodePoints`), `categoryId`, `priority` | T-CASE-03, T-AUTHZ-16 | M2 |
| CASE-004 owning department | `owning_department_id` NOT NULL, FK RESTRICT, immutable (trigger) | DB test | M1 |
| CASE-005 creator | `created_by` from the Actor only | T-CASE-01 | M2 |
| CASE-006 view | `GET /cases/{id}`: CasePolicy (effective member, or DA of the owning department for metadata); `RESTRICTED_VIEWER` gets summary fields only | T-AUTHZ-02, 11, 12 | M2/M4 |
| CASE-007 update | `PATCH /cases/{id}` with `If-Match`; LEAD or INVESTIGATOR; refused when CLOSED or archived | T-CASE-05, 13 | M2/M5 |
| CASE-008 priority and status | `case_priority` enum; `POST /cases/{id}/status` (LEAD only), the Q-04 state machine, `expectedStatus` guard | T-CASE-06 | M5 |
| CASE-009/010 members | `/cases/{id}/members` (list, add, change role, remove), `/eligible-members`, `/lead` (DA swaps the lead) | T-CASE-07, 08, T-AUTHZ-22, 24 | M3 |
| CASE-011 assignment changes recorded | `case_events` and `audit_events` in the same transaction | T-CASE-09 | M3 |
| CASE-012 see only authorized cases | `AuthorizedQueryBuilder`: membership (and DA-owning-department) predicate in SQL **before** count and paging | T-AUTHZ-03, matrix | M2/M4 |
| CASE-013 search, filter, sort, page | `q` (reference prefix or title substring), filters, allow-listed sort, `limit` ≤ 100, stable tie-break on `id` | T-CASE-10 | M2 |
| CASE-014 activity history | `case_events` (append-only) + `GET /cases/{id}/history` | T-CASE-09 | M3/M5 |
| CASE-015 archive and reopen | `POST /archive` (LEAD or DA, only from CLOSED); `POST /reopen` (owning-department DA, reason) | T-CASE-11, 14 | M5 |
| CASE-016 no physical deletion | No DELETE grant, no delete route; archive is a flag | DB grant test; T-CASE-12 deferred to Phase 8 (needs documents) | M1/M5 |
| CASE-017 transactional consistency | One transaction per operation: case + counter + lead row + `case_events` + audit; fault-injection rollback | T-CASE-04, audit-failure rollback test | M2/M3 |
| RBAC-004/007, Q-02, Q-04, D-3 | CasePolicy using the Phase 6 functions; persona × route × case-state matrix | T-AUTHZ-02/03/08/11/12/16/22/24, T-MATRIX extended | M4 |
| D-16 categories | `GET /case-categories` (every ACTIVE user, `reference:read`); POST/PATCH `category:manage` (SA) | new T-CAT tests | M2 |

**Phase 8-only items, excluded from Phase 7:**
- T-AUTHZ-04/05/09/10/18/19/25/26;
- T-CASE-12 (documents);
- `CaseDto.documentCount`: returned as `0` until documents exist (stated in the API documentation);
- revoking a `RESTRICTED_VIEWER`'s grants when they are removed: hooked in Phase 8, because the grants table doesn't exist yet.

## 4. Planned database changes (M1, for approval; nothing applied)

**One new migration, `2026120X_cases`.** Development-database application needs your separate approval.

- **Enums:** `case_status`, `case_priority`, `case_role`.
- **Tables:**
  - `case_categories`: seed per Q-13; `code` immutable; case-insensitive unique name.
  - `cases`: CHECKs for the closed/archive invariants (I-8); `owning_department_id` and `reference_number` immutable (trigger); `row_version`; the indexes in DATABASE_DESIGN §4.9, including the GIN trigram index on `title`.
  - `case_reference_sequences`.
  - `case_members`: partial unique "one active row per user and case" and "at most one active lead"; rows immutable except for closing them (trigger).
  - `case_events`: append-only by grant and trigger; size CHECK on `details`.
- **Deferred:** `case_events.related_document_id` is added with its foreign key in Phase 8, because `documents` doesn't exist yet.
- **Grants (same pattern as Phase 6):**
  - `REVOKE ALL` from `abhilekh_app`, then explicit SELECT and INSERT, plus column-level UPDATE only where the design allows it;
  - no DELETE or TRUNCATE anywhere.
- **No existing table is altered.** Every foreign key is `ON DELETE RESTRICT`.
- **Verification:**
  - an isolated test database: migration gates, atomicity, drift;
  - T-DB tests for the constraints, triggers, grants and role restrictions.
- **Audit:** `AuditAction` and `METADATA_ALLOW_LIST` gain:
  - `case.create`, `case.read` (DENIED only), `case.update`, `case.status_change`, `case.archive`, `case.reopen`;
  - `case.member_add`, `case.member_role_change`, `case.member_remove`, `case.lead_assign`;
  - `category.create`, `category.update`.
  - Each action's metadata keys are listed in the M1 design for approval.

## 5. Conflicts found (documentation vs. approved decisions vs. the Phase 7 request)

| # | Conflict | Authoritative source | Proposed handling |
|---|---|---|---|
| K-1 | The Phase 7 request asks for Court Authority **case** access that is time-limited, with expiry enforced. The approved Q-03 makes **document grants** time-limited; the `RESTRICTED_VIEWER` case membership itself has no expiry and gives summary fields only (no description, members or history). | Q-03 (approved) | Follow Q-03: Phase 7 enforces the RESTRICTED_VIEWER restrictions; expiring grants arrive with documents in Phase 8. No case-membership expiry is invented. |
| K-2 | The request's role table lists "Police Officer → operational member". The approved §6.3 maps POLICE_OFFICER to `INVESTIGATOR` or `CONTRIBUTOR` (owning department only). | §6.3 (approved) | Use §6.3 exactly. |
| K-3 | The request says "Only the owning Department Admin may reopen". This matches Q-04 and the matrix: the LEAD cannot reopen. | — | No conflict. |
| K-4 | AUDIT_AND_SECURITY_DESIGN §2.5 truncates `case.update` description values to 200 characters in the audit. Only the department description has the approved full-length exception. | Global 500 rule + §2.5 | Audit keeps short before/after values (≤ 200); the complete before/after goes in `case_events.details` (≤ 16 KB, members-only history). Confirmed in M1. |
| K-5 | The PRD's Module 1 lists participating departments, deadlines, case type and notes; SCOPE doesn't (F-03). | SCOPE governs (F-03) | Not implemented. |
| K-6 | `DATABASE_DESIGN` shows the case `description` as `text` with CK ≤ 10,000; API validation must count the same way (BL-P6-01 lesson). | — | `@MaxCodePoints(10000)` matching `char_length`. |

## 6. Decisions (product owner, 2026-12-08: all four approved as recommended)

| ID | Question | **Decision** |
|---|---|---|
| **Q-12** | Case reference format | `<DEPTCODE>-<YYYY>-<NNNNNN>` (e.g. `CYB-2026-000042`). The year comes from the business timezone `Asia/Kolkata`; the counter is per department and year, with no gaps. |
| **Q-13** | Case priorities and categories | Priorities `LOW`, `MEDIUM` (default), `HIGH`, `CRITICAL`. Categories: seed only `OTHER` (system, cannot be deactivated); SA manages the rest through `/case-categories` (`category:manage`, D-16). |
| **Q-32** | On CLOSED or archived cases: allow access-reducing actions (remove member) and block access-expanding ones (add, change role, swap lead)? | Yes, as designed (T-CASE-13). |
| **C-9** | Cases **owned** by a department that becomes INACTIVE | Read-only for everyone: reads continue for effective members (D-3) and the DA's metadata view stops (its powers stop, R-5). Every mutation, status change, member change, archive and reopen → 409 `DEPARTMENT_INACTIVE` until an SA reactivates the department (a suspension, consistent with D-17). |

## 7. Risks and security points

- **IDOR:** every case route loads by id and runs CasePolicy. "Not visible" → 404 `CASE_NOT_FOUND` with the same body as a random UUID (T-AUTHZ-23); "visible but not allowed" → 403. Both are audited DENIED.
- **Enumeration:** the authorization predicate is in SQL before `count`; `RESTRICTED_VIEWER` never sees members or history.
- **Concurrency:**
  - status, archive and reopen run under a row lock (`SELECT … FOR UPDATE`) plus the `expectedStatus` / `If-Match` checks;
  - member add is protected by the partial unique index (409 on conflict);
  - the lead swap runs in one transaction.
- **SA and AUDITOR:** no case cells in the matrix (already enforced in Phase 6 by `CASE_ROLE_MATRIX` having no platform rows). The tests assert 404.
- **Unicode:** every new text field is validated in code points (the BL-P6-01 pattern), so no database 500s.
- **Runtime role:** new tables get no DELETE or TRUNCATE. BL-P6-02 (`_prisma_migrations`) stays a Phase 10 item.

## 8. Milestones and resources

M1 schema and audit design → (your approval) → M1 migration on the isolated test database → M2 creation, retrieval and listing → M3 membership → M4 authorization matrix → M5 lifecycle → M6 full regression → M7 report.

Test runs reuse the existing isolated stack (test Postgres and test Keycloak); suites run one at a time. No new services are needed.
