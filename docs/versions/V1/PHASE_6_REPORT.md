# Phase 6 Report: Departments, Memberships, Roles and User Administration

**Date:** 2026-12-07 · **Base commit:** `be27301` · **State:** implemented and tested on the isolated test stack. **Not committed.**

## 1. Scope delivered

| Milestone | Delivered |
|---|---|
| M1–M4 audit | Audit of M1–M4 with fixes (§4); new e2e suite `phase6-actor` (Actor from DB rows, guard 403/404/400, PATCH /me, lock helper) |
| M5 | `/departments` (list, view, create, update with If-Match, deactivate, reactivate) and memberships (list, add existing / D-5a reinstate, end with mandatory reason). D-15 deactivation under the Super Admin lock; reactivation restores nothing |
| M6 | `RoleAssignmentService`: grant and revoke, anti-escalation rules 1–4, 8, 15, duplicate prevention, last-Super-Admin protection under the advisory lock, history and audit before/after sets. CLI `npm run users -- bootstrap-super-admin` (D-7, D-7a/b/c; exit codes per M0b §16) |
| M7 | `/users` API (12 routes, API_DESIGN §4) and `GET /roles`: list, view (D-18), provision (TX1 writes membership, grants and history: R-11a narrow writer), PATCH (P-14, rule 3, D-20, If-Match, email saga), deactivate / activate (D-8, D-8a, D-15), retry (P-14, **D-12b**), credential reset (`UPDATE_PASSWORD` only; 503 `CREDENTIAL_EMAIL_UNAVAILABLE` without SMTP), identity re-sync (BL-P5-01), role assignment routes |
| M8 | Route-coverage test **T-AUTHZ-20** and the persona × endpoint suite **T-MATRIX-E** (9 personas × 21 routes = 189 checked answers) |

## 2. Test results (isolated test stack only; development database untouched)

| Suite | Result |
|---|---|
| `database-typecheck`, `backend-typecheck` | OK |
| `backend-unit` | **37 / 37** |
| `database` | 31 pass, 1 skipped (Gate 3: needs a database reset, not authorized) |
| `database-drift` / `database-migrate-status` | No difference / up to date |
| `backend-e2e-phase6` | **28 / 28** (twice in a row: safe to re-run on persistent test data) |
| `backend-e2e-db` | **54 / 56**. Two failures, **B-DEP-05** and **B-RES-06**, have a single established cause: the readiness check `oidcJwks` gets ECONNREFUSED because the **test Keycloak is not running** (it needs separate approval). Unchanged from the baseline |
| `backend-e2e` (full stack), **B-KC** (10 tests) | **Not run:** they need the test Keycloak |

**Unexplained, not reproduced:** one `backend-e2e-db` run showed a file-level crash of `dependencies.e2e.test.js` after about 7 s. The cause is not established, because my output filter discarded that run's error text. The next two full runs were clean (54/56). If it happens again, the full log is needed.

## 3. Tests added

- `phase6-actor` (6): T-AUTHZ-E01…E06.
- `phase6-departments` (9): T-DEPT-E01…E09. Create, update, visibility, add, end, reinstate, R-11a/rule 3, department deactivation, D-15, concurrent SA deactivations.
- `phase6-users` (11): T-USER-E01…E09 and T-ROLE-E01…E02. Provisioning, R-11a PENDING refusals, D-12b, visibility and D-18, PATCH, D-8/D-8a/D-15 over HTTP, grant and revoke, credential reset and identity sync, the bootstrap refusal, `/roles`.
- `phase6-matrix` (2): T-AUTHZ-20 and T-MATRIX-E.
- Unit: `common.test.ts` (If-Match, paging and sorting), plus a sanitizer assertion in `auth.test.ts`.
- **Test-only Keycloak admin fake** (`test/support/fake-issuer.ts`, opt-in with `fake.kc.enabled`). It is in memory, serves the subset of the admin REST API the backend uses, and never touches a real Keycloak.

## 4. Defects found and fixed

| Severity | Finding | Fix |
|---|---|---|
| MEDIUM | Activating a PENDING user returned the wrong code | `canChangeAccountStatus` → `NOT_DEACTIVATED` |
| MEDIUM | The audit sanitizer dropped `null`, so before/after states such as "no primary department" were lost | `null` kept at top level; unit test added |
| MEDIUM | M3/M4 had no e2e coverage | `phase6-actor` suite |
| LOW | The guard's 404 vs 400 for a malformed department UUID was inconsistent | 400 for every caller after the coarse check |
| LOW | `departmentParam` on a non-DEPARTMENT permission was silently ignored | Now denied (403) and logged |
| LOW | PATCH /me read the "before" value without a lock | Row locked first |
| LOW | Duplicate `capabilitiesOf`, `UnprocessableError` and JSDoc | Removed |
| TEST | T-DEPT-E08 expected 401 for a deactivated user; the design says 403 `USER_NOT_ACTIVE` | Expectation corrected to the documented contract |
| TEST | T-USER-E03 used a fixed fake Keycloak id, so it failed on a second run (`keycloak_subject` is unique) | Unique id per run, plus an assertion that the account was linked |
| TEST | The new fake admin API broke the Phase 5 test B-AUTH-09, which relies on no admin API | The fake is now opt-in; the Phase 5 assertion is unchanged |

No CRITICAL or HIGH findings. No security control was weakened, and no assertion was changed to make code pass.

## 5. Deviations and decisions to confirm

1. **Approved:** `user.read` and `department.read` are DENIED-only audit actions. This is enforced in code (`DENIED_ONLY_ACTIONS`) and recorded in AUDIT_AND_SECURITY_DESIGN §2.2.
2. `idpSyncPending` appears only on **mutation** responses. No column records it, so a read can't report it truthfully. API_DESIGN §4 lists it in the common `UserDto`.
3. State refusals during deactivation and activation are now **audited DENIED** (for example `ALREADY_DEACTIVATED` and `NOT_ACTIVE`). In Phase 5 they were unaudited 409s; the status codes are unchanged.
4. A DA cannot see a DEACTIVATED user (404). After D-15 such a user has no ACTIVE membership, so it falls outside every DA's departments.
5. D-15's automatic membership ends write `role.revoke` per grant and one `user.deactivate` row with counts. They write no `department.membership_end` row, which is reserved for manual ends.
6. Provisioning TX1 records the roles in `user.provision` metadata. It writes no separate `role.assign` rows, but history rows are written per M0b §8.3.
7. The bootstrap writes one extra closing row, `system.bootstrap_super_admin` SUCCESS (`COMPLETED`) or FAILURE (`IDP`), beyond the rows M0b §16 lists.
8. Credential reset returns **202** `{ requested: true, actions: ["UPDATE_PASSWORD"] }`. The 503 code name `CREDENTIAL_EMAIL_UNAVAILABLE` was marked "proposed" in API_DESIGN.
9. "No SMTP" is detected from Keycloak's 500 response with "Failed to send…". **This must be confirmed against the real Keycloak (B-KC)**; any other 500 is reported as `IDP_UNAVAILABLE`.
10. Guard declarations (coarse; the services decide):
    - retry, credential reset and identity sync → `user:update`;
    - role grant and revoke → `role:assign-department`;
    - provisioning → `user:provision`.

## 6. Not verified (and why)

- **409 `LAST_SUPER_ADMIN` end to end, and the bootstrap success path.** Both need a database whose only Super Admin is the one under test. The shared test database holds many synthetic ACTIVE Super Admins and cannot be emptied without your approval. What is covered: the lock helper on PostgreSQL (count excludes PENDING, serialization), concurrent SA deactivations (no deadlock), and the bootstrap refusal. Closing this gap needs a fresh isolated database, which requires your approval.
- **Real-Keycloak behaviour:** B-KC, D-12a and D-12b against Keycloak, the execute-actions email, and the email update. All need the test Keycloak (about 2.25 GiB of RAM, separate approval).

## 7. Environment notes

- Development database: still at the Phase 5 schema, so a development backend at HEAD answers 503 (you chose "Not now").
- Test PostgreSQL (`127.0.0.1:5433`) is still running. Stopping it needs your approval.
- Nothing staged or committed. No push.
