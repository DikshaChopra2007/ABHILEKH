# Phase 7 M3 — review of remaining findings F-4 to F-10, and the F-3 error code

**Date:** 2026-12-08
**Type:** review only. No code, schema, migration, Keycloak, Docker or Git change was made. Nothing was staged, committed or pushed. M4 was not started.

**Inputs:**
- `PHASE_7_M3_FINAL_ACCEPTANCE_AUDIT.md`
- `PHASE_7_M3_SECURITY_REMEDIATION_REPORT.md`
- `PHASE_7_M3_REPORT.md`
- The approved design: `API_DESIGN.md`, `AUTHORIZATION_DESIGN.md`, `AUDIT_AND_SECURITY_DESIGN.md`, `PHASE_7_M1_SCHEMA_DESIGN.md`, `SCOPE.md`
- The current code. Each finding was re-checked against the code as it is today, not taken from the audit's word.

---

## 1. Summary

| ID | Severity | Type | Blocks M3 acceptance? | Recommendation | Needs your decision? |
|---|---|---|---|---|---|
| F-3 code | — | Documentation inconsistency (not a defect) | No | Keep 409 `CASE_MEMBER_ALREADY_ACTIVE`; correct one wrong citation | Yes, confirm (it is part of M3's pending decisions) |
| F-4 | Low | Missing tests | No (recommended before acceptance) | **Fix now**: add 4 tests | No |
| F-5 | **Medium** (raised from Low) | Design ambiguity (privacy; conflicts with the D-18 / D-2b spirit) | No, but decide at acceptance | Decide; my proposal is in §4 | **Yes** |
| F-6 | Low | Audit completeness (inconsistent with Phase 6) | No (recommended before acceptance) | **Fix now**: record the target user on DENIED rows | Yes, light: it changes the content of DENIED audit rows |
| F-7 | Low | Design ambiguity (audit coverage) | No | **Accept** (matches the Phase 6 precedent) | Yes, confirm D-M3-8 |
| F-8 | Low | Optional hardening | No | **Defer** to Phase 10 (configuration hardening) | No |
| F-9 | Informational | Optional improvement | No | **Accept** (the approved design does not require expiry or filter binding) | Yes, confirm D-M3-5 |
| F-10 | Informational | Optional improvement | No | **Accept** | No |

**None of F-4 to F-10 is a security vulnerability that blocks M3.** F-5 is the only one where the behaviour itself needs a product decision.

**F-1, F-2 and F-3 fixes:** still intact, and nothing else changed since the remediation (§3).

---

## 2. The F-3 error-code question

### 2.1 What each document actually says

| Source | Status | What it says about "`POST /lead` naming the current lead" |
|---|---|---|
| `API_DESIGN.md` §8, committed (HEAD) error list | Approved | Lists 409 `CASE_MEMBER_ALREADY_ACTIVE` / `CANNOT_REMOVE_LEAD` / `CASE_READ_ONLY` for the member routes. It does **not** say which one applies to this case |
| `PHASE_7_M1_SCHEMA_DESIGN.md` l.251 | Approved (M1) | `CANNOT_REMOVE_LEAD` = "**Removing** the lead": the service refuses a removal |
| `API_DESIGN.md` §8, "Phase 7 M3" note l.412 (added in M3, uncommitted) | **Pending your review** | "`POST /lead` naming the current lead → 409 `CASE_MEMBER_ALREADY_ACTIVE` (unaudited)" |
| `PHASE_7_M3_REPORT.md` §3, T-CASE-07e | Pending review | "same lead 409" |
| Code, `case-members.service.ts` l.345 | Implemented | `CASE_MEMBER_ALREADY_ACTIVE`, unaudited (both before and after the remediation) |
| Test T-CASE-07e (l.335) and T-CASE-SEC02 (l.612) | Implemented | Assert `CASE_MEMBER_ALREADY_ACTIVE` |
| **Audit** `PHASE_7_M3_FINAL_ACCEPTANCE_AUDIT.md` | — | §16 recommends "uppercase same-lead (**expect 409**)" with **no code**. The audit names `CANNOT_REMOVE_LEAD` only for D-M3-1, which is a **different** case: `PATCH` on the lead's own row |

### 2.2 Where the difference comes from

The audit did **not** recommend `CANNOT_REMOVE_LEAD` for F-3. The two codes sit next to each other in the audit, so they are easy to mix up:
- **D-M3-1:** `PATCH /cases/{id}/members/{leadRowId}` (changing the lead's own row) → 409 `CANNOT_REMOVE_LEAD`, audited. Unchanged and correct.
- **F-3:** `POST /cases/{id}/lead` naming the person who is already lead → 409 `CASE_MEMBER_ALREADY_ACTIVE`, unaudited.

One genuine error was found, in the remediation report §7. It justifies the code with "(M3 report §5, **item 6**; T-CASE-07e)". Item 6 of the M3 report's §5 is about response shapes, not this error. The correct sources are the M3 note in API_DESIGN §8 (l.412) and the test T-CASE-07e. The code and the behaviour are right; only the citation is wrong. **Proposed fix:** a one-line correction in the remediation report, after your approval.

### 2.3 Which code is correct

**Recommendation: keep 409 `CASE_MEMBER_ALREADY_ACTIVE`.**

1. **Meaning.** Nothing is being removed. The request asks for something that is already true: "make X the lead" when X already is the lead. `CANNOT_REMOVE_LEAD` means "this would leave the case without its lead", and that does not happen here.
2. **Consistency.** It is the code the same routes already use for "already a member" (`POST /members` repeat, and the concurrent-add test T-CASE-08). Phase 6 uses the same pattern for repeats (`ROLE_ALREADY_ACTIVE`, `MEMBERSHIP_ALREADY_ACTIVE`).
3. **Audit semantics.** Repeat conflicts are unaudited by design (audit §10; M3 report §5). `CANNOT_REMOVE_LEAD` is a policy refusal that is audited DENIED. Using it would create an audit row for a harmless repeat.
4. **No behaviour change.** Lowercase gave this code before the remediation; uppercase now gives the same one. Switching codes now would change already-tested behaviour.

**Your decision:** confirm `CASE_MEMBER_ALREADY_ACTIVE`. It is part of the M3 design notes that are still awaiting your review. A dedicated code such as `ALREADY_LEAD` would be clearer still. It would be a new error code (an approved-behaviour change), which I do not recommend for V1.

---

## 3. F-1 / F-2 / F-3 fixes: still intact

Checked in the current files:

| Check | Result |
|---|---|
| `@CanonicalUuid()` on every `@IsUUID` DTO field | 16 of 16. The only other `@IsUUID` match is a comment in `uuid.ts` |
| `ParseUUIDPipe` used directly by any controller | None. 3 controllers use `new UuidParamPipe(...)` |
| Guard canonicalizes `caseParam` / `departmentParam` | Yes: `permission.guard.ts` l.56, l.80 |
| Target snapshot returns the database id | Yes: `target-snapshot.ts` l.24–26 |
| Self checks use `sameId` | `case-members.service.ts` l.232, 267, 308, 343 (two), 345 (F-3); `admin-rules.ts` l.33; `user-provisioning.service.ts` l.472 |
| Any raw `=== actor.userId` / `by.userId ===` left in `backend/src` | None found |
| Changed files modified after the remediation finished | Only two, both documentation from the remediation's own last step: `PROJECT_STATUS.md` (the M3 status line) and `PHASE_7_M3_SECURITY_REMEDIATION_REPORT.md` (the final results). No source, test, database or tooling file changed |
| Staged files / stashes | None / none |

Tests were **NOT RUN** for this review. It is read-only, and no code changed since the passing runs recorded in the remediation report §9 (full e2e 149/149).

---

## 4. Findings F-4 to F-10

### F-4 — Missing tests for several verified behaviours

1. **Finding and evidence.** The audit verified these behaviours only with a temporary probe file, now deleted:
   - P6: Super Admin, Auditor and DA-only users as targets → 422.
   - P7: one user with different roles in two departments.
   - P8: concurrent lead swaps.
   - P9: concurrent removes → 204 / 404.
   - P10: removing from a CLOSED case whose owning department is INACTIVE → 409.

   None was in the permanent suite.
2. **Where.** `backend/test/e2e/phase7-members.e2e.test.ts`. The behaviour lives in `case-members.service.ts`: `requireEligible` l.456, `remove` l.301, `mutate` l.416 (C-9 check l.427).
3. **Severity.** Low.
4. **Type.** Missing tests.
5. **Impact.** The behaviour is correct today (probes and code reading agree), but a future change could break it without any test failing.
6. **Status now.**
   - P8 (concurrent swaps) is **covered** since the remediation (T-CASE-SEC02).
   - Still **not covered:** P6, P7, P9, P10. I confirmed this by reading the 17 tests in the file: none adds an SA, Auditor or DA-only target, none uses one user in two departments, none runs two removes concurrently, and the C-9 test does not close the case.
7. **Must fix before acceptance?** No; it is not a defect. Recommended before acceptance because the work is small and test-only.
8. **Recommendation.** **Fix now:** one new e2e test per item (4 tests). No source change.
9. **Needs your decision?** No. Only your approval to add tests.

### F-5 — `eligible-members` works as a cross-department user directory

1. **Finding and evidence.**
   - `q` is optional (`case-members.dto.ts` l.36).
   - With no `q`, a caller with `case.member:manage` can page through every ACTIVE user who could fill the requested case role. That caller is the case's lead (an IO) or a DA of the owning department.
   - Paging is up to 100 per page, offset up to 10 000 (`paging.ts` l.13–18).
   - For `CONTRIBUTOR` (FE), `REVIEWER` (PR) and `RESTRICTED_VIEWER` (CA), pairings are allowed from **any** department (AUTHORIZATION_DESIGN §6.3).
   - Each row shows username, full name, designation, and the department (id, code and name) through which the user qualifies (`case-members.service.ts` l.150–184).

   Audit probe P11 confirmed this, and I re-read the query.
2. **Where.** `GET /cases/{caseId}/eligible-members`; `CaseMembersService.eligible` l.150; `EligibleMembersQueryDto` l.30.
3. **Severity: Medium** (the audit said Low). I re-checked against the Phase 6 decisions the audit did not weigh:
   - **D-2b:** "no user directory" for users without `user:read`.
   - **D-18:** a Department Admin "never learns of a membership outside their departments".

   This route lets an IO, who has no user directory at all, and a DA learn that a person holds a role in **another** department. D-18 was decided for the `/users` APIs, and §8 approves this route, so it is not a bypass of an approved rule. But the two approved designs pull in different directions.
4. **Type.** Design ambiguity (privacy and data minimisation). Not an authorization bug: only users with `case.member:manage` on a case they can manage reach it.
5. **Impact.** A case lead could collect a list of all prosecutors, forensic experts and court authorities across departments, with their departments. That is limited personal data, not case data. It is also what Workflow C ("selects eligible department members") needs to work, at least in a narrower form.
6. **Must fix before acceptance?** Not as a defect, but the product question should be answered when you accept M3. It is easy to change either way.
7. **Recommendation.** Pick one. I recommend option (b):
   - **(a) Accept as is.** The approved route needs it; document the D-18 / D-2b interaction as an accepted exception.
   - **(b) Recommended: require `q` (minimum 2 characters) and lower the page size** (for example 20). The picker still works, but bulk listing becomes deliberate. This is weak protection on its own, since a determined user can still search letter pairs. Its value is that it changes the route from a browsable directory into a search, which matches "search users eligible" in API §8.
   - **(c) Stricter:** additionally show the department **code** only for the owning department and hide other departments' names. This needs a front-end consideration.
8. **Needs your decision?** **Yes.**

### F-6 — DENIED audit rows for member add / lead swap do not record whom the attempt targeted

1. **Finding and evidence.**
   - In `CaseMembersService.mutate` l.420, every M3 mutation builds its denial event as `{ action, resourceType: 'CASE', resourceId: caseId, caseId, metadata: { permission } }`.
   - A refused `POST /members` therefore records the case and the reason code (for example `ROLE_NOT_HELD` or `SELF_MODIFICATION_FORBIDDEN`), but **not** the `userId` the actor tried to add. Likewise a refused `POST /lead` does not record the `newLeadUserId`.
   - The audit allow-list already permits these keys (`audit.service.ts` l.59 `userId`; l.62 `newLeadUserId`, `viaDepartmentId`).
   - Phase 6 records the target on its DENIED rows (`memberships.service.ts` l.67, `role-assignment.service.ts` l.49: `resourceId: userId`, `metadata: { userId, … }`).

   Probe P11 confirmed this, and I re-read the code.
2. **Where.** `case-members.service.ts` l.229–236 (`add`), l.335–349 (`assignLead`), and the shared `denial` in `mutate` l.420.
3. **Severity.** Low.
4. **Type.** Audit completeness. An inconsistency with Phase 6 practice; not a vulnerability.
5. **Impact.** An auditor sees "user A was refused adding someone to case C (`ROLE_NOT_HELD`)" but not *whom*. Repeated attempts to add the same ineligible or deactivated person, or to self-add, cannot be told apart from the audit trail alone.

   For `change` and `remove` the member row id is in the URL, but it is not in the DENIED row's metadata either. That is smaller: the URL id points at a row of this case.
6. **Must fix before acceptance?** No. Recommended now: it is small, and audit rows cannot be fixed afterwards (they are append-only).
7. **Recommendation.** **Fix now:**
   - add the canonical target `userId` (and `viaDepartmentId`) for `add`, and `newLeadUserId` (and `viaDepartmentId`) for `assignLead`, to the DENIED metadata;
   - optionally add `memberId` for change and remove (`memberId` is allow-listed for add and remove, `memberIdBefore` for change);
   - all of these keys are already allow-listed, so no audit design, allow-list or schema change is needed;
   - add test assertions.
8. **Needs your decision?** Yes, a light one: it changes what DENIED rows contain (more data, no new action, outcome or reason).

### F-7 — A member id from another case gives 404 and leaves no audit row

1. **Finding and evidence.**
   - `openMember` (l.441) selects `WHERE id = memberId AND case_id = caseId`. An unknown id, another case's row or a closed row all give the same 404 `CASE_MEMBER_NOT_FOUND`, with no audit row.
   - This happens **after** the caller passed the case-level check for this case.

   Probe P11 confirmed this, and I re-read the code.
2. **Where.** `PATCH /cases/{caseId}/members/{memberId}` and `POST …/{memberId}/remove`; `openMember` l.441.
3. **Severity.** Low.
4. **Type.** Design ambiguity (how much "not found" should be audited).
5. **Impact.**
   - No data is exposed: the response is identical for an id from another case and a random id, so nothing is learned.
   - The only effect is that probing member ids leaves no trace. Ids are random UUIDs, so guessing is impractical.
   - AUDIT §2 asks for policy denials (403/404/409) to be audited. This 404 is a lookup miss, not a policy decision: the caller *was* authorized for the case in the URL.
6. **Phase 6 precedent.** The same pattern is approved there. `memberships.service.ts` l.103–104 looks up the membership with `id AND departmentId` and throws an unaudited 404 `MEMBERSHIP_NOT_FOUND`.
7. **Must fix before acceptance?** No.
8. **Recommendation.** **Accept** (D-M3-8 as implemented), for consistency with Phase 6. If you later want stronger probing detection, it should be done for Phase 6 and Phase 7 together (for example a DENIED row with reason `MEMBER_NOT_IN_CASE` only when the id exists in another case). That needs one extra query and a new reason code.
9. **Needs your decision?** Yes, confirm D-M3-8.

### F-8 — `CURSOR_SIGNING_KEY` checks length, not randomness

1. **Finding and evidence.**
   - `app-config.ts` l.82 accepts any string of 32–512 characters, so a long but guessable key (for example 32 × `a`) would be accepted.
   - Production requires the key to be set (l.123).
   - Without it (development and test), a 32-byte random key is used (l.161).
2. **Where.** `backend/src/platform/config/app-config.ts` l.82, l.123, l.161.
3. **Severity.** Low.
4. **Type.** Optional hardening.
5. **Impact.**
   - If an operator chose a weak key, an attacker who guessed it could forge history cursors.
   - A forged cursor only moves the starting position *within a case the caller is already authorized to read*: the case is re-authorized on every request, and the cursor scope includes the case id.
   - So the worst case is "start listing my own case's history from a chosen id", which is not a data-access gain.
   - The same length-only pattern already exists for `KC_BACKEND_ADMIN_CLIENT_SECRET` (`min(16)`, l.71).
6. **Must fix before acceptance?** No.
7. **Recommendation.** **Defer** to Phase 10 (production configuration review). At that point, add a simple entropy check: refuse a key with too few distinct characters, or require base64 / hex of at least 32 random bytes. Apply it to all secrets consistently, and document a generator command in `.env.example`.
8. **Needs your decision?** No (Phase 10 already covers configuration validation).

### F-9 — Cursors never expire and are not bound to the filters

1. **Finding and evidence.**
   - A history cursor is HMAC-signed and bound to the case (`cursor.ts`; scope in `case-members.service.ts` l.192–193).
   - It has no expiry.
   - Reusing it with different `eventType` / `from` / `to` filters is accepted (probe P11 → 200).
2. **Where.** `GET /cases/{caseId}/history`; `platform/common/http/cursor.ts`.
3. **Severity.** Informational.
4. **Type.** Optional improvement.
5. **Impact.** None practical:
   - the cursor only encodes "continue below history id N" for a case the caller is re-authorized for on every request;
   - changing the filters only changes which of *the caller's own readable rows* come next;
   - an old cursor can only show rows the caller may read now.
6. **Approved design.** API §1.3 says only: "an opaque, HMAC-signed encoding of the last `id`, so it cannot be tampered with". Expiry and filter binding are not required.
7. **Must fix before acceptance?** No.
8. **Recommendation.** **Accept.** Optionally reconsider in Phase 9 when the same cursor is used for audit-event reading by Auditors.
9. **Needs your decision?** Yes, confirm D-M3-5 (the cursor-key decision, which includes this behaviour).

### F-10 — Small timing difference in `requireEligible`

1. **Finding and evidence.**
   - `requireEligible` (l.456) reads the via-department and the user, then returns `ROLE_NOT_HELD` for an unknown user **before** running the membership and role queries.
   - A known user goes through two more queries.
   - The response body is the same, so the only difference is a few milliseconds.
2. **Where.** `case-members.service.ts` l.456–479. It is reached from add, change and lead swap.
3. **Severity.** Informational.
4. **Type.** Optional improvement.
5. **Impact.**
   - In theory, response timing could hint whether a user id exists.
   - In practice, ids are random UUIDs (122 bits), the caller must already manage the case, every attempt is audited DENIED, and network noise is larger than the difference.
   - The decision to answer unknown and ineligible ids alike (D-M3-4) is already the meaningful protection.
6. **Must fix before acceptance?** No.
7. **Recommendation.** **Accept.** Making timing constant would add queries for no practical gain.
8. **Needs your decision?** No.

---

## 5. What I recommend doing next (awaiting your approval)

**Before accepting M3** (small; no database, migration or design change):
1. **F-4:** add 4 e2e tests (SA, Auditor and DA-only as targets; one user in two departments; concurrent removes; remove on a CLOSED case whose owning department is INACTIVE).
2. **F-6:** record the target user (and via-department, or the member id) on M3 DENIED rows, with test assertions. This needs your OK on the audit-content change.
3. Correct the wrong citation in the remediation report §7 (M3 report §5 item 6 → API_DESIGN §8 M3 note and T-CASE-07e).

**Decisions for you:**
- **F-3:** confirm 409 `CASE_MEMBER_ALREADY_ACTIVE` (recommended) for "naming the current lead".
- **F-5:** choose (a) accept, (b) require `q` and a smaller page (recommended), or (c) stricter.
- **F-7 / F-9:** confirm D-M3-8 and D-M3-5 as implemented (recommended).
- The eight M3 decisions in `PHASE_7_M3_REPORT.md` §5 are still awaiting your approval as a group.

**Accept or defer, no action now:** F-8 (Phase 10), F-10 (accept).

## 6. Safety statement

- No code, schema, migration, Keycloak, Docker or configuration change was made. No database was touched; no test was run.
- Git: nothing staged, committed, pushed or stashed. The only new file is this review.
- M4 not started.

## 7. Implementation update 2026-12-08 (after your approval)

Implemented exactly as approved: F-4, F-6 and the citation correction. Nothing else changed:
- F-5 and eligible-member search: unchanged.
- F-7 to F-10: unchanged.
- The F-1, F-2 and F-3 fixes: unchanged.
- No database, migration, Keycloak or Docker change.

**F-6, code:** `backend/src/modules/cases/case-members.service.ts`.
- `mutate()` takes an optional `target` (the canonical ids the request names) and adds it to the metadata of every DENIED row it writes.
- `add()` passes `{ userId, viaDepartmentId }`.
- `assignLead()` passes `{ newLeadUserId, viaDepartmentId }`.
- These keys were already on the allow-list for these actions. There is no new action, outcome, reason code or allow-list entry.
- SUCCESS rows are unchanged, and so are `change` and `remove`.
- Limitation: a refusal by the permission guard itself, before the service runs, still records only the permission. This applies to a caller who can never hold any case permission, such as a Super Admin or an Auditor. The guard does not read the request body.

**F-4 and F-6, tests:** `backend/test/e2e/phase7-members.e2e.test.ts`.

| Test | Probe | What it proves |
|---|---|---|
| T-CASE-F4a | P6 | SA, AUDITOR and DA-only users as targets: every case role through `POST /members`, and as new lead → 422 `ROLE_NOT_HELD`, audited with the target; nothing written |
| T-CASE-F4b | P7 | One user, PO in d1 and FE in d2: eligibility is judged per via-department (add, PATCH and refusals). Revoking the d2 role makes only the d2 row ineffective |
| T-CASE-F4c | P9 | Two concurrent removes → one 204, one unaudited 404; closed once by the winner, one history row |
| T-CASE-F4d | P10 | CLOSED case with an INACTIVE owning department: removal → 409 `DEPARTMENT_INACTIVE` (audited); the DA gets 404; allowed again (204) once ACTIVE |
| T-CASE-F6 | — | Hidden case (404), non-lead member (403), self-add and self-lead with UPPER-case ids (403), cross-department (422), read-only (409), lead swap by the lead (403): each DENIED row names the canonical target |

**Citation:** `PHASE_7_M3_SECURITY_REMEDIATION_REPORT.md` §7 now cites the API_DESIGN §8 M3 note and T-CASE-07e instead of "M3 report §5, item 6".

**Results** (isolated test stack, `node tools/test-stack/test-stack.mjs run <suite>`, run one at a time):

| Suite | Result |
|---|---|
| `backend-typecheck` | PASSED (exit 0) |
| `backend-unit` | PASSED 69/69 |
| `backend-e2e-phase7` | PASSED 39/39 (34 + 5 new) |
| `backend-e2e-phase6` | PASSED 60/60 |
| `backend-e2e` (full, real test Keycloak) | PASSED 154/154 (149 + 5 new) |
| `backend-e2e-sa-isolation` | PASSED 9/9 |
| `database-drift` | PASSED ("No difference detected.") |
| `database-migrate-status`, `sa-isolation-migrate-status` | PASSED (6 migrations, up to date) |
| `database` | NOT RUN: no SQL, migration, guard or grant change |

**F-1 / F-2 / F-3 still fixed:**
- T-CASE-SEC01, T-CASE-SEC02 and T-SEC-UUID-01…03 / U01…U05 all pass in the runs above.
- The remediation code was not edited.

**Still open (product-owner decisions, unchanged):**
- F-5: eligible-members as a cross-department directory, Medium.
- F-3: confirm the code.
- F-7 / D-M3-8 and F-9 / D-M3-5: confirm.
- F-8: deferred to Phase 10. F-10: accept.
- The eight M3 decisions (`PHASE_7_M3_REPORT.md` §5).

## 8. Product-owner decisions (2026-12-09)

**Resolved:**
- F-4, F-6: fixed (§7).
- F-5: **APPROVED** (search term required, at most 20 rows; implemented in `PHASE_7_M3_FINAL_ACCEPTANCE_REPORT.md` §3).
- F-3: **APPROVED** (409 `CASE_MEMBER_ALREADY_ACTIVE`).

**Accepted:** F-7, F-9 and F-10.

**Deferred to Phase 10:** F-8.

**D-M3-1 … D-M3-8:** **APPROVED**.

M3: **ACCEPTED WITH FOLLOW-UPS**.
