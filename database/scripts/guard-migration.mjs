#!/usr/bin/env node
// Guard in front of every Prisma command that can CHANGE a database
// (migrate deploy, migrate dev, migrate reset, migrate resolve, db push).
//
// - Test stack (ABHILEKH_TEST_STACK=abhilekh-test, set only by the launcher):
//   allowed only when MIGRATE_DATABASE_URL targets the isolated test server
//   (127.0.0.1:5433, abhilekh_phase6_migration_test; or, only with
//   ABHILEKH_TEST_TARGET=sa-isolation, abhilekh_phase6_sa_isolation_test).
// - Otherwise the target is the DEVELOPMENT database, which is migrated only
//   with the product owner's separate approval: the run must set
//   ABHILEKH_CONFIRM_DEV_MIGRATION=abhilekh for that one command.
// Prints no URL or secret.
const env = process.env;
const refuse = (msg) => { console.error(`MIGRATION REFUSED: ${msg}`); process.exit(3); };

if (env.ABHILEKH_TEST_STACK === 'abhilekh-test') {
  let u;
  try { u = new URL(env.MIGRATE_DATABASE_URL ?? ''); } catch { refuse('MIGRATE_DATABASE_URL is missing or invalid in test-stack mode'); }
  const db = u.pathname.replace(/^\//, '');
  // The SA-isolation database (approved 2026-12-07) only when the launcher marks the run for it.
  const allowed = env.ABHILEKH_TEST_TARGET === 'sa-isolation' ? 'abhilekh_phase6_sa_isolation_test' : 'abhilekh_phase6_migration_test';
  if (!['127.0.0.1', 'localhost'].includes(u.hostname) || u.port !== '5433' || db !== allowed) {
    refuse(`test-stack mode may migrate only ${allowed} on 127.0.0.1:5433`);
  }
  process.exit(0);
}

if (env.ABHILEKH_CONFIRM_DEV_MIGRATION !== 'abhilekh') {
  refuse('this would change the DEVELOPMENT database. It needs the product owner\'s separate approval; '
    + 'then run once with ABHILEKH_CONFIRM_DEV_MIGRATION=abhilekh. For the isolated test database use: '
    + 'node ../tools/test-stack/test-stack.mjs run database-migrate-deploy');
}
