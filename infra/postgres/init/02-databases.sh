#!/bin/sh
# ABHILEKH — extra databases for Prisma (Q-28). IDEMPOTENT and NON-DESTRUCTIVE.
#
# Runs automatically after 01-roles.sh when the data volume is first created.
# On an EXISTING volume, run it by hand (safe to repeat; it never drops data):
#
#   docker compose exec -T postgres sh /docker-entrypoint-initdb.d/02-databases.sh
#
# Creates, only if missing:
#   abhilekh_shadow  owned by abhilekh_owner; Prisma's shadow database for
#                    `migrate dev` / `migrate diff`. Prisma wipes it on every use,
#                    so it must never hold real data. abhilekh_app has no access.
#   abhilekh_test    owned by abhilekh_owner; automated database tests. Same
#                    privileges as "abhilekh": abhilekh_app may connect, has no
#                    DELETE or TRUNCATE, and never owns anything.
# revokes PUBLIC's default CONNECT on the maintenance databases (postgres,
# template1), and re-asserts the schema ownership and default privileges of all three
# application databases (GRANT/REVOKE/ALTER DEFAULT PRIVILEGES are repeatable).
set -eu

# Inside the container: superuser over the local socket. When run by hand,
# POSTGRES_PASSWORD comes from the container environment.
export PGPASSWORD="${POSTGRES_PASSWORD:?POSTGRES_PASSWORD is required}"
PSQL="psql -v ON_ERROR_STOP=1 --no-psqlrc --username ${POSTGRES_USER:-postgres}"

$PSQL --dbname postgres <<'SQL'
SELECT 'CREATE DATABASE abhilekh_shadow OWNER abhilekh_owner ENCODING ''UTF8'''
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'abhilekh_shadow')\gexec
SELECT 'CREATE DATABASE abhilekh_test OWNER abhilekh_owner ENCODING ''UTF8'''
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'abhilekh_test')\gexec

-- Hardening: PostgreSQL lets every role (PUBLIC) connect to the maintenance
-- databases by default. Application roles must reach only their own
-- database; the superuser is unaffected (T-DB-10).
REVOKE CONNECT, TEMPORARY ON DATABASE postgres FROM PUBLIC;
REVOKE CONNECT, TEMPORARY ON DATABASE template1 FROM PUBLIC;

REVOKE ALL ON DATABASE abhilekh_shadow FROM PUBLIC;
REVOKE ALL ON DATABASE abhilekh_test FROM PUBLIC;
GRANT CONNECT ON DATABASE abhilekh_test TO abhilekh_app;
SQL

for db in abhilekh abhilekh_test abhilekh_shadow; do
  $PSQL --dbname "$db" -v db="$db" <<'SQL'
ALTER SCHEMA public OWNER TO abhilekh_owner;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
SQL
done

# Runtime role privileges: identical in the real and the test database.
for db in abhilekh abhilekh_test; do
  $PSQL --dbname "$db" <<'SQL'
GRANT USAGE ON SCHEMA public TO abhilekh_app;
ALTER DEFAULT PRIVILEGES FOR ROLE abhilekh_owner IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE ON TABLES TO abhilekh_app;
ALTER DEFAULT PRIVILEGES FOR ROLE abhilekh_owner IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO abhilekh_app;
SQL
done

echo "ABHILEKH databases abhilekh_shadow and abhilekh_test are present and configured."
