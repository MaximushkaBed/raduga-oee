# Проверки проектных решений

Путь мастера S01 и неполная S10 проверяются в [приёмочном тесте](../../../backend/tests/test_master_journey.py). Конкурентная запись двух пакетов проверяется на PostgreSQL в [тестах импорта](../../../backend/tests/test_import_concurrency.py). [Снимок исходного HTTP-контракта](main-s01-s10.json)

## Конкурентный анализ остановки

`check_assessment_races.py` требует Python с psycopg 3 и DSN отдельного тестового PostgreSQL 16 в `RADUGA_AUDIT_DATABASE_URL`. Запуск из корня репозитория — `python specs/backend/examples/check_assessment_races.py`. Опыт создаёт случайную временную схему и удаляет её в конце. В ней моделируются один автор, одна остановка, два снимка входов и две отдельные доставки одной операции. [Инварианты и результаты](../modules/production.md#одновременные-запросы-и-смена-свидетельств)


## Решение мастера и повтор команды

`check_decision_races.py` сам поднимает отдельный кластер PostgreSQL в `/tmp` с приватным Unix-сокетом и без TCP, поэтому DSN не нужен. Требуются Linux, обычный пользователь, серверные бинарники рядом с `pg_config --bindir`, SQLAlchemy 2.0.58 и psycopg 3.2.10. Из корня репозитория:

```sh
uv run --no-project --with 'sqlalchemy==2.0.58' --with 'psycopg[binary]==3.2.10' python specs/backend/examples/check_decision_races.py
```

Ожидаемый вывод: `lock_wait_observed=true`, `stale_writer_current=1`, `retry_of_K1=1`, `changed_payload_rejected=true`, история `[[1, "failure"], [2, "changeover"]]`. [Сценарий и выводы](../modules/production.md#одновременные-запросы-и-смена-свидетельств)


## Трасса и безопасная ошибка в отдельном воркере Celery

`check_worker_tracing.py` поднимает свои PostgreSQL и Redis на приватных Unix-сокетах, публикует одно задание дважды и задачу с контролируемым отказом, затем запускает отдельный процесс `celery worker --pool=solo`. Нужны `redis-server`, `pg_config`, `initdb`, `pg_ctl` и Python 3.13; проверялось на PostgreSQL 16.15 и Redis 7.0.15. Зависимости ставятся во временный каталог:

```sh
experiment_dir=$(mktemp -d)
uv --cache-dir "$experiment_dir/cache" venv --python python3.13 "$experiment_dir/venv"
uv --cache-dir "$experiment_dir/cache" pip install --python "$experiment_dir/venv/bin/python" \
  'celery[redis]==5.6.2' 'kombu==5.6.2' 'redis==6.4.0' \
  'opentelemetry-sdk==1.39.1' 'opentelemetry-instrumentation-celery==0.60b1' 'psycopg[binary]==3.3.9'
"$experiment_dir/venv/bin/python" specs/backend/examples/check_worker_tracing.py
```

Ожидаемый вывод: `business_deliveries=2`, `business_results=1`, `controlled_failures=1`, `traces=1`, `producer_consumer_pairs=3`, `safe_exception_events=1`, `evidence_marker_disclosures=0`. [Что подтверждено и что остаётся для стенда](../operations/observability.md#журнал-и-трасса)
