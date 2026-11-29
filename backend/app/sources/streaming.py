"""Единый приём потока событий от станка: события приходят по одному в порядке возникновения.

Формат строк тот же, что в участнических CSV, и разбираются они той же функцией (parser.parse_row),
плюс три потоковых типа:
- state_change — станок перешёл в состояние (record_id, start, state); предыдущее состояние закрывается этим моментом;
- state_end — наблюдение закончилось без следующего перехода; до нового состояния останется пробел;
- shift_end — смена закончилась (end); закрывается последнее открытое состояние.

Онлайн конец состояния заранее неизвестен, поэтому состояние хранится открытым (end = NULL), а остановка
(StopEvent) создаётся только после того, как STOP закрылся. Каждое событие сохраняется в raw_records
с порядковым seq и available_at. Повтор с тем же ключом и содержимым не создаёт дубля; тот же ключ
с иным содержимым — конфликт (см. specs/backend/modules/production.md).

Вызывают эмулятор ТПА, генератор сценариев (через эмулятор) и HTTP-вход для внешних источников.
Модуль не делает commit, не двигает виртуальные часы и не проверяет права — это задача вызывающего.
"""

from __future__ import annotations

from datetime import datetime

from sqlalchemy import func, select, update
from sqlalchemy.orm import Session

from app.db.models.accounts import Organization
from app.db.models.equipment import Machine
from app.db.models.investigations import MasterNote
from app.db.models.shifts import (
    ControllerMessage,
    Cycle,
    PlannedBreak,
    QualitySummary,
    Shift,
    StateObservation,
    StopEvent,
)
from app.db.models.sources import DataSource, RawRecord
from app.db.types import utcnow
from app.shifts.intervals import contains_instant
from app.sources import parser

# Тип события → схема записи в raw_records (для типов из CSV совпадает со схемой файла).
STREAM_TYPES = {
    "shift": "shifts",
    "planned_break": "planned_breaks",
    "state_change": "state_changes",
    "state_end": "state_ends",
    "cycle": "cycles",
    "message": "messages",
    "note": "notes",
    "quality": "quality",
    "shift_end": "shift_end",
}
# Естественный ключ события — те же поля, что у строк CSV (parser.KEY_FIELDS).
KEYS = {
    "shift": ("machine_id", "shift_id"),
    "planned_break": ("machine_id", "shift_id", "start"),
    "state_change": ("machine_id", "shift_id", "record_id"),
    "state_end": ("machine_id", "shift_id", "record_id"),
    "cycle": ("machine_id", "shift_id", "cycle_no"),
    "message": ("machine_id", "shift_id", "record_id"),
    "note": ("machine_id", "shift_id", "record_id"),
    "quality": ("machine_id", "shift_id"),
    "shift_end": ("machine_id", "shift_id"),
}


class StreamError(Exception):
    """Событие отклонено: номер события в пачке, код ошибки и поле; пачка целиком не принимается."""

    def __init__(self, index: int, code: str, field: str | None = None):
        super().__init__(f"event {index}: {code}")
        self.index, self.code, self.field = index, code, field

    def as_dict(self):
        return {"event": self.index, "code": self.code, "field": self.field}


def _parse(etype: str, row: dict[str, str], index: int) -> dict:
    """Типизирует строку события; для типов из CSV — теми же проверками, что и импорт файла."""
    if any("\x00" in key or "\x00" in value for key, value in row.items()):
        raise StreamError(index, "nul_byte")
    an = parser.Analysis()
    parsed = parser.parse_row(STREAM_TYPES[etype], row, an, "stream", index)
    if parsed is None:
        error = an.errors[0]
        raise StreamError(index, error["code"], error["field"])
    return parsed


def _stop_event(db: Session, org_id: str, source_id: str, st: StateObservation):
    """Создаёт StopEvent для закрытого STOP: разбирать незаконченную остановку нечего."""
    if st.state == "STOP" and st.end is not None:
        db.add(
            StopEvent(
                organization_id=org_id,
                source_id=source_id,
                shift_id=st.shift_id,
                state_record_id=st.record_id,
                start=st.start,
                end=st.end,
            )
        )


def _close_open_state(
    db: Session,
    org_id: str,
    source_id: str,
    shift_id: str,
    at: datetime,
    index: int,
    *,
    field: str,
    record_id: str | None = None,
):
    """Закрывает последнее наблюдение; после явного закрытия разрешает пробел до следующего."""
    latest = db.scalar(
        select(StateObservation)
        .where(StateObservation.shift_id == shift_id)
        .order_by(StateObservation.start.desc())
        .limit(1)
    )
    if record_id is not None and (latest is None or latest.record_id != record_id or latest.end is not None):
        raise StreamError(index, "state_not_open", "record_id")
    if latest is None:
        return
    if latest.end is not None:
        if at < latest.end:
            raise StreamError(index, "state_out_of_order", field)
        return
    if at <= latest.start:
        raise StreamError(index, "state_out_of_order", field)
    latest.end = at
    db.flush()
    _stop_event(db, org_id, source_id, latest)


def ingest_events(
    db: Session,
    org: Organization,
    source: DataSource,
    events: list[dict],
    available_at: list[datetime] | None = None,
) -> dict:
    """Принимает пачку событий атомарно: при первой ошибке — StreamError, вызывающий откатывает транзакцию.

    events — словари {"type", "row"}; available_at[i] — момент, когда событие стало известно
    (эмулятор передаёт виртуальное время; без списка — момент приёма на сервере).
    Возвращает счётчики {"accepted", "duplicate"}. Commit делает вызывающий.
    """
    machines = {mc.external_id: mc for mc in db.scalars(select(Machine).where(Machine.organization_id == org.id))}
    seq = db.scalar(select(func.max(RawRecord.seq)).where(RawRecord.source_id == source.id)) or 0
    changed_shifts: set[str] = set()
    stats = {"accepted": 0, "duplicate": 0}
    now = utcnow()
    for i, ev in enumerate(events):
        etype, row = ev.get("type"), ev.get("row")
        if etype not in STREAM_TYPES or not isinstance(row, dict):
            raise StreamError(i, "unknown_event_type", "type")
        row = {k: str(v) for k, v in row.items()}  # payload хранится строками, как пришёл бы из CSV
        p = _parse(etype, row, i)
        if p["machine_id"] not in machines:
            raise StreamError(i, "unknown_machine", "machine_id")
        key = "|".join(row[f].strip() for f in KEYS[etype])
        if len(key) > 256:
            raise StreamError(i, "record_key_too_long")
        payload_hash = parser.sha256(parser.canonical_payload(row))
        prev = db.scalar(
            select(RawRecord).where(
                RawRecord.organization_id == org.id,
                RawRecord.source_id == source.id,
                RawRecord.schema == STREAM_TYPES[etype],
                RawRecord.record_key == key,
            )
        )
        if prev is not None:
            if prev.payload_hash != payload_hash:
                raise StreamError(i, "conflict_existing_key")
            stats["duplicate"] += 1
            continue

        shift_query = select(Shift).where(
            Shift.source_id == source.id,
            Shift.machine_id == machines[p["machine_id"]].id,
            Shift.external_id == p["shift_id"],
        )
        # Архив различает исходные строки «01» и «1», а у станка это один номер цикла.
        # Аналогично начало перерыва может быть записано с другим смещением UTC.
        if etype in {"cycle", "planned_break"}:
            same_fact = (
                select(Cycle.id).where(Cycle.shift_id == Shift.id, Cycle.cycle_no == p["cycle_no"])
                if etype == "cycle"
                else select(PlannedBreak.id).where(PlannedBreak.shift_id == Shift.id, PlannedBreak.start == p["start"])
            )
            found = db.execute(shift_query.add_columns(same_fact.exists())).one_or_none()
            if found and found[1]:
                raise StreamError(i, "conflict_existing_key")
            shift = found[0] if found else None
        else:
            shift = db.scalar(shift_query)
        if etype == "shift":
            # Смена уже есть в источнике, хотя её исходной записи нет: не перезаписываем молча.
            if shift is not None:
                raise StreamError(i, "conflict_existing_key")
            shift = Shift(
                organization_id=org.id,
                source_id=source.id,
                machine_id=machines[p["machine_id"]].id,
                external_id=p["shift_id"],
                product=p["product"],
                start=p["start"],
                end=p["end"],
                planned_seconds=p["planned_seconds"],
                ideal_cycle_s=p["ideal_cycle_s"],
                active_cavities=p["active_cavities"],
                target_good=p["target_good"],
            )
            db.add(shift)
            db.flush()
        elif shift is None:
            raise StreamError(i, "unknown_shift", "shift_id")
        elif field := parser.row_window_error(STREAM_TYPES[etype], p, shift.start, shift.end):
            raise StreamError(i, "outside_shift_window", field)
        elif etype == "planned_break":
            db.add(PlannedBreak(shift_id=shift.id, start=p["start"], end=p["end"]))
        elif etype == "state_change":
            # Переход ровно в момент конца смены не имеет длительности внутри неё — отклоняется.
            if not contains_instant(shift.start, shift.end, p["start"]):
                raise StreamError(i, "outside_shift_window", "start")
            # Повтор старого перехода уже распознан по исходному ключу. Новое состояние закрытую смену не открывает.
            closed_key = "|".join((p["machine_id"], p["shift_id"]))
            closed = db.scalar(
                select(RawRecord.id).where(
                    RawRecord.source_id == source.id,
                    RawRecord.schema == "shift_end",
                    RawRecord.record_key == closed_key,
                )
            )
            if closed:
                raise StreamError(i, "shift_closed", "shift_id")
            _close_open_state(db, org.id, source.id, shift.id, p["start"], i, field="start")
            db.add(
                StateObservation(
                    shift_id=shift.id, record_id=p["record_id"], start=p["start"], end=None, state=p["state"]
                )
            )
        elif etype == "cycle":
            db.add(
                Cycle(
                    shift_id=shift.id,
                    cycle_no=p["cycle_no"],
                    end=p["end"],
                    duration_s=p["duration_s"],
                    produced=p["produced"],
                )
            )
        elif etype == "message":
            db.add(ControllerMessage(shift_id=shift.id, record_id=p["record_id"], time=p["time"], message=p["message"]))
        elif etype == "note":
            db.add(
                MasterNote(
                    shift_id=shift.id,
                    record_id=p["record_id"],
                    start=p["start"],
                    end=p["end"],
                    comment=p["comment"],
                    origin="import",
                )
            )
        elif etype == "quality":
            db.add(QualitySummary(shift_id=shift.id, scope=p["scope"], produced=p["produced"], rejected=p["rejected"]))
        elif etype in {"state_end", "shift_end"}:
            if not shift.start < p["end"] <= shift.end:
                raise StreamError(i, "outside_shift_window", "end")
            _close_open_state(
                db,
                org.id,
                source.id,
                shift.id,
                p["end"],
                i,
                field="end",
                record_id=p.get("record_id") if etype == "state_end" else None,
            )

        # seq — сквозной порядок принятых событий источника; он же номер «строки» потока.
        seq += 1
        db.add(
            RawRecord(
                organization_id=org.id,
                source_id=source.id,
                batch_id=None,
                schema=STREAM_TYPES[etype],
                record_key=key,
                filename="stream",
                row_number=seq,
                payload=row,
                payload_hash=payload_hash,
                available_at=(available_at[i] if available_at else now),
                ingested_at=now,
                seq=seq,
            )
        )
        db.flush()
        stats["accepted"] += 1
        changed_shifts.add(shift.id)
    if changed_shifts:
        # Одна версия на принятую пачку каждой смены. Откат фактов откатывает и сигнал для графика.
        db.execute(
            update(Shift).where(Shift.id.in_(changed_shifts)).values(telemetry_revision=Shift.telemetry_revision + 1)
        )
    return stats
