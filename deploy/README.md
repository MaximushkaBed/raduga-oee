# Публикация стенда

После успешных backend-, frontend- и Compose-проверок push в `main` запускает job `deploy` из `.github/workflows/backend.yml`. GitHub Actions синхронизирует чистый checkout в `/root/platforms/raduga-oee`, а `server-deploy.sh` собирает образ с тегом SHA коммита, выполняет Alembic-миграции, ждёт healthcheck и проверяет публичный `/api/ready`.

Серверный `.env` не передаётся и не удаляется при синхронизации. В нём должны быть `POSTGRES_PASSWORD`, `RADUGA_MASTER_PASSWORD`, `AI_PROVIDER=openai` и `OPENAI_API_KEY`. Для GitHub Actions нужны secrets:

- `RADUGA_DEPLOY_HOST` — адрес сервера;
- `RADUGA_DEPLOY_USER` — SSH-пользователь;
- `RADUGA_DEPLOY_SSH_KEY` — отдельный закрытый ключ выкладки;
- `RADUGA_DEPLOY_HOST_KEY` — строка `known_hosts` для сервера.

При ошибке скрипт пытается вернуть контейнеры на предыдущий локальный образ. Образы намеренно не очищаются автоматически, чтобы предыдущая версия оставалась доступна. Ручной откат выполняется на сервере:

```bash
cd /root/platforms/raduga-oee
RADUGA_BACKEND_IMAGE=raduga-backend:<предыдущий-sha> RELEASE=<предыдущий-sha> \
  docker compose --env-file .env -p raduga-oee \
  -f compose.yaml -f deploy/compose.prod.yaml up -d --wait
curl --fail https://raduga.aican.cloud/api/ready
```

Откат приложения не отменяет уже применённую миграцию. Поэтому изменения схемы для автоматической выкладки должны оставаться обратно совместимыми с предыдущей версией приложения.
