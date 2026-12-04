// T-DB-12 (Q-28 spike): the other hand-written object types that Phase 2
// tables need (DATABASE_DESIGN §6) survive Prisma's diff. Runs on a throwaway
// copy of the schema and migrations and uses only the shadow database.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { prisma, ROOT } from './helpers.ts';

const SPIKE_MODELS = `
model SpikeDepartment {
  id    String @id @default(uuid()) @db.Uuid
  code  String @unique @db.VarChar(16)
  name  String @db.VarChar(100)
  title String @db.VarChar(200)
  cases SpikeCase[] @relation("SpikeDeptCases")
  @@index([title(ops: raw("gin_trgm_ops"))], type: Gin, map: "spike_departments_title_trgm_idx")
  @@map("spike_departments")
}

model SpikeCase {
  id           String          @id @default(uuid()) @db.Uuid
  departmentId String          @map("department_id") @db.Uuid
  leadUserId   String?         @map("lead_user_id") @db.Uuid
  department   SpikeDepartment @relation("SpikeDeptCases", fields: [departmentId], references: [id], onDelete: Restrict, onUpdate: Restrict)
  @@map("spike_cases")
}
`;

const SPIKE_SQL = `
-- CreateTable (generated shape)
CREATE TABLE "spike_departments" ("id" UUID NOT NULL, "code" VARCHAR(16) NOT NULL, "name" VARCHAR(100) NOT NULL, "title" VARCHAR(200) NOT NULL, CONSTRAINT "spike_departments_pkey" PRIMARY KEY ("id"));
CREATE TABLE "spike_cases" ("id" UUID NOT NULL, "department_id" UUID NOT NULL, "lead_user_id" UUID, CONSTRAINT "spike_cases_pkey" PRIMARY KEY ("id"));
CREATE UNIQUE INDEX "spike_departments_code_key" ON "spike_departments"("code");
CREATE INDEX "spike_departments_title_trgm_idx" ON "spike_departments" USING GIN ("title" gin_trgm_ops);
ALTER TABLE "spike_cases" ADD CONSTRAINT "spike_cases_department_id_fkey" FOREIGN KEY ("department_id") REFERENCES "spike_departments"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
-- HAND-WRITTEN
CREATE UNIQUE INDEX "spike_departments_name_lower_uq" ON "spike_departments" (lower("name"));
CREATE UNIQUE INDEX "spike_cases_one_lead_uq" ON "spike_cases" ("department_id", "lead_user_id") NULLS NOT DISTINCT;
CREATE UNIQUE INDEX "spike_cases_active_uq" ON "spike_cases" ("department_id") WHERE "lead_user_id" IS NOT NULL;
ALTER TABLE "spike_departments" ADD CONSTRAINT "spike_departments_code_ck" CHECK ("code" ~ '^[A-Z][A-Z0-9]{1,15}$');
ALTER TABLE "spike_cases" ALTER CONSTRAINT "spike_cases_department_id_fkey" DEFERRABLE INITIALLY DEFERRED;
`;

const NL = String.fromCharCode(10);

function spikeDiff(models: string, sql: string): string {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'abk-spike-'));
  try {
    fs.cpSync(path.join(ROOT, 'prisma'), path.join(tmp, 'prisma'), { recursive: true });
    fs.appendFileSync(path.join(tmp, 'prisma', 'schema.prisma'), models);
    const dir = path.join(tmp, 'prisma', 'migrations', '20261204000001_spike');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'migration.sql'), sql);
    const r = prisma(['migrate', 'diff', '--from-migrations', path.join(tmp, 'prisma', 'migrations'), '--to-schema', path.join(tmp, 'prisma', 'schema.prisma'), '--script']);
    assert.equal(r.status, 0, r.out);
    return r.out.split(NL).filter((l) => l.trim() && !l.startsWith('--') && !/Loaded Prisma config/.test(l)).join(NL);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

test('T-DB-12a HAZARD (regression marker): an undeclared NULLS NOT DISTINCT unique index would be DROPPED by the next migration', () => {
  const sql = spikeDiff(SPIKE_MODELS, SPIKE_SQL);
  console.log(sql || '(empty diff)');
  // Functional unique, partial unique, CHECK, deferrable FK and GIN trigram are
  // all ignored by Prisma (preserved). Only the plain-column unique index is not.
  assert.equal(sql, 'DROP INDEX "spike_cases_one_lead_uq";');
});

test('T-DB-12b MITIGATION: declare it with @@unique(map:) and keep NULLS NOT DISTINCT hand-written: no drift', () => {
  const models = SPIKE_MODELS.replace('@@map("spike_cases")', '@@unique([departmentId, leadUserId], map: "spike_cases_one_lead_uq")' + NL + '  @@map("spike_cases")');
  const sql = spikeDiff(models, SPIKE_SQL);
  console.log(sql || '(empty diff)');
  assert.equal(sql, '', 'Prisma wants to change hand-written objects: ' + sql);
});
