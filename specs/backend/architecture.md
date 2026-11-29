# Модули, зависимости и данные

Рабочий код организован как модульный монолит. Текущие HTTP-маршруты, прикладные операции и каталог ORM описаны в [карте основного проекта](../../README.md#архитектура). Ниже приведён целевой состав сервисов, включая очереди и интеграции следующих этапов.

Один версионируемый Python-пакет обслуживает несколько процессов. HTTP API быстро читает смены и принимает команды. Диспетчер читает исходящие задания PostgreSQL и публикует их в Redis. Отдельные пулы Celery обслуживают интерактивный анализ и ход симуляции. Физически все три роли приложения используют один образ; число экземпляров определяется замером. Подтверждение мастера и чтение S01 остаются доступны при отказе брокера. Если PostgreSQL недоступен, команда приёма не получает успешного ответа.

```mermaid
flowchart LR
  User[Веб-клиент] --> API[FastAPI]
  Client[MCP-клиент] --> API
  API --> Modules[Прикладные операции]
  Modules --> DB[(PostgreSQL)]
  DB -->|outbox| Dispatcher[Диспетчер]
  Dispatcher --> Redis[(Redis)]
  Redis --> AI[worker-analysis]
  Redis --> SIM[worker-simulation]
  AI --> Modules
  AI --> LLM[Провайдер модели]
  SIM --> Modules
  DB -->|закрытые резервные копии и WAL| Repo[Хранилище вне хоста]
```

FastAPI + Pydantic дают общий OpenAPI-контракт с фронтом. SQLAlchemy 2.x Declarative выражает связи и ограничения; psycopg 3 обеспечивает драйвер PostgreSQL и пакетные операции; Alembic версионирует схему. Расчёты работают на типизированных значениях в Python. Решение выбрать Redis как отдельный брокер предполагает outbox, восстановление потерянной доставки и измерение накладных расходов. Короткие HTTP-обработчики объявляем обычными `def`: FastAPI исполняет их в пуле потоков, каждая операция получает собственную Session. Поток SSE обслуживает асинхронный адаптер, который берёт соединение БД только на чтение очередной порции и не держит его между событиями. [FastAPI](https://fastapi.tiangolo.com/features/) · [Модель исполнения FastAPI](https://fastapi.tiangolo.com/async/) · [SQLAlchemy Declarative](https://docs.sqlalchemy.org/en/20/orm/declarative_tables.html) · [Transactional outbox](https://docs.aws.amazon.com/prescriptive-guidance/latest/cloud-design-patterns/transactional-outbox.html) · [Транспорт Redis в Celery](https://docs.celeryq.dev/en/stable/getting-started/backends-and-brokers/redis.html). Доставка и сверка описаны в [контракте заданий](jobs-interface.md#очередь-и-фоновая-операция), замер накладных расходов — в [нагрузочном испытании](operations/observability.md#панели-пороги-и-реакции), альтернативы и условия перехода — в [плане развития](delivery.md#дальнейшее-развитие-и-основания-для-перехода).

## Целевое дерево реализации

Это структура для команды, а не инвентаризация текущего checkout.

```text
backend/
  pyproject.toml, uv.lock, alembic.ini, README.md
  app/
    cli.py                  # Собирает команды api, dispatch, worker, migrate, health
    main.py                 # Создание FastAPI, маршруты, middleware, жизненный цикл
    db/                     # DeclarativeBase, фабрика Session, реестр моделей
    accounts/                 # OIDC, сессии, организации, назначения и области
    equipment/                # Станки, участки, изделия, версии норматива
    ingestion/              # Манифест, parser по типу CSV, preview и commit
    shifts/                 # Наблюдения, качество, metrics.py, slowdowns.py, overview
    investigations/         # Свидетельства, заметки, предложения, оценки и решения
    simulation/             # Draft, validator, версия сценария, часы и publisher
    forecasting/            # Выбор истории, baseline, выпуск и оценка
    assistant/              # Диалоги, разрешённые tools и ссылки на свидетельства
    connections/            # Клиентские grants, проверка, отзыв, политика организации
    mcp/                    # HTTP-транспорт MCP и адаптеры семи инструментов
    help/                   # Статьи, поиск и каталог учебных сценариев
    demo/                   # Собственная копия, шаги, проверка и истечение сессии
    jobs/                   # Operation, outbox, dispatcher, Celery handlers и аренды
    activity/               # Scoped поиск, экспорт, уведомления и лента SSE
    integrations/           # Адаптеры провайдера модели и внешней идентификации
    observability/          # JSON-лог, метрики, trace context и редактирование полей
  migrations/versions/
  tests/
    unit/                   # Арифметика и предметные правила без сети и БД
    integration/            # Ограничения, миграции, конкуренция и транспорт
    acceptance/             # Публичный HTTP и отдельные процессы из релизного образа
  resources/                # Версии промптов, помощь и определения демо без секретов
```

Внутри модуля добавляем `routes.py` для транспорта, `schemas.py` для wire-типов, `models.py` для SQLAlchemy и файлы по операциям, когда у них появляется собственное поведение. Например, `investigations/decisions.py:confirm_decision` проверяет доступ, блокирует остановку, находит прежний ответ команды и добавляет ровно одну ревизию. Роут сериализует ответ. Предметная функция расчёта не импортирует HTTP, Celery, ORM или провайдера. Worker, MCP и HTTP входят через те же операции. Для внешнего клиента, времени и генератора допускаем явную передачу зависимости. Универсальный репозиторий поверх каждого вызова Session здесь не нужен. Все поясняющие комментарии, docstring предметных операций и описания полей БД пишем **по-русски**. У числового поля документируем единицы, у нетривиального решения — причину и проверяемый инвариант. [Пример читаемой команды и её теста](examples/check_decision_races.py)

## ER-схема производственного ядра

```mermaid
erDiagram
    ORGANIZATION ||--o{ MEMBERSHIP : includes
    ORGANIZATION ||--o{ DATA_SOURCE : owns
    MEMBERSHIP ||--o{ ROLE_ASSIGNMENT : grants
    ORGANIZATION ||--o{ AREA : owns
    AREA ||--o{ MACHINE : contains
    DATA_SOURCE ||--o{ IMPORT_BATCH : receives
    IMPORT_BATCH ||--|{ SOURCE_FILE : contains
    SOURCE_FILE ||--o{ RAW_RECORD : preserves
    DATA_SOURCE ||--o{ SHIFT : scopes
    MACHINE ||--o{ SHIFT : operates
    SHIFT ||--o{ STATE_INTERVAL : contains
    SHIFT ||--o{ CYCLE : contains
    SHIFT ||--o{ QUALITY_REVISION : measures
    STATE_INTERVAL ||--o| STOP_EVENT : defines
    STOP_EVENT ||--o{ EVENT_EVIDENCE : links
    EVIDENCE_REVISION ||--o{ EVENT_EVIDENCE : supports
    STOP_EVENT ||--o{ ASSESSMENT : assessed
    STOP_EVENT ||--o{ DECISION_REVISION : classified
    MEMBERSHIP ||--o{ DECISION_REVISION : authors
    OPERATION ||--o{ OUTBOX : dispatches
    OPERATION ||--o{ ATTEMPT : executes
```

| Владелец записи | Что сохраняет | Инвариант и ключ чтения |
|---|---|---|
| access/catalog | Членство, scope, станок, assignment, план и норматив | Одна пара org/user; каталог содержит снимки effective_from, смена ссылается на использованный снимок. |
| ingestion | Оригинальные байты, file_hash, версия парсера, логическая и физическая координаты | Принятый факт восстанавливается до исходной строки. Хеш файла не является бизнес-ключом цикла. Для первого стенда оригиналы лежат в PostgreSQL и входят в его копию. |
| shifts | Смена, интервалы, циклы, сводки качества | UNIQUE(org,source,machine,external_shift); UNIQUE(shift,cycle_no). Интервалы состояния одного станка/источника в одном срезе не пересекаются. |
| investigations | Связи версий свидетельств, assessment, предложение, решение | Составные FK включают org/source, UNIQUE(stop,revision); ключ повтора ограничен остановкой и автором. Оценка указывает на снимок входа, человек — на отдельную ревизию. |
| simulation/forecasting | Неизменяемая версия сценария, run, курсор, контрольная точка, forecast, evaluation | Собственный источник прогона, UNIQUE(run,logical_event_key); уникальность выпуска прогноза задаётся целью, срезом, методом и ключом операции. |
| jobs/activity | Операция, попытка, намерение доставки, опубликованные изменения | UNIQUE(operation,attempt_no), уникальный финальный результат операции, индекс готовых задач по состоянию/next_attempt_at. SSE читает подтверждённый порядок коммитов. |
| assistant/connections/help/demo | Тред, сообщения, grant, статья, учебная сессия | Ресурс принадлежит пользователю/организации или учебной сессии. Очистка демо не касается рабочих источников. |

**Границы транзакций.** Прикладная команда владеет своей Session; каждая конкурентная попытка получает отдельную Session. Решение мастера, новая история и квитанция повтора фиксируются совместно. Подготовка асинхронной команды и outbox — тоже. Сетевой вызов модели выполняется после закрытия транзакции. Смена состояния задания и публикация его бизнес-результата атомарны. Время событий — timezone-aware; в БД `timestamptz`, даты смены интерпретируются по timezone источника, обмен — ISO 8601 со смещением. Для CSV участника смещение +05:00.

**Доказываем физическую схему.** Сборка импортирует все модели в одну `Base.metadata`. Ревью миграции сверяет FK, именованные UNIQUE/CHECK, частичные индексы, комментарии, grants и политики RLS. В CI применяем миграции на чистую и предыдущую БД с данными, сравниваем metadata через Alembic и необходимые детали через Inspector/каталог PostgreSQL. Для критичного ограничения есть вставка, которую база обязана отвергнуть. Эксперту отдаём ERD, сгенерированную из мигрированной БД, и исходную модель по ссылке. Проверка бизнес-смысла остаётся в предметных тестах. Autogenerate и `alembic check` дают только кандидата: переименование выглядит как удаление и создание, часть CHECK не обнаруживается, поэтому критичные детали сверяем через Inspector. [Что обнаруживает autogenerate](https://alembic.sqlalchemy.org/en/latest/autogenerate.html#what-does-autogenerate-detect) · [alembic check](https://alembic.sqlalchemy.org/en/latest/autogenerate.html#running-alembic-check-to-test-for-new-upgrade-operations) · [SQLAlchemy Inspector](https://docs.sqlalchemy.org/en/20/core/reflection.html#sqlalchemy.engine.reflection.Inspector)


[Отдельная спецификация PostgreSQL](database/README.md) связывает реализованную физическую схему с тестами обновления заполненной базы и отката.

## Переиспользование при реализации

Перед новой функцией проверяем публичный интерфейс своего модуля, стандартную библиотеку и возможности уже выбранного пакета. REST и MCP вызывают одну операцию чтения смены. Воркер вызывает ту же функцию расчёта, что и синхронный сценарий. Версии библиотек фиксируем в lock-файле. Для заимствованного фрагмента проверяем лицензию и сохраняем требуемую атрибуцию.

| Задача | Что берём готовым | За что отвечает наш код |
|---|---|---|
| Импорт CSV с BOM, кавычками и многострочными заметками | Python `csv.DictReader`, `utf-8-sig`, `newline=""` | Координаты записи, схемы семи файлов и правила приёма смены |
| Валидация HTTP и результата модели | Pydantic, схемы FastAPI/OpenAPI | Права на конкретный объект, допустимые свидетельства и решения мастера |
| Таблицы и миграции | SQLAlchemy 2, ограничения PostgreSQL, Alembic | Ключи организации и источника, инварианты и проверяемые миграции |
| Доставка заданий и трассировка | Celery с транспортом Redis и интеграция OpenTelemetry для Celery | Транзакционная запись задания, восстановление пропущенной доставки, безопасный набор полей |
| WAL и восстановление | pgBackRest | Расписание, размещение внешней копии и проверка целевой точки на отдельном экземпляре |

Для конкурентной записи решения разобраны конкретные методы и тесты OpenStack Placement и Matrix Synapse. Их поведение воспроизведено на сокращённой модели версий; права и HTTP проверяются тестом приложения. [Протокол и результат](modules/production.md#одновременные-запросы-и-смена-свидетельств) · [Тест конкурентного поколения в Placement](https://github.com/openstack/placement/blob/180e7e4e2a198d24e290d90fba10f8be5dfa703c/placement/tests/functional/db/test_resource_provider.py#L785-L799) · [Возврат прежнего события по ключу транзакции в Synapse](https://github.com/element-hq/synapse/blob/850d8c6d748b304ea4f47874cac0fec3b3806a70/synapse/handlers/message.py#L1092-L1104)
