-- ABHILEKH V1 Phase 7 M1 (found during verification on the isolated test database,
-- 2026-12-08). HAND-WRITTEN SQL.
--
-- Why: 20261209000000_cases created "cases_reference_number_prefix_idx" as a plain
-- B-tree index with the varchar_pattern_ops operator class, declared in the Prisma
-- schema. Prisma 7.10.1 generates that index but does not read the operator class
-- back from the database, so every drift check reported it as changed and every
-- future generated migration would drop and recreate it (T-DB-03, T-DB-04,
-- T-DB-12a/b). That migration was already applied to the isolated test database
-- and applied migrations are never edited, so the fix is this migration.
--
-- Fix: the same index as a PARTIAL index. Prisma ignores partial indexes (as the
-- Phase 6 partial indexes, T-DB-12a), so the schema no longer declares it. The
-- predicate is always true (the column is NOT NULL), and PostgreSQL proves it
-- from any "reference_number LIKE 'X%'" condition, so prefix searches still use it
-- under the en_US.utf8 collation.
--
-- Effect: replaces one index on "cases"; no data, column, constraint, trigger or
-- grant changes. Applied in one transaction by Prisma.
DROP INDEX "cases_reference_number_prefix_idx";
CREATE INDEX "cases_reference_number_prefix_idx" ON "cases" ("reference_number" varchar_pattern_ops)
  WHERE "reference_number" IS NOT NULL;
