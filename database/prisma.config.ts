// Prisma 7 configuration (Q-28). Prisma 7 no longer reads `url` from the
// schema or loads .env by itself: connection settings live here.
//
// Roles (AD-10, DATABASE_DESIGN §1):
//   - Prisma CLI (migrate, diff, status) connects as abhilekh_owner.
//   - The shadow database is abhilekh_shadow (pre-created; Prisma wipes it).
//   - The application never uses this file: at runtime it connects as
//     abhilekh_app through the PostgreSQL driver adapter (src/db.ts).
//
// Secrets come from the repository's git-ignored .env (the same values Docker
// Compose uses). Explicit *_DATABASE_URL variables override, e.g. in CI.
import path from 'node:path';
import { defineConfig } from 'prisma/config';
import { databaseUrl } from './src/urls.ts';

// Phase 6 isolated test stack (PHASE_6_TEST_ISOLATION_DESIGN.md §6.2 G-6):
// the launcher sets ABHILEKH_TEST_STACK and the explicit test URLs. In that
// mode the development .env is never read, and the explicit URLs are required.
const testStack = process.env.ABHILEKH_TEST_STACK === 'abhilekh-test';
if (testStack) {
  if (!process.env.MIGRATE_DATABASE_URL || !process.env.SHADOW_DATABASE_URL) {
    throw new Error('test stack: MIGRATE_DATABASE_URL and SHADOW_DATABASE_URL must be set explicitly (use tools/test-stack/test-stack.mjs)');
  }
} else {
  try {
    process.loadEnvFile(path.resolve(process.cwd(), '..', '.env'));
  } catch {
    // No .env (e.g. CI): the explicit *_DATABASE_URL variables must be set.
  }
}

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: {
    url: process.env.MIGRATE_DATABASE_URL ?? databaseUrl('owner'),
    shadowDatabaseUrl: process.env.SHADOW_DATABASE_URL ?? databaseUrl('owner', 'abhilekh_shadow'),
  },
});
