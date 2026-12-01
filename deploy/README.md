# Публикация стенда

После успешных backend-, frontend-, Playwright-, Compose- и security-проверок push в `main` запускает job `deploy` из `.github/workflows/backend.yml`. GitHub runner собирает неизменяемый образ с полным SHA, проверяет его Trivy и передаёт на сервер по проверенному SSH-соединению. Production-сервер больше не тратит CPU на сборку приложения.

Каждый checkout хранится отдельно в `/root/platforms/raduga-oee/releases/<sha>`, активный релиз указан атомарной ссылкой `current`. Перед Alembic создаётся проверенный custom-format `pg_dump` в `/root/platforms/raduga-oee/backups`; копии старше 14 дней удаляются. После запуска проверяются Compose healthcheck, публичный `/api/ready` и HTML приложения. Сохраняются десять последних backend-образов для быстрого отката.

Серверный `.env` не передаётся и не удаляется при синхронизации. Он хранится с правами `0600` в `/root/platforms/raduga-oee/shared/.env`; при первой выкладке скрипт безопасно переносит существующий `/root/platforms/raduga-oee/.env`. В файле должны быть `POSTGRES_PASSWORD`, `RADUGA_MASTER_PASSWORD`, `AI_PROVIDER=openai` и `OPENAI_API_KEY`. Для GitHub Actions нужны secrets:

- `RADUGA_DEPLOY_HOST` — адрес сервера;
- `RADUGA_DEPLOY_USER` — SSH-пользователь;
- `RADUGA_DEPLOY_SSH_KEY` — отдельный закрытый ключ выкладки;
- `RADUGA_DEPLOY_HOST_KEY` — строка `known_hosts` для сервера.

При ошибке скрипт возвращает контейнеры на предыдущий локальный образ и предыдущий каталог релиза. Ручной откат выполняется на сервере по полному SHA из `deployments.log`:

```bash
sha=<полный-предыдущий-sha>
bash "/root/platforms/raduga-oee/releases/$sha/deploy/server-deploy.sh" "$sha" rollback
curl --fail https://raduga.aican.cloud/api/ready
```

Откат приложения не отменяет уже применённую миграцию. Поэтому изменения схемы для автоматической выкладки должны оставаться обратно совместимыми с предыдущей версией приложения.

Перед публикацией репозитория проверка `security` блокирует утечки секретов, опасные конфигурации и исправляемые уязвимости высокой/критической важности. Deploy-secrets доступны только job после push в `main`; workflow из pull request, в том числе из форка, к production не подключается.
