# Phase 7 M3 — security remediation report (F-1, F-2, F-3)

**Date:** 2026-12-08
**Scope:** the three findings authorized for correction from `PHASE_7_M3_FINAL_ACCEPTANCE_AUDIT.md`. Application code and tests only.
**Not done:** no database, migration, Keycloak or configuration change. Nothing staged, committed or pushed. M4 not started.

---

## 1. Executive summary

**The problem.** A user id (a UUID) can be written in lowercase, UPPERCASE or MiXeD case:
- The request validators accept all three.
- PostgreSQL treats them as the same id.
- Several application checks compared the ids as plain text. The most important is rule 1, "nobody changes their own roles, status or memberships".

So writing your own id in uppercase made the check say "not me", while the database then acted on you.

**The fix.** Every id that arrives in a request is now put in one canonical form (lowercase, the form PostgreSQL returns) at the edge of the application, before any decision is made. On top of that:
- the identity checks compare canonical forms (`sameId`);
- the Phase 6 target snapshot uses the id as the database returns it.

The result:
- **F-1 fixed:** in M3, self-add, self-lead, and changing or removing your own row are refused in every letter case.
- **F-2 fixed:** in Phase 5/6, membership add, role grant, role revoke, deactivate and activate are refused for yourself in every letter case. Membership end was already safe.
- **F-3 fixed:** naming the current lead in any case gives the designed 409 instead of 500.
- Operations on other users keep working in every case.
- 10 new tests; every suite passes (§9): full e2e 149/149 with the real test Keycloak.

**Recommendation: RECOMMENDED FOR ACCEPTANCE** (§15). Acceptance remains your decision.

## 2. Original audit findings

| ID | Severity | Finding | Audit evidence |
|---|---|---|---|
| F-1 | High | M3 rule-1 bypass: `add()` and `assignLead()` compared the client's text with the actor id | Probe P1: uppercase self-add → 201. Probe P2: uppercase self-lead → 200 |
| F-2 | High (pre-existing, Phase 5/6) | Same bypass in `notSelf()` (via `loadTargetSnapshot`, which returned the caller's spelling) and `assertNotSelf()` | Probe P4: Super Admin uppercase self membership add → 201 |
| F-3 | Medium | Uppercase current lead in `POST /lead` → 500 (G-6 refused changing an already-closed row) | Probe P3 |

## 3. Root cause

**How an id flowed before the fix:**
1. A client-supplied id passed validation in any case (`@IsUUID('all')`, `ParseUUIDPipe`).
2. It reached the services unchanged.
3. The services compared it with values that always come from the database (lowercase): the actor id, stored ids, and Map keys such as the actor's department-role map.

**PostgreSQL did not have this problem:** `uuid` equality ignores case, so queries found the right rows. Only the application's text comparisons were fooled.

**Where the text comparisons decided something important:**
- **Rule 1** (`dto.userId === actor.userId`; `notSelf`; `assertNotSelf`): a bypass. These are F-1 and F-2.
- **Same-lead detection** (`dto.newLeadUserId === old.user_id`): a 500. This is F-3.
- **Department checks** (`actor.departmentRoles.get(departmentId)`, `includes(...)`, repeat-grant detection): these failed *closed*. An uppercase id of your own department was refused, so they were inconsistencies, not bypasses.

## 4. Affected routes and services

Each route below was traced to its comparison.

| Route | Service / rule | Request value | Before | Now |
|---|---|---|---|---|
| `POST /cases/{id}/members` | `CaseMembersService.add` (rule 1) | body `userId` | **bypass** | 403 in every case |
| `POST /cases/{id}/lead` | `assignLead` (rule 1, same-lead check) | body `newLeadUserId` | **bypass; 500** | 403 / 409 in every case |
| `PATCH /cases/{id}/members/{memberId}` | `change` (rule 1) | compares the **stored** `user_id` | safe | safe; also uses `sameId` |
| `POST /cases/{id}/members/{memberId}/remove` | `remove` (rule 1) | stored `user_id` | safe | safe; also uses `sameId` |
| `POST /departments/{id}/memberships` | `canAddExistingMember` → `notSelf` | body `userId` → snapshot | **bypass** (probe P4) | 403 in every case |
| `POST /users/{userId}/role-assignments` | `canGrantRole` → `notSelf` | path `userId` → snapshot | **bypass** (same code path) | 403 in every case |
| `POST /users/{userId}/role-assignments/{id}/revoke` | `canRevokeRole` → `notSelf` | path `userId` → snapshot | **bypass** (same code path) | 403 in every case |
| `POST /users/{userId}/deactivate` | `canChangeAccountStatus` → `notSelf`; `assertNotSelf` (CLI path) | path `userId` → snapshot | **bypass** (same code path) | 403 in every case |
| `POST /users/{userId}/activate` | same | path `userId` | **bypass** (same code path) | 403 in every case |
| `POST /departments/{id}/memberships/{mid}/end` | `canEndMembership` → `notSelf` | snapshot of the **stored** `m.userId` | safe | safe |
| `PATCH /users/{userId}` | `canManageAccount` (no rule 1 by design) | — | n/a | unchanged |
| Every `departmentParam` route; every DTO department id | guard `hasInDepartment`; services | path or body department id | uppercase **refused** (fail-closed) | decided like lowercase |

"Bypass (same code path)" means the route goes through the same `notSelf` and snapshot code that probe P4 proved vulnerable. The new tests T-SEC-UUID-01/02 confirm each of these routes now refuses.

## 5. Files changed

**New**
- `backend/src/platform/common/validation/uuid.ts`: `isUuidShape`, `canonicalUuid`, `sameId`, `@CanonicalUuid()`, `UuidParamPipe`.
- `backend/test/unit/uuid.test.ts`: 5 tests.
- `backend/test/e2e/phase6-uuid-case.e2e.test.ts`: 3 tests.
- This report.

**Modified (source)**
- `backend/src/modules/cases/case-members.service.ts`: 6 identity comparisons now use `sameId` (F-1, F-3).
- `backend/src/modules/cases/cases.controller.ts`, `modules/departments/departments.controller.ts`, `modules/users/users.controller.ts`: `ParseUUIDPipe` → `UuidParamPipe` (same validation and options: any version for cases, version 4 for Phase 5/6).
- `backend/src/modules/cases/case-members.dto.ts`, `cases.dto.ts`, `modules/departments/departments.dto.ts`, `modules/users/users.dto.ts`, `security/auth/auth.controller.ts`: `@CanonicalUuid()` on all 16 `@IsUUID` fields.
- `backend/src/security/authorization/permission.guard.ts`: canonical `caseParam` / `departmentParam` before deciding and auditing.
- `backend/src/security/authorization/target-snapshot.ts`: `userId` = the id the database returns.
- `backend/src/security/authorization/admin-rules.ts`: `notSelf` uses `sameId`.
- `backend/src/modules/users/user-provisioning.service.ts`: `assertNotSelf` uses `sameId`.

**Modified (tests)**
- `backend/test/e2e/phase7-members.e2e.test.ts`: T-CASE-SEC01 and T-CASE-SEC02 added.

**Modified (docs)**
- `API_DESIGN.md`: a note in §1.5.
- `PHASE_7_M3_REPORT.md`: §7 update.
- `PHASE_7_M3_FINAL_ACCEPTANCE_AUDIT.md`: remediation addendum.
- `PROJECT_STATUS.md`.

## 6. UUID normalization approach

- **One helper, one place:** `platform/common/validation/uuid.ts`, next to the existing `max-code-points` validator. No new dependency.
- **Only real UUIDs are changed:** a value is lowercased only if it already has the 8-4-4-4-12 hex shape. Anything else passes through untouched, so validation refuses it exactly as before; a malformed id never becomes valid-looking (T-SEC-UUID-U01, U03, U04).
- **Validation and authorization stay separate:**
  - the pipe and DTO decorator only canonicalize;
  - `@IsUUID` / `ParseUUIDPipe` still validate, with the same 400 responses and the same version rules;
  - the policies still decide.
- **Three layers:**
  1. Edge: route pipe, DTO decorator, guard.
  2. Policy input: the target snapshot takes the user id from the database.
  3. Comparison: `sameId` canonicalizes both sides.

  Any one layer closes F-1/F-2; together they guard against a future route that misses one layer.
- **The actor's id always comes from the database-built Actor,** never from the client.

## 7. Fixes implemented

- **F-1:**
  - `add`: `sameId(dto.userId, actor.userId)`, after `dto.userId` was canonicalized by `@CanonicalUuid`.
  - `assignLead`: `sameId(dto.newLeadUserId, actor.userId) || sameId(old.user_id, actor.userId)`.
  - `change` / `remove`: compare the stored `user_id` with `sameId`.
- **F-2:**
  - `loadTargetSnapshot` returns the database id;
  - `notSelf` uses `sameId`;
  - `assertNotSelf` uses `sameId`;
  - all Phase 5/6 path and body ids are canonical at the edge.
- **F-3:** `sameId(dto.newLeadUserId, old.user_id)` → the **existing** designed answer, 409 `CASE_MEMBER_ALREADY_ACTIVE`, unaudited like the lowercase case. That is the code the implementation already used (`API_DESIGN.md` §8, Phase 7 M3 note: "`POST /lead` naming the current lead → 409 `CASE_MEMBER_ALREADY_ACTIVE` (unaudited)"; test T-CASE-07e). `CANNOT_REMOVE_LEAD` was not used because it means something else, and the lowercase and uppercase answers must be identical. No write, no history row.

## 8. Regression tests added

| Test | What it proves |
|---|---|
| T-SEC-UUID-U01…U05 (unit) | Canonicalization changes only UUIDs; `sameId`; the DTO decorator plus `@IsUUID` still refuses malformed ids; the pipe gives the same 400 and keeps the version rules; `notSelf` refuses every spelling and allows another user |
| T-CASE-SEC01 (e2e) | For lower/UPPER/mixed own id: self-add → 403, self-lead → 403, each with one DENIED audit row and no history. As a member, changing or removing one's own row with every spelling of the member **and** case ids → 403, audited. A DA who is the lead cannot hand the lead away (own row) → 403. Nothing written |
| T-CASE-SEC02 (e2e) | Another user added with UPPER user, department and case ids → 201, with canonical ids in the response, the row and the audit metadata. Re-adding in every spelling → 409. Ineligible target in uppercase → 422. **F-3:** current lead in every spelling → 409 `CASE_MEMBER_ALREADY_ACTIVE`, no audit, no history, lead unchanged. Ineligible new lead → 422. Two concurrent swaps with mixed-case ids → both 200, exactly one open lead |
| T-SEC-UUID-01 (e2e) | Super Admin, own id in every spelling: membership add, role grant, role revoke, deactivate, activate → 403 `SELF_MODIFICATION_FORBIDDEN`, one DENIED row each. No membership, grants unchanged, still ACTIVE |
| T-SEC-UUID-02 (e2e) | Department Admin, own id in every spelling: role grant and own membership end → 403, audited, nothing changed. Own department id in every spelling → 200. Another department in every spelling → 404 (no cross-department access) |
| T-SEC-UUID-03 (e2e) | On OTHER users in every spelling: membership add 201 (repeat 409), role grant 201 (repeat in another spelling 409 `ROLE_ALREADY_ACTIVE`), revoke 200, deactivate 200, activate 200. Stored department id canonical. The audit row names the canonical target and the real actor |

The tests replay exactly the requests that the audit probes P1–P4 showed succeeding before the fix (201, 200, 500, 201). They now assert the refusal.

## 9. Test results

Run on the isolated test stack only, one suite at a time, with `node tools/test-stack/test-stack.mjs run <suite>`.

| Suite | Pass | Fail | Skipped | Duration | Notes |
|---|---|---|---|---|---|
| `backend-typecheck` | exit 0 | – | – | ~15 s | |
| `backend-unit` | 69 | 0 | 0 | 22.9 s | 64 before + 5 new |
| `backend-e2e-phase7` | 34 | 0 | 0 | 52.5 s | 32 before + 2 new; includes route inventory T-AUTHZ-20 and T-CASE-M00 |
| `backend-e2e-phase6` | 60 | 0 | 0 | 74.5 s | 57 before + 3 new |
| `backend-e2e` (full, real test Keycloak) | 149 | 0 | 0 | 245.6 s | 144 before + 5 new |
| `backend-e2e-sa-isolation` | 9 | 0 | 0 | 49.1 s | unchanged count |
| `database-drift` | PASSED | | | | "No difference detected." |
| `database-migrate-status`, `sa-isolation-migrate-status` | PASSED | | | | 6 migrations, "Database schema is up to date!" on both |
| `database` | **NOT RUN** | | | | No SQL, migration, guard, grant or database-package change. Database behaviour is untouched; only the application's text handling of ids changed |
| `database-typecheck` | **NOT RUN** | | | | The `database` package is unchanged |

## 10. Phase 5/6 security impact

- **Closed:** rule-1 bypass on membership add, role grant, role revoke, deactivate and activate.
- **Behaviour change (intended, more consistent):** a department id written in uppercase used to be refused (404 / 403 / 422, depending on the route) because the check compared text. It is now decided exactly like its lowercase form. This never grants more than the lowercase id does: a department you don't administer still gives 404 in every spelling (T-SEC-UUID-02).
- **Side benefit:** a repeat grant written in another case is detected by the service (409 `ROLE_ALREADY_ACTIVE`) instead of relying on the database. Stored and audited ids are always canonical.
- **Unchanged:** Keycloak authentication and token validation, session handling, the CLI (it runs as SYSTEM; rule 1 does not apply to it).

## 11. Approved business rules unchanged

These were confirmed unchanged by the unchanged Phase 5/6 assertions, the full e2e run and the new tests:
- No new permission or role; no change to `PERMISSION_MATRIX`, the role catalogue, `couldHold` or the case policy.
- Department Admin authority, Super Admin (no case or document access), Auditor: unchanged.
- Last-Super-Admin protection (advisory lock, LAST_SUPER_ADMIN) untouched.
- Deactivation and reactivation semantics (D-15: nothing restored), membership history, D-18 visibility and D-20 primary department: unchanged. The new tests deactivate and reactivate other users through the unchanged paths.
- Error codes and statuses: unchanged. The only difference is that uppercase ids now get the same answer as lowercase ids.
- Audit: same actions, outcomes and reason codes. Ids in audit rows are canonical.

## 12. Database and infrastructure safety

- No migration was created or applied; no schema, grant, role or SQL change.
- The development database was not touched.
- No container was started or stopped. The test containers were already running.
- No database reset, truncation or volume change. Keycloak realm untouched.
- Only the isolated test databases were used.

## 13. Git status and diff summary

- **Remediation diff:**
  - source: 15 files changed plus 1 new (`uuid.ts`);
  - tests: 2 new files plus additions to `phase7-members.e2e.test.ts`;
  - docs: 4 files plus this report.
- Phase 5/6 source edits are small: 30 insertions and 14 deletions across 8 files, with no line-ending churn.
- **Nothing staged, committed or pushed.** All earlier uncommitted work (M1–M3, your `CLAUDE.md` change) is preserved.
- `git diff --check`: exit 0, no whitespace errors. It printed only Git's informational CRLF notices for files that already used CRLF. The new files have no trailing whitespace.
- `git diff --cached`: empty, so nothing is staged.

## 14. Remaining risks and limitations

- A future route that takes a UUID without `@CanonicalUuid` / `UuidParamPipe` would still be protected for rule 1 (`sameId` and the database-sourced snapshot), but could hit the fail-closed department inconsistency again. Recommendation: a review checklist item, "every `@IsUUID` gets `@CanonicalUuid`".
- The non-blocking audit items F-4…F-10 are unchanged and remain open for your decision. F-4 is partly covered now: concurrent swaps, uppercase paths and SA/DA targets have tests.
- The development database is still on Phase 6, so T-INT-11 remains pending.
- The new tests were not run against the code before the fix. That the pre-fix code failed them is shown by the audit probes P1–P4, which made the same requests and got 201 / 200 / 500 / 201.

## 15. M3 acceptance recommendation

**RECOMMENDED FOR ACCEPTANCE.**

Why:
- F-1, F-2 and F-3 are fixed with one shared helper.
- Each finding is covered by tests that replay the audit probes in lowercase, UPPERCASE and mixed case.
- Every regression suite passed on the isolated stack: unit 69/69, Phase 7 e2e 34/34, Phase 6 e2e 60/60, full e2e with the real test Keycloak 149/149, SA isolation 9/9, drift and migration status clean.
- No approved business rule, permission, error code or database object changed.

The audit's other items (F-4 to F-10) remain open for your decision, as before. Accepting M3, and starting M4, is your call. Nothing was committed.
