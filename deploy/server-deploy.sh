#!/usr/bin/env bash
set -Eeuo pipefail

release="${1:-}"
mode="${2:-deploy}"
project_root=/root/platforms/raduga-oee
release_dir="$project_root/releases/$release"
shared_env="$project_root/shared/.env"
backup_dir="$project_root/backups"

if [[ ! "$release" =~ ^[0-9a-f]{40}$ ]]; then
  echo "Ожидался полный SHA коммита." >&2
  exit 2
fi
if [[ "$mode" != deploy && "$mode" != rollback ]]; then
  echo "Допустимые режимы: deploy или rollback." >&2
  exit 2
fi
if [[ ! -d "$release_dir" ]]; then
  echo "На сервере отсутствует каталог релиза $release_dir." >&2
  exit 2
fi

install -d -m 700 "$project_root/shared" "$backup_dir"
if [[ ! -s "$shared_env" && -s "$project_root/.env" ]]; then
  install -m 600 "$project_root/.env" "$shared_env"
fi
if [[ ! -s "$shared_env" ]]; then
  echo "На сервере отсутствует $shared_env." >&2
  exit 2
fi
chmod 600 "$shared_env"

exec 9>"$project_root/deploy.lock"
if ! flock -n 9; then
  echo "Другая выкладка Raduga OEE ещё выполняется." >&2
  exit 3
fi

export RADUGA_BACKEND_IMAGE="raduga-backend:$release"
export RELEASE="$release"

compose=(
  docker compose
  --env-file "$shared_env"
  -p raduga-oee
  -f "$release_dir/compose.yaml"
  -f "$release_dir/deploy/compose.prod.yaml"
)
previous_image="$(docker inspect --format '{{.Config.Image}}' raduga_api 2>/dev/null || true)"
previous_link="$(readlink "$project_root/current" 2>/dev/null || true)"
previous_dir="$project_root/$previous_link"
previous_release="${previous_link##*/}"

if ! docker image inspect "$RADUGA_BACKEND_IMAGE" >/dev/null 2>&1; then
  echo "Образ $RADUGA_BACKEND_IMAGE не загружен на сервер." >&2
  exit 2
fi

compose_for() {
  local directory="$1"
  shift
  docker compose --env-file "$shared_env" -p raduga-oee \
    -f "$directory/compose.yaml" -f "$directory/deploy/compose.prod.yaml" "$@"
}

rollback() {
  local status="$1"
  trap - ERR
  set +e
  if [[ -n "$previous_image" ]] && docker image inspect "$previous_image" >/dev/null 2>&1; then
    echo "Выкладка не прошла; возвращаем контейнеры на $previous_image" >&2
    export RADUGA_BACKEND_IMAGE="$previous_image"
    if [[ -d "$previous_dir" && "$previous_release" =~ ^[0-9a-f]{40}$ ]]; then
      export RELEASE="$previous_release"
      compose_for "$previous_dir" up -d --no-build --wait
    else
      export RELEASE="rollback-${release:0:12}"
      "${compose[@]}" up -d --no-build --wait
    fi
  fi
  exit "$status"
}
trap 'rollback $?' ERR

cd "$release_dir"
"${compose[@]}" config -q

if [[ "$mode" == deploy ]]; then
  db_container="$(docker ps --filter label=com.docker.compose.project=raduga-oee \
    --filter label=com.docker.compose.service=db --format '{{.Names}}' | head -n 1)"
  if [[ -n "$db_container" ]]; then
    timestamp="$(date -u +%Y%m%dT%H%M%SZ)"
    backup="$backup_dir/${timestamp}-${release:0:12}.dump"
    umask 077
    docker exec "$db_container" pg_dump -U raduga -d raduga -Fc --no-owner --no-acl > "$backup.tmp"
    docker exec -i "$db_container" pg_restore --list < "$backup.tmp" >/dev/null
    mv "$backup.tmp" "$backup"
    find "$backup_dir" -maxdepth 1 -type f -name '*.dump' -mtime +14 -delete
    echo "Резервная копия БД: $backup"
  fi
fi

"${compose[@]}" up -d --no-build --wait
"${compose[@]}" exec -T api python -m app.demo.seed demo

ready=0
for _ in {1..12}; do
  if curl --fail --silent --show-error https://raduga.aican.cloud/api/ready | grep -q '"ok":true'; then
    ready=1
    break
  fi
  sleep 5
done
[[ "$ready" == 1 ]]
curl --fail --silent --show-error https://raduga.aican.cloud/ | grep -q '<div id="root">'

temporary_link="$project_root/.current-$release"
ln -sfn "releases/$release" "$temporary_link"
mv -Tf "$temporary_link" "$project_root/current"
printf '%s\t%s\t%s\n' "$(date -u +%FT%TZ)" "$mode" "$release" >> "$project_root/deployments.log"

# Точные SHA оставляют несколько мгновенных точек отката, но не заполняют диск бесконечно.
mapfile -t old_images < <(docker image ls raduga-backend --format '{{.Repository}}:{{.Tag}}' | awk '!seen[$0]++' | tail -n +11)
if ((${#old_images[@]})); then
  docker image rm "${old_images[@]}" >/dev/null 2>&1 || true
fi

trap - ERR
printf 'Развёрнут %s (%s)\n' "$release" "$RADUGA_BACKEND_IMAGE"
