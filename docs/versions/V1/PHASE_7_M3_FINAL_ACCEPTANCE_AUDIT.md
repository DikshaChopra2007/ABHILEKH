# Phase 7 — M3 final acceptance audit (case membership and history)

**Date:** 2026-12-08
**Type:** audit only. No application code, schema, migration, configuration or development-database change was made. M4 was not started.
**Final classification:** **NOT ACCEPTED** (one High-severity security defect in M3; see §15 and §19).

---

## 1. Executive summary

M3 works as designed for ordinary requests, and every rerun suite passed. But the audit found a real **self-modification bypass**:

> A user can add themselves to a case, or make themselves the Lead Investigator, by sending their own user id in **UPPERCASE**.

How it works:
- The self-check compares the id text exactly (`dto.userId === actor.userId`).
- PostgreSQL treats `ABC…` and `abc…` as the same UUID, so the database operation then goes ahead.

This was confirmed on the isolated test stack:
- A Department Admin who is also an Investigating Officer added themselves as INVESTIGATOR (201).
- The same kind of user made themselves the Lead Investigator (200).

This breaks AUTHORIZATION_DESIGN §6.2 rule 1, and it is an escalation path: a DA's metadata-only view becomes full member access. **This blocks M3 acceptance.**

The same weakness exists in **Phase 6** (pre-existing): a Super Admin added themselves to a department with an uppercase id (201). It is reported separately in F-2; it is not an M3 regression.

Other findings:
- One Medium: an uppercase "same lead" swap gives a 500 instead of 409. The transaction rolls back, so no data is damaged.
- Several Low or Informational items: test gaps, cursor properties, privacy hardening of eligible-members, the audit detail of DENIED rows.

Six of the eight M3 decisions verified as PASS. D-M3-2 is FAIL because of the bypass. D-M3-5 is PARTIAL: the cursors have no expiry and are not bound to filters, which the design does not require but the audit request lists.

## 2. Scope and files inspected

- **M3 code:** `backend/src/modules/cases/case-members.service.ts`, `case-members.dto.ts`, `cases.controller.ts` (M3 routes), `cases.module.ts`, `cases.dto.ts` (exports only), `backend/src/platform/common/http/cursor.ts`, `backend/src/platform/config/app-config.ts`.
- **Shared code used by M3:** `case-policy.ts`, `case-role-matrix.ts`, `permission.guard.ts`, `permission-matrix.ts`, `denial.ts`, `decision.ts`, `audit.service.ts`, `domain-error.ts`, `paging.ts`, `validation-pipe.ts`, `actor-builder.ts`, `admin-rules.ts`, `target-snapshot.ts`, `user-provisioning.service.ts` (self-check), the Phase 6 department and user controllers (UUID pipes).
- **Database:** migration `20261209000000_cases` (G-6 `case_members_guard`, G-7, `case_role_eligible`, grants), `schema.prisma` (`CaseMember`, `CaseEvent`).
- **Tests:** `backend/test/e2e/phase7-members.e2e.test.ts`, `phase7-cases.e2e.test.ts`, `backend/test/unit/case-members.test.ts`, `config.test.ts`, `support/fixtures.ts`.
- **Git:** `git status`, `git diff --stat`, `git diff --check`.

## 3. Documentation and decision sources

Read for this audit:
- `docs/versions/V1/CLAUDE.md`. A top-level `CLAUDE.md` does not exist; this is the project's instructions file.
- `PHASE_7_M1_REPORT.md`, `PHASE_7_M2_REPORT.md`, `PHASE_7_M2_ACCEPTANCE_REVIEW.md`, `PHASE_7_M3_REPORT.md`.
- `design/PHASE_7_M1_SCHEMA_DESIGN.md` (§4 guards, §4.2 lead paths, §5 check order and state table, §6, §7).
- `design/AUTHORIZATION_DESIGN.md` (§6.2 rule 1, §6.3 eligibility, §7.1 matrix).
- `design/API_DESIGN.md` (§1.3 cursors, §7 history, §8 members).
- `design/DATABASE_DESIGN.md` (case_members).
- `design/AUDIT_AND_SECURITY_DESIGN.md` (§2 denial auditing).
- `design/TESTING_STRATEGY.md` (T-CASE-07…09, 13; T-AUTHZ-08, 22, 24).
- `docs/PROJECT_STATUS.md`.

Authoritative M3 requirements:
- API §8: routes, DTO, errors.
- M1 §4.2: lead paths.
- M1 §5: check order and the operation × state table (Q-04, Q-32, C-9, D-3, U-1).
- AUTHZ §6.2 rule 1 and §6.3 / Q-02 pairings.
- AUDIT §2: policy denials are audited with a reason code.
- API §1.3: an HMAC-signed opaque cursor.

The eight M3 decisions are gap-fillers proposed in `PHASE_7_M3_REPORT.md` §5. They are **not yet approved**.

## 4. Eight-decision verification

| # | Decision | Implementation evidence | Tests | Result | Recommendation |
|---|---|---|---|---|---|
| D-M3-1 | PATCH on the lead's row → 409 `CANNOT_REMOVE_LEAD` | `change()` l.269; refused before any write; inside the case-locked transaction | T-CASE-07b (DA on lead row → 409; lead on own row → 403); refusal writes one DENIED row (pattern verified in `assertDenied`) | **PASS** | Accept. Optionally a dedicated code later; not needed |
| D-M3-2 | `SELF_MODIFICATION_FORBIDDEN` on every member route | l.231 (`add`), l.342 (`assignLead`): **exact string comparison of client input**; `change`/`remove` compare database values (safe) | Tests use lowercase ids only. **Probe: uppercase self-add 201, uppercase self-lead 200** | **FAIL** (F-1) | Fix before acceptance (§16) |
| D-M3-3 | INACTIVE via-department → 409 `DEPARTMENT_INACTIVE` | `requireEligible` l.467: via-department read `FOR SHARE` before the user; refusal audited | C-9 test (409, audited, nothing written) | **PASS** | Accept. A concurrent deactivation waits on the `FOR SHARE` lock (by design; not separately race-tested) |
| D-M3-4 | Unknown user or department → 422 `ROLE_NOT_HELD` | l.464 (unknown user), l.466 (unknown department) | T-AUTHZ-22 (unknown user, unknown department, inactive user, wrong role, no membership, cross-department) | **PASS** with notes | Accept. Notes: `INACTIVE_USER` reveals that an id belongs to a deactivated account (an approved API code; ids are random UUIDs, so guessing is impractical); small timing difference (unknown user returns before the membership queries) |
| D-M3-5 | `CURSOR_SIGNING_KEY` | HMAC-SHA256, constant-time compare, case-bound scope; 32–512 characters; required in production (`app-config.ts` l.123); random per process otherwise | T-CASE-U11, B-CFG-02, history e2e (4 tamper forms, foreign case) | **PARTIAL** | Accept the key handling. The cursors have no expiry and are not bound to filters (§9); both are harmless for an id-only keyset cursor, but need your decision |
| D-M3-6 | Response shapes | `CaseMemberView`, `EligibleMemberView`, `LeadChangeView`, `CaseEventView` | 07a–07e, eligible, history | **PASS** | Accept. No e-mail, Keycloak subject or row version is returned |
| D-M3-7 | 422 `USER_NOT_ELIGIBLE` audited DENIED | `requireEligible` → `refuse(…, reason)` → `withDenialAudit` | T-AUTHZ-22 (8 conditions), probe P11 | **PASS** with note | Accept. Note: the DENIED row's metadata has only `permission`; the target `userId` is not recorded (F-6) |
| D-M3-8 | Unknown, foreign or closed member id → 404 `CASE_MEMBER_NOT_FOUND`, unaudited | `openMember` l.444; one query filters by both id and case | 07b, 07c; probes P9, P11 | **PASS** with note | Accept, or audit cross-case ids (F-7). The response does not reveal whether the id belongs to another case (same 404 and body) |

## 5. Functional audit findings

All 7 routes were reviewed for authentication (global guard), actor resolution (database-built Actor), authorization (guard `caseParam`, then `decideCase`), validation (whitelisting DTOs, code-point limits, NUL refused), transactions, locking, history, audit, error mapping and serialization.

- **Add / change / remove / lead swap:**
  - One transaction each, with the case locked `FOR UPDATE` first.
  - History and audit rows are written in the same transaction.
  - Refusals are audited outside the transaction.
  - Correct except for F-1 and F-3.
- **Role eligibility (Q-02):** every mapping was verified, by tests and probes:
  - IO → LEAD (same department) and INVESTIGATOR (same department).
  - PO → INVESTIGATOR or CONTRIBUTOR (same department only; probe P7: a PO of D2 as INVESTIGATOR → `CROSS_DEPARTMENT_NOT_ALLOWED`).
  - FE → CONTRIBUTOR (any department).
  - PR → REVIEWER.
  - CA → RESTRICTED_VIEWER.
  - SA, AUDITOR and a DA-only user as targets → 422 `ROLE_NOT_HELD` (probe P6).
  - A multi-department user is evaluated per via-department (probe P7: PO in D1 + FE in D2, CONTRIBUTOR via D2 → 201).
  - Revoked roles (T-AUTHZ-24, 07e) and inactive accounts (T-AUTHZ-22) do not qualify.
- **Department membership alone grants nothing:** a same-department non-member gets 404 on every route (T-AUTHZ-11/12/23 M3).
- **Eligible-members:** correct pairing filter, caller excluded, no e-mail. Privacy note in F-5.

## 6. Authorization and IDOR findings

| Persona | members (read) | eligible / add / change / remove | lead swap | history |
|---|---|---|---|---|
| Super Admin | 404 (guard) | 404 | 404 | 404 |
| Auditor | 404 (guard) | 404 | 404 | 404 |
| DA of owning department (ACTIVE) | 200 | allowed | allowed | 200 |
| DA, owning department INACTIVE | 404 | 404 | 404 | 404 |
| DA of another department | 404 | 404 | 404 | 404 |
| LEAD (IO) | 200 | allowed | 403 | 200 |
| INVESTIGATOR (IO/PO) | 200 | 403 | 403 | 200 |
| CONTRIBUTOR (PO/FE) | 200 | 403 | 403 | 200 |
| REVIEWER (PR) | 200 | 403 | 403 | 200 |
| RESTRICTED_VIEWER (CA) | 403 | 403 | 403 | 403 |
| Member whose role was revoked | 404 | 404 | 404 | 404 |
| Same-department non-member | 404 | 404 | 404 | 404 |
| Inactive user / no membership | 401 or 404 (no Actor, or no case access) | same | same | same |

Sources: T-AUTHZ-11/12/23 (M3, 7 routes × SA/AUDITOR/non-member), 07a, 07e, T-AUTHZ-24, C-9, eligible and history tests, and the Phase 5 authentication suites.

- **Case-id substitution:** the case is reloaded and the policy is applied for every request. Random ids give the same 404.
- **Member-id substitution:** the member row is read with `id AND case_id`, so another case's row gives the same 404 as an unknown id (probe P11).
- **User-id enumeration:** ids are UUIDs, and unknown ids answer like ineligible ones. See D-M3-4 for `INACTIVE_USER`.
- **Self-modification:** **bypass with uppercase ids (F-1).**
- **Authorization is always server-side.**

## 7. Lead Investigator integrity

- Exactly one open lead after every path. The partial unique index and the deferred G-7 enforce it in the database.
- Probe P8: two DAs swapping at the same time → both 200, serialized by the case lock, ending with exactly 1 open lead.
- The lead cannot be added through `/members` (400) or changed through PATCH (409), and can only be removed by a swap.
- Failed swaps leave the lead unchanged (07e, the audit-failure test).
- Previous-lead history is kept: the closed row has `LEAD_CHANGED` and the reason.
- **F-3:** an uppercase id of the current lead gives a 500 (G-6 refuses to change an already-closed row). It rolls back cleanly; probe P3 showed 1 open row remained.
- Phase 6 deactivation flows never touch `case_members`. A deactivated lead becomes an ineffective row; no rows are deleted.

## 8. Membership history

- Role change closes the old row (`ROLE_CHANGED`) and inserts a new one.
- Removal records `REMOVED` and the reason; a lead swap records `LEAD_CHANGED`.
- `case_events` is append-only (trigger). `case_members` rows can only be closed (G-6). No route edits or deletes history.
- History order and paging: newest first, and the cursor walk returns every row once.
- RESTRICTED_VIEWER → 403. A revoked member → 404.
- Concurrent changes are serialized by the case lock. Probes P9 (two removes: 204 and 404) and P9b (change vs remove: 200 and 404) left one consistent open row.

## 9. Cursor-signing security

| Check | Result |
|---|---|
| Modified cursor rejected | PASS (400 `INVALID_CURSOR`) |
| Cursor signed with another key rejected | PASS (unit) |
| **Expired cursor rejected** | **Not applicable: cursors do not expire.** The design does not require expiry. A cursor only marks a position (a history id the caller has already seen) |
| Cursor for another case rejected | PASS (the scope includes the case id) |
| **Reuse with other filters** | **Not bound:** probe P11, a cursor reused with `eventType=CASE_CREATED` → 200. Harmless (it only continues below that id), but not "bound" |
| Malformed / oversized | PASS (400 `INVALID_CURSOR` / 400 `VALIDATION_FAILED` above 512 characters) |
| Production without a key refuses to start | PASS (B-CFG-02, including a key that is too short) |
| No secret hardcoded, committed or logged | PASS: no key in the repository; `.env.example` holds an empty placeholder; the config never prints values. The only literal is a test-fixture string in `config.test.ts` |
| Dev/test determinism | Random per process: cursors break after a restart (documented). The tests run inside one process, so they are deterministic |
| Key rotation | Changing the key invalidates outstanding cursors (400, start again). No dual-key support (acceptable for V1) |
| Entropy | Length is checked, randomness is not (F-8, Low) |

## 10. Audit and transaction integrity

- **Successes:** the business change, the history row and the SUCCESS audit row are atomic. The T-CASE-09 failure injection (add and lead swap) left no rows and no events.
- **Refusals:** exactly one DENIED row (`assertDenied` in 9 places) and no history row.
- **Unaudited by design:** repeat conflicts (`CASE_MEMBER_ALREADY_ACTIVE`) and 404 `CASE_MEMBER_NOT_FOUND`.
- M3 uses the existing `AuditService.record` / `recordOutsideTransaction` and allow-lists. There is no parallel mechanism.
- `case.read` stays DENIED-only.

## 11. Code-quality findings

- Types are strict and the typecheck passes.
- Unsafe casts: one non-null assertion when building the lead-swap response (`rows.find(...)!`), safe because the ids were just created.
- Prisma errors: unique violations map to 409; any other database error becomes 500 (this produces F-3).
- No N+1 queries: members are listed with 2 queries. A mutation's response recomputes `effective` for the whole case (1 query; fine at case sizes).
- **Lock order:** the case lock comes first everywhere. In a lead swap the two users are locked `FOR SHARE` in request order (new lead, then old lead). Shared locks do not conflict with each other; the deadlock risk with Phase 6 `FOR UPDATE` on a single user is negligible (Informational).
- Reads (list, eligible, history) check authorization and then query outside one transaction. A concurrent revocation between the two can return one last page (Informational; the same pattern as M2 reads).
- `eligible-members` uses `ILIKE '%…%'` without an index (fine for V1; Informational).
- No logging of request bodies, cursors or secrets was found in M3 code.

## 12. Test results

**Rerun during this audit** (isolated test stack, one at a time, `node tools/test-stack/test-stack.mjs run <suite>`):

| Suite | Result |
|---|---|
| `backend-typecheck` | **PASSED** (exit 0) |
| `backend-unit` | **PASSED** 64/64 |
| `backend-e2e-phase7` | **PASSED** 32/32 (route inventory T-AUTHZ-20 and T-CASE-M00 included) |
| `backend-e2e-phase6` | **PASSED** 57/57 |
| `backend-e2e-sa-isolation` | **PASSED** 9/9 |
| `database-drift` | **PASSED** ("No difference detected") |
| `database-migrate-status` / `sa-isolation-migrate-status` | **PASSED** (both up to date) |
| `backend-e2e` (full, real test Keycloak) | **PASSED** 144/144 |
| `database` | **NOT RUN**: M3 adds no SQL, guard, grant or migration. G-6/G-7 coverage is unchanged since its last pass (M2: 47 passed, 2 skipped). The suite takes about 48 minutes here and failed once before from memory pressure |

**Audit probe:** a temporary test file (`phase7-zz-audit-probe`) ran once inside `backend-e2e-phase7`, which reported 33/33. It recorded behaviour and asserted nothing. It was then **deleted**, together with its build output. The results (P1–P11) are quoted in this report.

**Previously reported (M3 report), not repeated separately:** the same counts as above.

No test failed. None was blocked by infrastructure.

## 13. Phase 5 / Phase 6 regression

- Phase 6 e2e 57/57, full e2e and SA isolation (§12).
- Shared files changed by M3:
  - `app-config.ts`: new `CURSOR_SIGNING_KEY`. **This changes the production startup contract:** production now refuses to start without it. It is not a permission or API change, but it is a deployment change.
  - `.env.example`.
  - `config.test.ts`.
- No Phase 5 or Phase 6 permission, route or audit behaviour was changed by M3.
- **Pre-existing Phase 5/6 weakness found (F-2):** the same case-sensitive self-check.

## 14. Git diff summary

- M3 is uncommitted:
  - New: `case-members.service.ts`, `case-members.dto.ts`, `cursor.ts`, `phase7-members.e2e.test.ts`, `case-members.test.ts`, `PHASE_7_M3_REPORT.md`, this report.
  - Modified: `cases.controller.ts`, `cases.module.ts`, `cases.dto.ts`, `app-config.ts`, `config.test.ts`, `.env.example`, `phase7-cases.e2e.test.ts`, `API_DESIGN.md`, `PROJECT_STATUS.md`.
- Earlier uncommitted M1/M2 work and your `CLAUDE.md` change are preserved.
- `git diff --check` is clean. **Nothing is staged, committed or pushed.**
- The temporary probe file is gone: `git status` shows no trace of it.

## 15. Security vulnerabilities

| ID | Severity | Where | Evidence | Impact | Blocks |
|---|---|---|---|---|---|
| **F-1** | **High** | `case-members.service.ts` `add()` l.231, `assignLead()` l.342 | Probe P1: uppercase own id → 201 and the row exists (lowercase → 403). Probe P2: DA+IO names themselves new lead (uppercase) → 200 | Rule 1 bypass. A DA who also holds a case-eligible role can join any case of their department, or take over as Lead Investigator. Their metadata-only view becomes full member access (document access from Phase 8). Self-audit trail: the SUCCESS row names the actor, so the act is traceable | **M3 acceptance and M4** |
| **F-2** | **High (pre-existing, Phase 5/6)** | `admin-rules.ts` `notSelf()` l.31 with `target-snapshot.ts` (input id); `user-provisioning.service.ts` `assertNotSelf()` l.471 | Probe P4: SA `POST /departments/{d}/memberships {userId: OWN_ID_UPPERCASE}` → 201 (lowercase → 403) | The same rule-1 bypass in Phase 6 administration: membership add and, by the same code path, likely role grants and Phase 5 status changes. Other rules still apply (for example TARGET_IS_ADMINISTRATOR, LAST_SUPER_ADMIN) | Not an M3 regression. Recommend fixing together with F-1 (your decision) |
| F-3 | Medium | `assignLead()` l.344 | Probe P3: uppercase id of the current lead → 500 `INTERNAL_ERROR`; rolled back (1 open row) | Wrong status. A 500 on client input. No data damage | Fixed by the F-1 fix |
| F-4 | Low | Tests | Tests use lowercase ids only. No test covers: CLOSED + owning department INACTIVE remove (probe P10: 409, correct), concurrent swaps (P8), concurrent remove (P9), multi-membership (P7), SA/AUDITOR/DA as targets (P6) | Regressions in these paths would go unnoticed | No; add with the F-1 fix |
| F-5 | Low (privacy) | `eligible()` | No `q` required: a lead can page through every active FE, PR and CA in all departments (username, full name, designation, department) | Bulk cross-department directory listing by case leads. The route itself is approved (Workflow C, API §8) | No; product-owner decision (for example require `q`) |
| F-6 | Low | DENIED rows of `case.member_add` / `lead_assign` | Probe P11: metadata `{ permission }` only | An investigator cannot see from the audit row whom the refused attempt targeted (`userId` is allow-listed for `case.member_add`) | No |
| F-7 | Low | `openMember()` l.444 (D-M3-8) | Probe P11: a cross-case member id → 404, 0 audit rows | Cross-case id probing leaves no trace. AUDIT §2 asks for policy denials to be audited; this is classified as "not found" | No; product-owner decision |
| F-8 | Low | `app-config.ts` l.82 | Length 32–512 only | A weak but long key would be accepted | No |
| F-9 | Informational | Cursor | No expiry, no filter binding (§9) | None practical | No; product-owner decision |
| F-10 | Informational | `requireEligible` | An unknown user returns before the membership and role queries | Small timing difference. Ids are random UUIDs, so this is not a practical enumeration path | No |

## 16. Defects and recommended fixes (not implemented)

1. **F-1 / F-3 (blocking):** make id comparisons canonical.
   - Preferred: one shared rule, so every UUID taken from a client is lowercased before use (a `@Transform` on UUID DTO fields plus a canonicalising param pipe, or in the global validation pipe).
   - Also compare against the id **loaded from the database** (for example the locked user row) rather than the raw input.
   - Add tests: uppercase self-add, uppercase self-lead, uppercase same-lead (expect 409), and mixed-case member and case ids.
2. **F-2:** apply the same canonicalisation to Phase 5/6 routes (`notSelf`, `assertNotSelf`), with tests. This touches accepted phases, so it needs your approval.
3. **F-4:** add the missing tests listed in F-4.
4. **F-5…F-9:** product-owner decisions. Recommended:
   - require `q` on eligible-members (or cap it);
   - record the target `userId` on DENIED member rows;
   - audit cross-case member ids as DENIED (`MEMBER_NOT_IN_CASE`);
   - check key entropy, or document a generator;
   - keep cursors without expiry.

## 17. Deferred to Phase 8

- Revoking a RESTRICTED_VIEWER's document grants on removal.
- `relatedDocumentId` in history.
- Document-level effects of membership.

Also outstanding, outside M3: the development-database migration to Phase 7 and T-INT-11 (separate approval).

## 18. M3 acceptance checklist

| Item | Status |
|---|---|
| All 7 routes implemented as API §7/§8 | ✅ |
| Approved pairings (Q-02), D-3, C-9, Q-04, Q-32 | ✅ |
| Exactly one lead on every path, including concurrency | ✅ |
| History append-only, ordered, paged, case-bound cursors | ✅ |
| Audit: SUCCESS per change, DENIED per refusal, atomic | ✅ |
| 404 concealment for SA, AUDITOR, non-members, random ids | ✅ |
| **Rule 1 (self-modification) cannot be bypassed** | ❌ F-1 |
| No 500 on valid client input | ❌ F-3 |
| Regression suites pass | ✅ (§12) |
| Documentation matches the code | ✅ (the M3 report and API notes match). The M3 report does not mention F-1 |
| Eight decisions recorded | ✅ (M3 report §5; awaiting approval) |
| M4 not started | ✅ |

## 19. Final recommendation

**NOT ACCEPTED.** F-1 is a High-severity authorization defect introduced by M3: a confirmed self-modification bypass. It must be fixed and covered by tests before M3 can be accepted and before M4 starts.

Once F-1 and F-3 are fixed and the F-4 tests are added, the expected classification is **ACCEPT WITH FOLLOW-UPS**: F-5 to F-9 are product-owner decisions, and F-2 is a pre-existing Phase 5/6 issue that should be scheduled.

No fix has been implemented. Waiting for your approval.

---

## Addendum 2026-12-08 — remediation of F-1, F-2, F-3

This addendum leaves the audit above unchanged; it records what happened after it.

- **F-1 (High): fixed.** Self-add, self-lead, and changing or removing one's own row are refused (403 `SELF_MODIFICATION_FORBIDDEN`, audited) for lowercase, UPPERCASE and mixed-case ids. Tests: T-CASE-SEC01.
- **F-2 (High, Phase 5/6): fixed.** Membership add, role grant, role revoke, deactivate and activate are refused for one's own id in every letter case. Tests: T-SEC-UUID-01/02.
- **F-3 (Medium): fixed.** Naming the current lead in any letter case returns the existing 409 `CASE_MEMBER_ALREADY_ACTIVE` (unaudited, nothing written) instead of 500. Tests: T-CASE-SEC02.
- **F-4:** partly addressed by the new tests (concurrent swaps with mixed-case ids, uppercase paths). **F-5 to F-10:** unchanged, still open for the product owner.

Details, test commands and results: [`PHASE_7_M3_SECURITY_REMEDIATION_REPORT.md`](PHASE_7_M3_SECURITY_REMEDIATION_REPORT.md). The classification in §19 is not changed here: re-acceptance is the product owner's decision.

## Addendum 2026-12-08 (2) — F-4 and F-6 implemented

- **F-4: done.** T-CASE-F4a (P6: SA, AUDITOR and DA-only targets), F4b (P7: one user in two departments), F4c (P9: concurrent removal) and F4d (P10: CLOSED case whose owning department is INACTIVE). P8 was already covered by T-CASE-SEC02.
- **F-6: done.** The DENIED rows of `case.member_add` and `case.lead_assign` refused by the service name the intended target (T-CASE-F6).
- F-5 and F-7 to F-10 are unchanged and remain as described in `PHASE_7_M3_REMAINING_FINDINGS_REVIEW.md`. Re-acceptance is the product owner's decision.

## Addendum 2026-12-09 (3) — product-owner decisions

- F-1 to F-6: fixed and tested.
- F-3 and F-5: approved as implemented.
- F-7, F-9 and F-10: accepted. F-8: deferred to Phase 10.
- The eight M3 decisions: approved.
- M3: **ACCEPTED WITH FOLLOW-UPS**. See `PHASE_7_M3_FINAL_ACCEPTANCE_REPORT.md` §0.

The classification in §19 above is the audit's original finding and is left unchanged.
