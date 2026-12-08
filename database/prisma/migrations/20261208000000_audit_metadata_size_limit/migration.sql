-- ABHILEKH V1 Phase 6 (final verification, approved 2026-12-08): raise the audit
-- metadata size limit from 8192 to 32768 bytes.
--
-- HAND-WRITTEN SQL (DATABASE_DESIGN §6). Prisma does not model CHECK constraints,
-- so this migration causes no schema drift.
--
-- Why: department.update now records the complete descriptionBefore and
-- descriptionAfter values (up to 2000 characters each, the API maximum;
-- LONG_STRING_LIMITS in backend/src/security/audit/audit.service.ts). In multi-byte
-- scripts the metadata exceeds 8192 bytes: measured 8207 bytes (ASCII → Devanagari),
-- 12207 (Devanagari → Devanagari) and 17335 (4-byte characters, worst case).
-- 32768 keeps that worst case with room to spare and still bounds every row.
--
-- Effect: only the limit changes. The constraint keeps its name and remains a CHECK
-- on pg_column_size("metadata"); existing rows (all ≤ 8192 bytes) are re-validated
-- and pass. No column, grant, trigger, index or data is changed or removed. One
-- statement, so it is applied atomically. ACCESS EXCLUSIVE lock on audit_events for
-- the duration of the re-validation (a full scan).
ALTER TABLE "audit_events"
  DROP CONSTRAINT "audit_events_metadata_size_ck",
  ADD CONSTRAINT "audit_events_metadata_size_ck" CHECK (pg_column_size("metadata") <= 32768);
