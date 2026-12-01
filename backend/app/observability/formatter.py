"""JSON-логи в stdout: одна строка — одно событие с устойчивым набором полей.

Модуль решает, что вообще может попасть в лог. Сообщения исключений не пишутся: текст ошибок
SQLAlchemy и драйвера БД (в том числе exc.orig) содержит сырой SQL с параметрами, а через них —
бизнес-данные. Вместо текста пишутся тип исключения и стек «файл:строка функция» без значений.
Поля структурных событий проходят белый список, поэтому случайный extra=... не вынесет в лог тело
запроса или запись из БД.
"""

from __future__ import annotations

import json
import logging
import os
import sys
import traceback
from contextvars import ContextVar
from datetime import UTC, datetime

# id текущего запроса; contextvars изолируют параллельные запросы (каждая задача asyncio и поток
# пула sync-эндпоинтов FastAPI получают свою копию контекста)
request_id_var: ContextVar[str | None] = ContextVar("request_id", default=None)

# единственные поля, которые структурное событие может добавить к базовым
EVENT_FIELDS = {
    "repair.transition": {"event_id", "revision", "version"},
    "http.request": {"method", "route", "status", "duration_ms"},
    "db.readiness_failed": {"error_code"},
    "db.integrity_conflict": {"error_type"},
    "forecast.evaluation_prepared": {"forecast_id", "revision", "status"},
    "forecast.reconcile_failed": set(),
    "tour.created": {"session_id", "tour"},
    "tour.fixture_failed": {"tour"},
    "tour.step_completed": {"session_id", "step", "tour"},
    "tour.purged": {"session_id"},
    "investigation.similar_stops": {"event_id", "count"},
    "decision.evidence_changed": {"event_id", "revision"},
    "decision.confirmed": {"event_id", "revision"},
    "proposal.created": {"event_id", "proposal_id"},
    "proposal.withdrawn": {"event_id", "proposal_id"},
    "stream.accepted": {"source_id", "accepted", "duplicate"},
    "stream.rejected": {"source_id", "size", "index", "error_code"},
    "import.previewed": {"batch_id", "source_id", "can_commit", "new_records"},
    "import.committed": {"batch_id", "source_id", "inserted", "replayed"},
    "import.rejected": {"batch_id", "error_code"},
    # объём выборки матрицы корреляций: сколько смен вошло и сколько исключено как неполные
    "analytics.correlations": {"source_id", "shifts_used", "shifts_excluded"},
    "shift.export": {"shift_id", "outcome"},
    "shift.plan_options": {"shift_id", "outcome"},
    "analytics.machine_history": {"source_id", "shifts"},
    "analytics.dashboard": {"source_id", "shifts"},
    "forecast.archive_checked": {"source_id", "shifts", "evaluated"},
    "forecast.outlook": {"source_id", "machines"},
    "analytics.report_docx": {"source_id", "outcome"},
    # пояснение ИИ на экране: вид, исход и код ошибки, без текста модели и данных смены
    "ai.explanation": {"kind", "outcome", "error_code", "checks", "duration_ms"},
    "simulation.conditions_generated": {"draft_id", "revision", "intent", "outcome", "error_code"},
    "simulation.created": {"run_id", "kind"},
    "simulation.command": {"run_id", "action", "status"},
    "simulation.transaction_failed": {"run_id"},
    "worker.step_failed": {"component"},
    "assessment.stream_queued": {"assessment_id", "event_id", "source_id"},
    "assessment.import_queued": {"assessment_id", "event_id"},
    "assessment.queued": {"assessment_id"},
    "assessment.reused": {"assessment_id"},
    "assessment.evaluated": {"case_id", "outcome", "duration_ms", "error_code"},
    "assessment.claimed": {"assessment_id", "attempt"},
    "assessment.internal_error": {"assessment_id", "attempt"},
    "assessment.interrupted": {"count"},
    # исполнители вне HTTP (ADR-0015): только служебные идентификаторы и счётчики, без данных смены
    "worker.started": {"component", "owner"},
    "worker.stopped": {"component", "owner"},
    "assessment.attempt": {"assessment_id", "attempt", "outcome", "status", "duration_ms", "error_code"},
    "simulation.tick_failed": {"run_id", "failures"},
    "simulation.run_failed": {"run_id"},
}

MAX_STACK_FRAMES = 15  # хвост стека: место ошибки, без простыни из фреймворка


class JsonFormatter(logging.Formatter):
    """Запись лога → однострочный JSON: ts (UTC), level, service, release, logger, event, request_id."""

    def __init__(self, service: str, release: str | None):
        super().__init__()
        self.service = service
        self.release = release

    def format(self, record: logging.LogRecord) -> str:
        out: dict = {
            "ts": datetime.fromtimestamp(record.created, UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z"),
            "level": record.levelname,
            "service": self.service,
            "release": self.release,
            "logger": record.name,
        }
        event = getattr(record, "event", None)
        if event in EVENT_FIELDS:
            out["event"] = event
            out.update({k: v for k, v in getattr(record, "fields", {}).items() if k in EVENT_FIELDS[event]})
        else:
            # HTTP-клиент и драйверы включают URL или параметры в свободный текст.
            # Для таких записей остаются уровень, источник и безопасная диагностика исключения.
            out["event"] = "log"
        rid = request_id_var.get()
        if rid:
            out["request_id"] = rid
        if record.exc_info and record.exc_info[1] is not None:
            exc = record.exc_info[1]
            out["error_type"] = type(exc).__qualname__
            out["stack"] = [f"{f.filename}:{f.lineno} {f.name}" for f in traceback.extract_tb(exc.__traceback__)][
                -MAX_STACK_FRAMES:
            ]
        return json.dumps(out, ensure_ascii=False, default=str)


def log_event(logger: logging.Logger, level: int, event: str, exc: BaseException | None = None, **fields) -> None:
    """Структурное событие с устойчивым именем; поля вне EVENT_FIELDS форматтер отбросит."""
    logger.log(level, event, extra={"event": event, "fields": fields}, exc_info=exc)


class _StdoutHandler(logging.StreamHandler):
    """Пишет в sys.stdout на момент записи, а не на момент настройки.

    Иначе подмена stdout (захват вывода pytest, перенаправление) оставит обработчику закрытый поток.
    """

    @property
    def stream(self):
        return sys.stdout

    @stream.setter
    def stream(self, _value):
        pass


def configure_logging(service: str, release: str | None) -> None:
    """Корневой логгер пишет JSON в stdout; логи uvicorn идут туда же, его сырой access-лог выключен.

    Вызывается при импорте приложения — uvicorn к этому моменту уже применил свой dictConfig,
    поэтому его обработчики можно заменить. Повторный вызов не дублирует обработчик.
    """
    root = logging.getLogger()
    for h in list(root.handlers):
        if isinstance(h.formatter, JsonFormatter):
            root.removeHandler(h)
    handler = _StdoutHandler()
    handler.setFormatter(JsonFormatter(service, release))
    root.addHandler(handler)
    root.setLevel(os.environ.get("LOG_LEVEL", "INFO"))
    # текстовый формат uvicorn напечатал бы трассировку вместе с сообщением исключения (сырой SQL)
    for name in ("uvicorn", "uvicorn.error"):
        lg = logging.getLogger(name)
        lg.handlers.clear()
        lg.propagate = True
    # access-лог uvicorn пишет путь с query; его заменяет событие http.request без сырых значений
    access = logging.getLogger("uvicorn.access")
    access.handlers.clear()
    access.propagate = False
    access.disabled = True
