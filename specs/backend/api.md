# Каталог HTTP API и контракт для фронтенда

Префикс всех путей в двух таблицах — `/api/v1`. Сокращение `O` обозначает `/organizations/{org}`. Идентификаторы объектов внутренние; внешний код S01 разрешается в контексте станка и источника. При различающихся источниках одинаковый внешний ID может обозначать разные данные. Автор, область прав и текущая организация проверяются сервером.

## Маршруты исходного контракта

| Метод | Путь | Право или контекст | Результат |
|---|---|---|---|
| `GET` | `/me` | `authenticated` | Текущая личность, членства и доступные организации |
| `GET` | `O/capabilities` | `membership` | Текущие разрешения и области для UI |
| `GET` | `O/overview` | `production.read` | Сводка разрешённых станков и неполнота |
| `GET` | `O/shifts` | `production.read` | Фильтры source/machine/date/status, курсор |
| `GET` | `O/shifts/{shift}/analysis` | `production.read` | Расчёт, полнота, основания и текущие решения |
| `GET` | `O/shifts/{shift}/cycles` | `evidence.read` | Циклы по времени завершения в `(start, end]`, параметры `cursor` и `limit`, в ответе `next_cursor` |
| `GET` | `O/shifts/{shift}/episodes` | `production.read` | Полные эпизоды, пересекающие выбранное окно, и методика обнаружения |
| `GET` | `O/events` | `production.read` | Очередь и фильтры статуса |
| `GET` | `O/events/{event}` | `evidence.read` | Свидетельства, оценка ИИ, решение и версии |
| `POST` | `O/events/{event}/assessments` | `ai.ask` | Поставить реальный анализ в worker; 202 с `assessment_id`, `job_id`, `links.event` и ссылкой на статус работы |
| `PUT` | `O/events/{event}/decision` | `decisions.confirm` | Категория, комментарий и expected_version |
| `POST` | `O/events/{event}/proposals` | `decisions.propose` | Предложение без окончательного статуса |
| `POST` | `O/notes` | `notes.create` | Наблюдение с контекстом и авторством |
| `POST` | `O/notes/{note}/revisions` | `notes.revise_own` | Новая версия своей заметки |
| `GET` | `O/sources` | `sources.metadata.read` | Доступные источники и метаданные |
| `GET` | `O/sources/{source}/records` | `sources.raw.read` | Исходные записи с фильтром и правами |
| `POST` | `O/imports/preview` | `sources.import` | Multipart CSV, черновик, проверка, checksum |
| `POST` | `O/imports/{batch}/commit` | `sources.import` | Атомарное принятие проверенного пакета |
| `POST` | `O/scenario-drafts` | `scenarios.create` | Описание и исходный контекст |
| `POST` | `O/scenario-drafts/{draft}/generate` | `scenarios.create` | Сформировать и проверить spec; 202 |
| `PATCH` | `O/scenario-drafts/{draft}` | `scenarios.create` | Уточнить свой черновик и revision |
| `POST` | `O/scenario-drafts/{draft}/publish` | `scenarios.create` | Неизменяемая версия после проверки |
| `POST` | `O/scenario-comparisons` | `scenarios.create` | Детерминированный расчёт с явными допущениями |
| `POST` | `O/scenarios/{scenario}/runs` | `runs.control_own` | Создать отдельный run/source и запустить |
| `GET` | `O/runs/{run}` | `scenarios.read` | Разрешённый текущий snapshot |
| `POST` | `O/runs/{run}/commands` | `runs.control_own` | Команда владельца прогона с revision |
| `GET` | `O/forecasts` | `scenarios.read` | Доступные сохранённые прогнозы |
| `GET` | `O/forecasts/{forecast}` | `scenarios.read` | Issued прогноз и созревшая evaluation |
| `POST` | `O/forecasts` | `scenarios.create` | Выпуск прогноза по допустимому cutoff; 202 |
| `POST` | `O/assistant/threads` | `ai.ask` | Диалог с исходным контекстом |
| `POST` | `O/assistant/threads/{thread}/messages` | `ai.ask` | Вопрос, вызовы разрешённых tools, ссылки; 202/stream |
| `GET` | `O/connections` | `connections.self.manage` | Только подключения текущего пользователя |
| `POST` | `O/connections/{connection}/verify` | `connections.self.manage` | Проверить собственное активное соединение |
| `POST` | `O/connections/{connection}/revoke` | `connections.self.manage` | Отозвать собственный grant |
| `GET` | `O/members` | `org.members.read` | Состав участников и назначений |
| `POST` | `O/invitations` | `org.members.invite` | Приглашение с назначаемыми разрешёнными ролями |
| `PUT` | `O/members/{member}/assignments` | `org.roles.basic/privileged` | Проверить уровень назначаемых ролей и revision |
| `POST` | `O/members/{member}/disable` | `org.members.disable` | С учётом ограничений владельца |
| `GET` | `O/stream` | `scoped read` | SSE только разрешённых сущностей |
| `GET` | `/help/articles` | `help.read/public-help` | Каталог и поиск статей |
| `POST` | `/demo/sessions` | `demo guest or demos.use` | Отдельная копия и токен учебной области |
| `GET` | `/demo/sessions/{session}` | `owned demo` | Прогресс и данные только своей копии |
| `POST` | `/demo/sessions/{session}/steps/{step}/complete` | `owned demo` | Проверка predicate, а не доверие UI |

Обозначение `org.roles.basic/privileged` означает выбор разрешения по каждой изменяемой роли. Значения `scoped read` и `owned demo` означают проверку конкретного ресурса с его областью. Поля запроса и основание ответа определены в спецификации модуля. Источник этой части каталога — [машиночитаемая карта](../../spec/contracts/api_routes.json).

## Дополнения для сквозного сценария

| Метод и путь | Условие | Назначение |
|---|---|---|
| `GET /auth/login, GET /auth/callback` | OIDC state/nonce/PKCE | Вход в личную сессию через провайдера. |
| `POST /auth/logout` | Активная локальная сессия + CSRF | Закрыть сессию. |
| `POST /invitations/accept` | Вход адресата и действующее приглашение | Погасить приглашение и получить членство. |
| `PATCH O/settings` | org.settings.write | Обновить настройки с expected_version. |
| `POST O/ownership/transfers` | org.ownership.manage | Атомарно передать владение активному участнику. |
| `PUT O/connections/policy` | connections.policy.manage | Изменить политику внешних клиентов с ревизией. |
| `PUT O/areas/{id}, PUT O/machines/{id}` | machines.catalog.manage | Создать или обновить каталог; для обновления нужна ревизия. |
| `GET O/audit/admin, GET O/audit/production` | audit.admin.read / audit.production.read | Раздельные выдачи, фильтр периода и keyset-курсор. |
| `GET O/jobs/{job}` | Владелец + текущее право операции и область | Получить статус и разрешённую ссылку на результат. |
| `GET O/search` | Разрешение каждого типа результата | Поиск по области, пагинация и счётчики после фильтрации. |
| `GET O/notifications, PUT O/notifications/{notification}/read` | Собственный получатель + область | Разрешённые уведомления и идемпотентная отметка прочтения. |
| `POST O/exports, GET O/exports/{export}/download` | production.export + права на типы данных | Создать выгрузку и забрать файл после повторной проверки. |
| `POST O/shifts/{shift}/quality-revisions` | quality.revise | Версионная поправка ОТК с областью наблюдения и основанием. |
| `POST O/machines/{machine}/baseline-versions` | baseline.version.create | Будущий норматив и дата действия. |
| `GET O/events/{event}/history` | audit.production.read + видимость события | Последовательность ревизий решения и авторы. |
| `GET O/assistant/threads/{id}/messages` | ai.ask + собственный thread и текущая область | Восстановить диалог по курсору. |
| `GET /help/articles/{slug}` | public-help либо help.read | Прочитать опубликованную версию статьи. |
| `POST /demo/sessions/{session}/exit` | Своя сессия | Закрыть обучение, вернуть доступный рабочий контекст. |
| `GET/POST/PUT /demo/sessions/{session}/workspace/…` | Своя демосессия, разрешённый тип действия, привязка источника | Явный учебный адаптер для чтения смены, свидетельств, решений и действий трёх туров. |

Учебный адаптер реализует ровно именованные операции тура: чтение `shifts/{id}/analysis`, `events/{id}`, запись `events/{id}/decision`, чтение `runs/{id}` и `forecasts/{id}`, создание `scenarios/{id}/runs` и команда `runs/{id}/commands`. Если тур использует живой прогноз, он открывает сохранённый прогноз, выпущенный worker на контрольной точке. Хост, организация и источник не выбираются клиентом через URL-параметр проксирования.

Для `POST …/imports/{batch}/commit` новый клиент передаёт `Idempotency-Key`. Действующий экран из `main` вызывает этот метод без заголовка. Для такого вызова сам `batch_id` обозначает единственное принятие и позволяет безопасно вернуть исходный отчёт после обрыва. Для нового предпросмотра с другим `batch_id` возвращается самостоятельный отчёт. Поля `batch_id`, `status` и `report` совместимы с существующим экраном, `replayed` добавляется к ответу. [Протокол фиксации](modules/production.md#конкурентный-commit-импорта)

Новые клиенты передают `Idempotency-Key` при запуске анализа и повторяют его после обрыва связи. Для существующего вызова `POST …/assessments` без заголовка во время перехода сервер принимает запрос и объединяет совпадающие активные операции одного инициатора. После завершения операции повтор без заголовка считается новым нажатием. Постоянную гарантию повтора даёт ключ клиента. [Правила приёма и выбора результата](modules/production.md#одновременные-запросы-и-смена-свидетельств)

Для совместимости с существующим экраном разбора `assessment.status` остаётся `running`, пока операция ожидает выполнения или выполняется. `GET /jobs/{job}` возвращает фактический статус операции. В S10 существующее поле `metrics.good` содержит наблюдаемые 2 757 годных с `quality_scope=observed_cycles_only`. Поля итогового OEE и выполнения задания равны `null`. [Фактические примеры из main](examples/main-s01-s10.json)

За пределами префикса расположены `/mcp`, сетевые адреса OAuth discovery, `/health/live`, `/health/ready` и закрытая точка метрик. Контрактные примеры для generated OpenAPI включают S01, S10, неизвестную величину с reason_code, ответ 202 с Location, 409 конфликта ревизий, 422 с координатой записи в CSV и версионный ответ на повтор PUT. Для полей времени и чисел используются одинаковые значения и единицы при чтении через HTTP и MCP. [Контракт транспорта и ошибок](jobs-interface.md) · [Операции MCP](modules/assistant-demo.md)
