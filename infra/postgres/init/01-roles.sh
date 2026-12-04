#!/bin/sh
# ABHILEKH — PostgreSQL first-run initialisation (INFRASTRUCTURE_DESIGN.md §3).
#
# Run automatically by the postgres image's entrypoint ONCE, when the data
# volume is empty. Changing this file later has no effect on an existing
# volume; see infra/README.md.
#
# Creates:
#   abhilekh_owner  owns database "abhilekh"; runs migrations
#   abhilekh_app    runtime role for the backend; never gets DELETE or TRUNCATE
#   keycloak        owns database "keycloak"
#
# Passwords come from the environment and are passed to psql as variables, so
# they are quoted safely and never appear in logs.
set -eu

: "${ABHILEKH_OWNER_PASSWORD:?ABHILEKH_OWNER_PASSWORD is required}"
: "${ABHILEKH_APP_PASSWORD:?ABHILEKH_APP_PASSWORD is required}"
: "${KEYCLOAK_DB_PASSWORD:?KEYCLOAK_DB_PASSWORD is required}"

psql -v ON_ERROR_STOP=1 --no-psqlrc \
  --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  -v owner_pw="$ABHILEKH_OWNER_PASSWORD" \
  -v app_pw="$ABHILEKH_APP_PASSWORD" \
  -v kc_pw="$KEYCLOAK_DB_PASSWORD" <<'SQL'
-- Roles. NOSUPERUSER/NOCREATEDB/NOCREATEROLE are the defaults; stated explicitly.
CREATE ROLE abhilekh_owner LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD :'owner_pw';
-- NOINHERIT: abhilekh_app never silently inherits privileges from other roles.
CREATE ROLE abhilekh_app LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD :'app_pw';
CREATE ROLE keycloak LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD :'kc_pw';

CREATE DATABASE abhilekh OWNER abhilekh_owner ENCODING 'UTF8';
CREATE DATABASE keycloak OWNER keycloak ENCODING 'UTF8';

-- Nobody may connect unless granted explicitly (owners can, by ownership).
REVOKE ALL ON DATABASE abhilekh FROM PUBLIC;
REVOKE ALL ON DATABASE keycloak FROM PUBLIC;
GRANT CONNECT ON DATABASE abhilekh TO abhilekh_app;

\connect abhilekh
-- The owner role owns the schema; nobody else may create objects in it.
ALTER SCHEMA public OWNER TO abhilekh_owner;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO abhilekh_app;

-- Tables and sequences that abhilekh_owner creates later (in migrations) are
-- automatically readable and writable by abhilekh_app — but DELETE and
-- TRUNCATE are never granted (AD-10). Append-only and immutable tables are
-- narrowed further in the migrations themselves.
ALTER DEFAULT PRIVILEGES FOR ROLE abhilekh_owner IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE ON TABLES TO abhilekh_app;
ALTER DEFAULT PRIVILEGES FOR ROLE abhilekh_owner IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO abhilekh_app;

\connect keycloak
ALTER SCHEMA public OWNER TO keycloak;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
SQL

echo "ABHILEKH roles and databases created."
