#!/bin/bash
# Runs once on a fresh data volume (docker-entrypoint-initdb.d).
# Creates this environment's schema and a schema-scoped application role.
# Schema name comes from DB_SCHEMA in the compose environment:
#   javear (env-2/prod, data restored from AWS) or env1 (env-1/test, bootstrap).
# Table DDL never goes here — PGC_*/PGD_* tables are built by bootstrap (env-1)
# or restored from the AWS export (env-2).
set -euo pipefail

psql -v ON_ERROR_STOP=1 -v db_schema="$DB_SCHEMA" -v app_password="$APP_DB_PASSWORD" <<'SQL'
SELECT 'CREATE SCHEMA IF NOT EXISTS "' || :'db_schema' || '"'
WHERE NOT EXISTS (SELECT FROM pg_namespace WHERE nspname = :'db_schema')\gexec

-- Schema-scoped role: the app connects as evo_app with rights on this schema
-- only, so env-1 credentials cannot reach env-2's javear tables even if
-- network isolation ever fails. search_path is per-role, not per-database.
CREATE ROLE evo_app LOGIN PASSWORD :'app_password';
GRANT USAGE, CREATE ON SCHEMA :"db_schema" TO evo_app;
ALTER ROLE evo_app SET search_path TO :"db_schema", public;
SQL
