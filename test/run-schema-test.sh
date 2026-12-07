#!/usr/bin/env bash
# Runs the schema tests against a local Postgres (developer use only).
# Usage: PGHOST=... PGPORT=... PGUSER=postgres test/run-schema-test.sh
set -euo pipefail
cd "$(dirname "$0")/.."
psql -q -v ON_ERROR_STOP=1 -c "drop database if exists sidera_test" -d postgres
psql -q -v ON_ERROR_STOP=1 -c "create database sidera_test" -d postgres
psql -q -v ON_ERROR_STOP=1 -d sidera_test -f test/supabase-stub.sql
psql -q -v ON_ERROR_STOP=1 -d sidera_test -f supabase/schema.sql
psql -q -d sidera_test -f test/schema-test.sql
