# API и MCP

Контракты здесь предлагаются для реализации. Они не описывают уже поднятый сервер. Детали типов согласовать с frontend в одной схеме OpenAPI; машинная карта маршрутов находится в contracts/api_routes.json.

## Общие правила

API base `/api/v1`. Вход: cookie-сессия либо проверенный bearer; для браузерных записей — защита сессионного транспорта, для MCP — OAuth. Каждый запрос связывает организацию с активным членством и объектом, а не просто принимает id из URL. Идентификатор source обязателен там, где внешний код смены неоднозначен. UUID внутреннего объекта предпочтителен; внешние S01/TPA-01 разрешаются только внутри выбранного источника.

Ответ чтения включает context, as_of, data_quality, data и links; списки включают cursor/next_cursor и фильтрованные total, если он поддерживается. datetime ISO8601 с offset, durations в секундах, количества в штуках, ratios долями. Пустой массив не означает неизвестный коэффициент0; неизвестные числа null с reason_code.

Ошибка: `{ "error": { "code": "version_conflict", "message": "Запись изменилась. Обновите данные.", "details": {} }, "request_id": "..." }`. Статусы401/403/404/409/422 описаны в документе ролей. Ошибка проверки импорта указывает filename, row, field и code; содержимое строки раскрывается только уполномоченному.

Записи с эффектом поддерживают Idempotency-Key; изменение версионного объекта дополнительно expected_version. Повтор команды не удваивает события. Асинхронное действие возвращает202, job_id и ссылку проверки; успех в UI появляется по фактическому результату worker.

## Маршруты

| Метод | Путь после /api/v1 | Право | Назначение |
|---|---|---|---|
| GET | `/me` | `authenticated` | Текущая личность, членства и доступные организации |
| GET | `/organizations/{org}/capabilities` | `membership` | Текущие разрешения и области для UI |
| GET | `/organizations/{org}/overview` | `production.read` | Сводка разрешённых станков и неполнота |
| GET | `/organizations/{org}/shifts` | `production.read` | Фильтры source/machine/date/status, курсор |
| GET | `/organizations/{org}/shifts/{shift}/analysis` | `production.read` | Расчёт, полнота, основания и текущие решения |
| GET | `/organizations/{org}/shifts/{shift}/cycles` | `evidence.read` | Циклы, выбранный интервал и пагинация |
| GET | `/organizations/{org}/shifts/{shift}/episodes` | `production.read` | Эпизоды замедления с методикой обнаружения |
| GET | `/organizations/{org}/events` | `production.read` | Очередь и фильтры статуса |
| GET | `/organizations/{org}/events/{event}` | `evidence.read` | Свидетельства, оценка ИИ, решение и версии |
| POST | `/organizations/{org}/events/{event}/assessments` | `ai.ask` | Поставить реальный анализ в worker; 202 |
| PUT | `/organizations/{org}/events/{event}/decision` | `decisions.confirm` | Категория, комментарий и expected_version |
| POST | `/organizations/{org}/events/{event}/proposals` | `decisions.propose` | Предложение без окончательного статуса |
| POST | `/organizations/{org}/notes` | `notes.create` | Наблюдение с контекстом и авторством |
| POST | `/organizations/{org}/notes/{note}/revisions` | `notes.revise_own` | Новая версия своей заметки |
| GET | `/organizations/{org}/sources` | `sources.metadata.read` | Доступные источники и метаданные |
| GET | `/organizations/{org}/sources/{source}/records` | `sources.raw.read` | Исходные записи с фильтром и правами |
| POST | `/organizations/{org}/imports/preview` | `sources.import` | Multipart CSV, черновик, проверка, checksum |
| POST | `/organizations/{org}/imports/{batch}/commit` | `sources.import` | Атомарное принятие проверенного пакета |
| POST | `/organizations/{org}/scenario-drafts` | `scenarios.create` | Описание и исходный контекст |
| POST | `/organizations/{org}/scenario-drafts/{draft}/generate` | `scenarios.create` | Сформировать и проверить spec; 202 |
| PATCH | `/organizations/{org}/scenario-drafts/{draft}` | `scenarios.create` | Уточнить свой черновик и revision |
| POST | `/organizations/{org}/scenario-drafts/{draft}/publish` | `scenarios.create` | Неизменяемая версия после проверки |
| POST | `/organizations/{org}/scenario-comparisons` | `scenarios.create` | Детерминированный расчёт с явными допущениями |
| POST | `/organizations/{org}/scenarios/{scenario}/runs` | `runs.control_own` | Создать отдельный run/source и запустить |
| GET | `/organizations/{org}/runs/{run}` | `scenarios.read` | Разрешённый текущий snapshot |
| POST | `/organizations/{org}/runs/{run}/commands` | `runs.control_own` | Команда владельца прогона с revision |
| GET | `/organizations/{org}/forecasts` | `scenarios.read` | Доступные сохранённые прогнозы |
| GET | `/organizations/{org}/forecasts/{forecast}` | `scenarios.read` | Issued прогноз и созревшая evaluation |
| POST | `/organizations/{org}/forecasts` | `scenarios.create` | Выпуск прогноза по допустимому cutoff; 202 |
| POST | `/organizations/{org}/assistant/threads` | `ai.ask` | Диалог с исходным контекстом |
| POST | `/organizations/{org}/assistant/threads/{thread}/messages` | `ai.ask` | Вопрос, вызовы разрешённых tools, ссылки; 202/stream |
| GET | `/organizations/{org}/connections` | `connections.self.manage` | Только подключения текущего пользователя |
| POST | `/organizations/{org}/connections/{connection}/verify` | `connections.self.manage` | Проверить собственное активное соединение |
| POST | `/organizations/{org}/connections/{connection}/revoke` | `connections.self.manage` | Отозвать собственный grant |
| GET | `/organizations/{org}/members` | `org.members.read` | Состав участников и назначений |
| POST | `/organizations/{org}/invitations` | `org.members.invite` | Приглашение с назначаемыми разрешёнными ролями |
| PUT | `/organizations/{org}/members/{member}/assignments` | `org.roles.basic/privileged` | Проверить уровень назначаемых ролей и revision |
| POST | `/organizations/{org}/members/{member}/disable` | `org.members.disable` | С учётом ограничений владельца |
| GET | `/organizations/{org}/stream` | `scoped read` | SSE только разрешённых сущностей |
| GET | `/help/articles` | `help.read/public-help` | Каталог и поиск статей |
| POST | `/demo/sessions` | `demo guest or demos.use` | Отдельная копия и токен учебной области |
| GET | `/demo/sessions/{session}` | `owned demo` | Прогресс и данные только своей копии |
| POST | `/demo/sessions/{session}/steps/{step}/complete` | `owned demo` | Проверка predicate, а не доверие UI |

## Решение мастера

PUT decision принимает `category` из failure/changeover/material_wait/other, comment и expected_version. Автор берётся из сессии. Сервер проверяет Master в области станка, а не role, присланную браузером. Создаётся новая версия; старое предложение ИИ остаётся. Ответ содержит текущую decision, pending_count, confirmed category minutes и invariant totals. HTTP409 не затирает чужое изменение.

Минуты «На проверке» относятся к STOP без текущего подтверждённого решения; сумма категорий и неопределённого остатка равна STOP. Предварительный breakdown ИИ может показываться отдельно с подписью, но не смешивается с утверждёнными данными.

## Прогоны

Команды: pause, resume, next_shift, set_speed, advance_to. Speed enum1/60/600/5000. advance_to явно продвигает движок и доставляет факты; history view_at читает только уже доступную историю. Restart — отдельный новый run, не обнуление прежнего id. Конкурентная команда сверяет clock revision. После next_shift состояние paused, после конца сценария completed.

Прогнозы могут выпускаться фоновой задачей после контрольной точки; создание от имени пользователя проверяет право эксперимента. Forecast не принимает произвольный future cutoff; цель находится после issued_at, входные записи доступны до cutoff. Показанные на макетах числа не считаются ответом endpoint по умолчанию.

## MCP

Предлагаемый endpoint `/mcp` поддерживает согласованный актуальным клиентом транспорт; для удалённого подключения — HTTPS и OAuth 2.1 authorization code с PKCE/discovery. Использовать проверенную реализацию OAuth/OIDC, не копировать неподтверждённый протокол. Текущий официальный способ подключения перепроверяется при реализации по ссылкам в sources_and_decisions.md.

Токен проверяется по issuer, audience/resource, сроку и scope. Затем проверяются действующее членство, область и активность конкретного grant. Отозванный grant не продолжает читать только потому, что JWT ещё не истёк. Компания закреплена за контекстом grant. Смена роли обновляет доступ без переустановки клиента.

Первая версия всех tools read-only. Они не подтверждают категорию мастера и не запускают симуляцию. Вопрос о создании сценария может закончиться ссылкой на предзаполненную форму, где пользователь проверит условия. Описание read-only соответствует фактическому отсутствию бизнес-изменений, а не служит единственной защитой.

| Инструмент | Использование |
|---|---|
| `get_workspace_context` | Доступный контекст сотрудника |
| `get_production_summary` | Сводка за период |
| `list_shifts` | Найти смены |
| `get_shift_analysis` | Расчёт и полнота смены |
| `get_event_evidence` | Исходные записи и решение |
| `search_confirmed_cases` | Похожие подтверждённые случаи |
| `get_forecast_report` | Сохранённый прогноз и его проверка |

`get_workspace_context` отдаёт только доступные источники, станки, последние смены и идентификаторы доступных прогнозов/прогонов, capabilities и локальное время. Если данных нет, возвращает пустые наборы с объяснением. `search_confirmed_cases` ищет в своей компании и области; предложение ИИ без подтверждения не становится подтверждённым кейсом.

Каждый ответ содержит ссылки на реальные сущности через настроенный APP_BASE_URL, источник и временную отсечку. При симуляции инструменты видят ту же опубликованную историю, что UI; сырой журнал с будущими событиями не выдаётся. Входной as_of не расширяет доступ до будущего.

## Подключения

Пользователь устанавливает/добавляет клиент в поддерживаемом ChatGPT → проходит OAuth нашего сервиса → выбирает доступную организацию → разрешает чтение. Клиент хранит свои токены; наш сервис хранит грант и возможность отзыва. Ручной MCP setup и полный плагин со скиллом — разные пути подготовки, но одни данные и доступ.

Сервисная проверка может подтвердить здоровье endpoint, discovery и авторизованный запрос к Радуге. Она сама по себе не доказывает, что пользовательский ChatGPT установил скилл или умеет выполнить все сценарии. Полная проверка завершается пробным вопросом внутри клиента. До публикации/подготовки пакета кнопка «Плагин» не выдаёт несуществующую установку за готовую.

## Инструкции будущего скилла

1. Получить контекст разрешённого рабочего пространства. Не угадывать компанию и источник по имени в вопросе.
2. Найти нужную смену инструментом; зафиксировать as_of, полноту и единицы.
3. Для причин прочитать обе записи и отличать исходный текст, предположение ИИ, человеческое предложение и решение мастера.
4. Числа брать из прикладных инструментов. Не смешивать задание и теоретический максимум, разные изделия и исходный набор с симуляцией.
5. Для S10 объяснить неизвестность итога, не ставить нулевой OEE. Для замедления без свидетельств оставить причину неустановленной.
6. Ответить сжато: результат, основания, следующий обоснованный шаг и прямые ссылки. Синтетический пример, допущение и факт подписывать отдельно.
7. Запрос записи/утверждения направить в разрешённый экран; read-only клиент не сообщает о неисполненном изменении как об успешном.

Это инструкция для последующей упаковки в скилл, а не уже установленный скилл. Сам файл инструкции не предоставляет данные и права. Аналогичный порядок использует встроенный помощник.

## Модель по остановке

Системный промпт требует классификацию только по переданным сообщениям и заметкам, короткую причинную связь, указание противоречия и ссылки на переданные record_id. Не требовать уверенность в процентах. Выход проверяется contracts/assessment.schema.json; extra record_id, выдуманная категория или некорректный JSON дают ошибку/повтор анализа, а не молчаливую подстановку.

Сервис хранит model/provider, prompt_version, input_hash, output и status. Полный секретный ключ не хранится в оценке. Наличие адаптера без реального успешного вызова не закрывает30 баллов применения модели.
