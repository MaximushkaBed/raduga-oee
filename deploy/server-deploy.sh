#!/usr/bin/env bash
set -Eeuo pipefail

release="${1:-}"
project_dir=/root/platforms/raduga-oee

if [[ ! "$release" =~ ^[0-9a-f]{40}$ ]]; then
  echo "Ожидался полный SHA коммита." >&2
  exit 2
fi
if [[ ! -s "$project_dir/.env" ]]; then
  echo "На сервере отсутствует $project_dir/.env." >&2
  exit 2
fi

export RADUGA_BACKEND_IMAGE="raduga-backend:${release:0:12}"
export RELEASE="$release"

compose=(
  docker compose
  --env-file "$project_dir/.env"
  -p raduga-oee
  -f "$project_dir/compose.yaml"
  -f "$project_dir/deploy/compose.prod.yaml"
)
previous_image="$(docker inspect --format '{{.Config.Image}}' raduga_api 2>/dev/null || true)"

rollback() {
  local status="$1"
  trap - ERR
  set +e
  if [[ -n "$previous_image" ]] && docker image inspect "$previous_image" >/dev/null 2>&1; then
    echo "Выкладка не прошла; возвращаем контейнеры на $previous_image" >&2
    export RADUGA_BACKEND_IMAGE="$previous_image"
    "${compose[@]}" up -d --wait
  fi
  exit "$status"
}
trap 'rollback $?' ERR

cd "$project_dir"
"${compose[@]}" config -q
"${compose[@]}" build api
"${compose[@]}" up -d --wait
"${compose[@]}" exec -T api python -m app.demo.seed demo
curl --fail --silent --show-error https://raduga.aican.cloud/api/ready | grep -q '"ok":true'

trap - ERR
printf 'Развёрнут %s (%s)\n' "$release" "$RADUGA_BACKEND_IMAGE"
