#!/usr/bin/env bash
# Проверяет только инфраструктуру этой спецификации на одноразовых томах.
set -euo pipefail
base="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
work="$(mktemp -d)"
export RADUGA_SECRETS_DIR="$work"
project="raduga-infra-check-$(openssl rand -hex 8)"
dc=(docker compose -p "$project" --env-file "$base/.env.example" -f "$base/compose.yaml")
cleanup() {
    "${dc[@]}" down -v >/dev/null
    rm -r -- "$work"
}
trap cleanup EXIT
for name in db_bootstrap db_runtime db_migrator db_dispatch redis_password; do
    openssl rand -hex 32 >"$work/$name"
    chmod 0444 "$work/$name"
done
"${dc[@]}" up -d --wait --wait-timeout 90 db redis
query() {
    local role="$1" secret="$2" sql="$3"
    "${dc[@]}" exec -T db sh -ec '
        export PGPASSWORD="$(cat "/run/secrets/$2")"
        exec psql -h 127.0.0.1 -U "$1" -d raduga -X -At -v ON_ERROR_STOP=1 -c "$3"
    ' -- "$role" "$secret" "$sql"
}
runtime_flags="$(query raduga_runtime db_runtime "SELECT current_schema, has_schema_privilege(current_user,current_schema,'CREATE'), has_database_privilege(current_user,current_database(),'TEMP'), rolbypassrls FROM pg_roles WHERE rolname=current_user")"
[[ "$runtime_flags" == "raduga|f|f|f" ]]
query raduga_migrator db_migrator 'CREATE TABLE release_probe (id integer PRIMARY KEY)'
[[ "$(query raduga_dispatch db_dispatch "SELECT has_table_privilege(current_user,'release_probe','SELECT')")" == f ]]
"${dc[@]}" exec -T redis sh -ec '
    redis-cli --raw ping | grep -q NOAUTH
    export REDISCLI_AUTH="$(cat /run/secrets/redis_password)"
    test "$(redis-cli --raw config get maxmemory-policy | tail -n1)" = noeviction
    test "$(redis-cli --raw config get appendonly | tail -n1)" = yes
    test "$(redis-cli --raw set fixture:restart 1)" = OK
'
"${dc[@]}" restart redis
"${dc[@]}" up -d --wait --wait-timeout 45 redis
"${dc[@]}" exec -T redis sh -ec '
    export REDISCLI_AUTH="$(cat /run/secrets/redis_password)"
    test "$(redis-cli --raw get fixture:restart)" = 1
'
echo "Права PostgreSQL, аутентификация Redis и восстановление ключа после перезапуска проверены."
