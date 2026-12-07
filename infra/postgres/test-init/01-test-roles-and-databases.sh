#!/bin/sh
# ABHILEKH — ISOLATED PHASE 6 TEST SERVER initialisation
# (PHASE_6_TEST_ISOLATION_DESIGN.md §2.2).
#
# Mounted ONLY into the "postgres-test" service of docker-compose.test.yml.
# Run automatically by the postgres image ONCE, when the test volume
# pg_test_data is first created. It never drops anything.
#
# Creates on the TEST server:
#   abhilekh_owner, abhilekh_app      same names and attributes as development
#                                     (the migrations grant to these names),
#                                     with TEST passwords from .env.test
#   abhilekh_phase6_migration_test    privileges as development "abhilekh"
#   abhilekh_phase6_migration_shadow  owner only; abhilekh_app cannot connect
# and revokes PUBLIC's CONNECT/TEMPORARY on postgres and template1.
#
# No database named abhilekh, abhilekh_test, abhilekh_shadow or keycloak is
# created here.
set -eu

: "${ABHILEKH_OWNER_PASSWORD:?ABHILEKH_OWNER_PASSWORD is required}"
: "${ABHILEKH_APP_PASSWORD:?ABHILEKH_APP_PASSWORD is required}"

psql -v ON_ERROR_STOP=1 --no-psqlrc \
  --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  -v owner_pw="$ABHILEKH_OWNER_PASSWORD" \
  -v app_pw="$ABHILEKH_APP_PASSWORD" <<'SQL'
SELECT format('CREATE ROLE abhilekh_owner LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD %L', :'owner_pw')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'abhilekh_owner')\gexec
SELECT format('CREATE ROLE abhilekh_app LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD %L', :'app_pw')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'abhilekh_app')\gexec

SELECT 'CREATE DATABASE abhilekh_phase6_migration_test OWNER abhilekh_owner ENCODING ''UTF8'''
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'abhilekh_phase6_migration_test')\gexec
SELECT 'CREATE DATABASE abhilekh_phase6_migration_shadow OWNER abhilekh_owner ENCODING ''UTF8'''
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'abhilekh_phase6_migration_shadow')\gexec

REVOKE CONNECT, TEMPORARY ON DATABASE postgres FROM PUBLIC;
REVOKE CONNECT, TEMPORARY ON DATABASE template1 FROM PUBLIC;
REVOKE ALL ON DATABASE abhilekh_phase6_migration_test FROM PUBLIC;
REVOKE ALL ON DATABASE abhilekh_phase6_migration_shadow FROM PUBLIC;
GRANT CONNECT ON DATABASE abhilekh_phase6_migration_test TO abhilekh_app;

\connect abhilekh_phase6_migration_test
ALTER SCHEMA public OWNER TO abhilekh_owner;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO abhilekh_app;
ALTER DEFAULT PRIVILEGES FOR ROLE abhilekh_owner IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE ON TABLES TO abhilekh_app;
ALTER DEFAULT PRIVILEGES FOR ROLE abhilekh_owner IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO abhilekh_app;

\connect abhilekh_phase6_migration_shadow
ALTER SCHEMA public OWNER TO abhilekh_owner;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
SQL

echo "ABHILEKH test server: roles and Phase 6 test databases are present."
