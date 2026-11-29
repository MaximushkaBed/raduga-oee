#!/bin/sh
set -eu
# Используем штатный init-entrypoint postgres. Его временный сервер доступен внутри контейнера.
export MIGRATOR_PASSWORD="$(cat /run/secrets/db_migrator)"
export RUNTIME_PASSWORD="$(cat /run/secrets/db_runtime)"
export DISPATCH_PASSWORD="$(cat /run/secrets/db_dispatch)"
psql --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" -v ON_ERROR_STOP=1 <<'SQL'
\getenv migrator MIGRATOR_PASSWORD
\getenv runtime RUNTIME_PASSWORD
\getenv dispatch DISPATCH_PASSWORD
BEGIN;
CREATE ROLE raduga_migrator LOGIN PASSWORD :'migrator';
CREATE ROLE raduga_runtime LOGIN PASSWORD :'runtime';
CREATE ROLE raduga_dispatch LOGIN PASSWORD :'dispatch';
REVOKE ALL ON DATABASE raduga FROM PUBLIC;
GRANT CONNECT ON DATABASE raduga TO raduga_migrator, raduga_runtime, raduga_dispatch;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
CREATE SCHEMA raduga AUTHORIZATION raduga_migrator;
GRANT USAGE ON SCHEMA raduga TO raduga_runtime, raduga_dispatch;
ALTER DEFAULT PRIVILEGES FOR ROLE raduga_migrator REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
ALTER ROLE raduga_migrator IN DATABASE raduga SET search_path = raduga, pg_catalog;
ALTER ROLE raduga_runtime IN DATABASE raduga SET search_path = raduga, pg_catalog;
ALTER ROLE raduga_dispatch IN DATABASE raduga SET search_path = raduga, pg_catalog;
COMMIT;
SQL
