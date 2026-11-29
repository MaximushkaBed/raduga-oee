"""Прикладной слой: всё, что маршруты делают с данными смены, событиями остановок, прогонами и прогнозами.

Маршруты смен, событий, прогонов и прогнозов в api.py (а в будущем помощник и MCP) вызывают функции
этого модуля и не повторяют их логику: одно правило предметной области реализовано в одном месте.
Участники и доступ — в members.py, сценарии — в scenarios.py. Арифметика показателей живёт в metrics.py,
здесь она не дублируется (docs/architecture/adr/0001-modular-monolith.md, 0004-deterministic-metrics-in-code.md).

Сквозные правила:
- доступ к объекту проверяется для его станка через OrgContext; чужая организация и объект вне области
  дают одинаковый 404, а не 403 — существование объекта не раскрывается
  (adr/0007-server-side-authorization-with-scopes.md);
- решения и заметки мастера не переписываются, а добавляются новой версией; устаревшая ожидаемая версия
  даёт 409 version_conflict (adr/0006-versioned-decisions-and-concurrency.md);
- для прогона эмулятора видна только история до его виртуальных часов (adr/0009-virtual-clock-no-future-leakage.md).

Что модуль намеренно НЕ делает:
- не считает A/P/Q/OEE, потери и минуты по причинам сам — только вызывает metrics;
- не меняет исходные записи (raw_records) и производные от них смены, состояния и циклы — это приём
  данных в ingestion.py и streaming.py (adr/0003-immutable-source-records.md); здесь пишутся только
  оценки ИИ, решения и заметки мастера;
- не обращается к модели напрямую — запрос и проверка ответа в ai.py (adr/0005-llm-as-advisor-with-validated-output.md);
- не двигает виртуальные часы и не выпускает прогнозы — это emulator.py и forecasting.py.

Единицы: длительности — секунды, количества — штуки, коэффициенты — доли 0..1. Время в ответах —
строка ISO 8601 в часовом поясе отображения (DISPLAY_TZ, по умолчанию Asia/Almaty, UTC+05:00).

Содержание:
   1. Общие помощники ................ CATEGORY_TITLES, iso, not_found
   2. Источники и смены .............. get_source, get_shift, source_clock, shift_input, shift_summary,
                                        list_shifts, shift_analysis, basis
   3. Свидетельства .................. interval_evidence, evidence_for, evidence_hash, assessment_input
   4. События остановок .............. shift_events, review_status, needs_attention, event_row,
                                        get_event, list_events, event_detail
   5. Оценка ИИ ...................... interrupt_stale_assessments, start_assessment, execute_assessment
   6. Решение мастера ................ save_decision, decision_response
   7. Прогоны эмулятора .............. get_run, run_machine, run_dict
   8. Эпизоды замедления и заметки ... episode_detail, create_note, revise_note
   9. Сводка руководителя ............ overview_summary
  10. Сценарии и прогнозы ............ forecast_dict, forecast_view, get_forecast, list_forecasts

Известный долг: модуль крупный и бросает HTTPException прямо из прикладного слоя. Разделение на
shifts / events / runs и доменные исключения описаны в docs/architecture/review.md (п. 15).
"""

from __future__ import annotations

import hashlib
from datetime import datetime, timedelta
from functools import lru_cache
from zoneinfo import ZoneInfo

from fastapi import HTTPException
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from . import ai, metrics
from . import models as m
from .auth import OrgContext
from .config import get_settings
from .db import session_factory, utcnow

# =====================================================================================================
# 1. Общие помощники
# =====================================================================================================

# Закрытый список категорий причины остановки (тот же, что ai.CATEGORIES) и подписи для интерфейса.
CATEGORY_TITLES = {
    "failure": "Поломка",
    "changeover": "Переналадка",
    "material_wait": "Ожидание сырья",
    "other": "Иное",
}


@lru_cache
def _tz() -> ZoneInfo:
    """Часовой пояс отображения (DISPLAY_TZ). В БД время хранится в UTC."""
    return ZoneInfo(get_settings().display_tz)


def iso(dt: datetime | None) -> str | None:
    """Момент времени в ISO 8601 в поясе отображения; None остаётся None (неизвестно, а не «0»)."""
    return dt.astimezone(_tz()).isoformat() if dt else None


def _local_date(dt: datetime) -> str:
    """Календарная дата момента в поясе отображения (ГГГГ-ММ-ДД): смена 08:00 местного — это местный день."""
    return dt.astimezone(_tz()).date().isoformat()


def not_found(what: str = "Объект не найден.") -> HTTPException:
    """Исключение 404 not_found для вызова через raise.

    Используется и для отсутствующего объекта, и для объекта чужой организации или вне области прав:
    ответ одинаковый, чтобы по нему нельзя было узнать о существовании объекта (ADR-0007).
    """
    return HTTPException(404, {"code": "not_found", "message": what})


def _action_permissions(ctx: OrgContext, machine_ext: str) -> dict:
    """Какие действия над остановками станка доступны пользователю — только для показа кнопок.

    Решение всё равно принимает сервер при самом действии (ctx.require в соответствующей функции).
    """
    return {
        "decide": ctx.can("decisions.confirm", machine_ext),
        "ask_ai": ctx.can("ai.ask", machine_ext),
        "raw_read": ctx.can("sources.raw.read", machine_ext),
    }


# =====================================================================================================
# 2. Источники и смены
# =====================================================================================================


def get_source(db: Session, ctx: OrgContext, slug: str) -> m.DataSource:
    """Источник данных организации по slug; чужой или несуществующий — 404.

    Сам источник — метаданные: доступ к содержимому проверяется дальше по станку каждой смены или записи.
    """
    src = db.scalar(select(m.DataSource).where(m.DataSource.organization_id == ctx.org.id, m.DataSource.slug == slug))
    if src is None:
        raise not_found("Источник не найден.")
    return src


def get_shift(db: Session, ctx: OrgContext, shift_id: str, permission: str = "production.read") -> m.Shift:
    """Смена по внутреннему id с проверкой права permission на её станок.

    Чужая организация, станок вне области и отсутствующая смена дают одинаковый 404 (ADR-0007).
    """
    shift = db.get(m.Shift, shift_id)
    if shift is None or shift.organization_id != ctx.org.id or not ctx.can(permission, shift.machine.external_id):
        raise not_found("Смена не найдена.")
    return shift


def latest_quality(db: Session, shift: m.Shift) -> m.QualitySummary | None:
    """Последняя версия сводки ОТК по смене; None — сводки ещё нет (итоговые показатели неизвестны)."""
    return db.scalar(
        select(m.QualitySummary)
        .where(m.QualitySummary.shift_id == shift.id)
        .order_by(m.QualitySummary.revision.desc())
        .limit(1)
    )


def source_clock(db: Session, source_id: str) -> datetime | None:
    """Граница доступной истории источника.

    Для источника прогона эмулятора — его виртуальные часы (всё позже ещё «не произошло», ADR-0009);
    для импортированного источника границы нет — None.
    """
    run = db.scalar(select(m.SimulationRun).where(m.SimulationRun.source_id == source_id))
    return run.virtual_now if run else None


def state_rows(states, horizon: datetime) -> list[dict]:
    """Интервалы состояний станка для графика.

    Состояние без конца (поток ещё идёт) рисуется до границы известного horizon и помечается open=True:
    будущее не домысливается.
    """
    return [
        {
            "record_id": st.record_id,
            "start": iso(st.start),
            "end": iso(st.end or max(horizon, st.start)),
            "state": st.state,
            "open": st.end is None,
        }
        for st in states
    ]


def shift_input(db: Session, shift: m.Shift, with_cycles: bool = True) -> metrics.ShiftIn:
    """Собирает из БД вход для metrics.compute: состояния, перерывы, последнюю сводку ОТК и циклы.

    with_cycles=False — без циклов, когда нужны только время по состояниям и OEE (сводка ОТК задаёт
    количества), например в ответе на решение мастера. as_of — граница истории источника (source_clock).
    """
    states = db.scalars(
        select(m.StateObservation).where(m.StateObservation.shift_id == shift.id).order_by(m.StateObservation.start)
    ).all()
    breaks = db.scalars(select(m.PlannedBreak).where(m.PlannedBreak.shift_id == shift.id)).all()
    quality = latest_quality(db, shift)
    cycles = []
    if with_cycles:
        cycles = [
            metrics.CycleIn(c.cycle_no, c.end, c.duration_s, c.produced)
            for c in db.scalars(select(m.Cycle).where(m.Cycle.shift_id == shift.id).order_by(m.Cycle.cycle_no))
        ]
    return metrics.ShiftIn(
        start=shift.start,
        end=shift.end,
        planned_seconds=shift.planned_seconds,
        ideal_cycle_s=shift.ideal_cycle_s,
        active_cavities=shift.active_cavities,
        target_good=shift.target_good,
        states=[metrics.StateIn(st.record_id, st.start, st.end, st.state) for st in states],
        breaks=[metrics.Interval(b.start, b.end) for b in breaks],
        quality=metrics.QualityIn(quality.scope, quality.produced, quality.rejected) if quality else None,
        cycles=cycles,
        as_of=source_clock(db, shift.source_id),
    )


def shift_summary(db: Session, shift: m.Shift, source: m.DataSource) -> dict:
    """Строка списка смен: годные (шт), выполнение задания и OEE (доли 0..1), секунды без связи, события на проверке.

    Для неполной смены итоговые показатели равны None, а причины — в incomplete_reasons.
    """
    calc = metrics.compute(shift_input(db, shift))
    return {
        "id": shift.id,
        "external_id": shift.external_id,
        "machine": shift.machine.external_id,
        "product": shift.product,
        "source": source.slug,
        "start": iso(shift.start),
        "end": iso(shift.end),
        "date": _local_date(shift.start),
        "complete": calc["complete"],
        "open": calc["open"],
        "incomplete_reasons": calc["incomplete_reasons"],
        "good": calc["good"],
        "target_good": shift.target_good,
        "fulfillment": calc["fulfillment"],
        "oee": calc["oee"],
        "no_signal_seconds": calc["no_signal_seconds"],
        "pending_events": pending_count(db, shift),
    }


def list_shifts(
    db: Session, ctx: OrgContext, source: m.DataSource, machine: str | None = None, until: datetime | None = None
) -> list[dict]:
    """Смены источника по станкам, на которые у пользователя есть production.read, в порядке начала.

    machine — необязательный фильтр по external_id станка; until — только смены, закончившиеся
    не позже этого момента (отсечка прогноза: экран 07 показывает именно те смены, что видел прогноз).
    Смены станков вне области молча пропускаются: список не раскрывает их существование.
    """
    allowed = ctx.machines_with("production.read")
    query = (
        select(m.Shift)
        .where(m.Shift.organization_id == ctx.org.id, m.Shift.source_id == source.id)
        .order_by(m.Shift.start, m.Shift.external_id)
    )
    if until is not None:
        query = query.where(m.Shift.end <= until)
    out = []
    for shift in db.scalars(query):
        machine_ext = shift.machine.external_id
        if machine_ext not in allowed or (machine and machine_ext != machine):
            continue
        out.append(shift_summary(db, shift, source))
    return out


def shift_analysis(db: Session, ctx: OrgContext, shift: m.Shift) -> dict:
    """Полный разбор смены (экран 01 «Обзор смены»): показатели, основания формулы, эпизоды замедления,
    состояния, циклы, события остановок и распределение простоя по причинам.

    Распределение простоя (секунды) строится по текущим решениям мастера; остановки без решения
    попадают в «на проверке», поэтому сумма всегда равна общему STOP (ADR-0006).
    Для идущей смены metrics.live — «живые» показатели за прошедшую часть.
    """
    inp = shift_input(db, shift)
    calc = metrics.compute(inp)
    episodes = metrics.slowdown_episodes(inp)
    source = db.get(m.DataSource, shift.source_id)
    events = [_without_datetimes(event_row(db, ev)) for ev in shift_events(db, shift)]
    by_category = metrics.category_minutes(
        [(row["duration_seconds"], row["decision"]["category"] if row["decision"] else None) for row in events]
    )
    return {
        "context": {
            "organization": ctx.org.slug,
            "source": source.slug,
            "source_title": source.title,
            "machine": shift.machine.external_id,
            "shift": shift.external_id,
            "shift_id": shift.id,
            "product": shift.product,
            "date": _local_date(shift.start),
            "start": iso(shift.start),
            "end": iso(shift.end),
            "timezone": get_settings().display_tz,
        },
        "as_of": iso(utcnow()),
        "status": "open" if inp.is_open else "completed",
        "metrics": {**calc, "live": _live_iso(calc["live"])},
        "basis": basis(calc),
        "episodes": [
            {
                **ep,
                "start": iso(ep["start"]),
                "end": iso(ep["end"]),
                "evidence_ids": interval_evidence_ids(db, shift, ep["start"], ep["end"]),
            }
            for ep in episodes
        ],
        "states": state_rows(inp.states, inp.horizon),
        "breaks": [{"start": iso(b.start), "end": iso(b.end)} for b in inp.breaks],
        "cycles": [
            {"no": c.cycle_no, "end": iso(c.end), "duration_s": c.duration_s, "produced": c.produced}
            for c in inp.cycles
        ],
        "events": events,
        "downtime_by_category_seconds": by_category,
        "permissions": _action_permissions(ctx, shift.machine.external_id),
    }


def _live_iso(live: dict | None) -> dict | None:
    """Переводит моменты времени в «живых» показателях идущей смены в ISO; None — смена закрыта."""
    if live is None:
        return None
    return {**live, "as_of": iso(live["as_of"]), "current_state_since": iso(live["current_state_since"])}


def basis(c: dict) -> dict | None:
    """Основания коэффициентов OEE: числитель и знаменатель каждой составляющей с единицами.

    Вход — результат metrics.compute. Нужен, чтобы раскрыть формулу на экране и проверить число вручную.
    Для неполной смены оснований нет (None): итоговый OEE неизвестен, а не равен нулю.
    """
    if not c["complete"]:
        return None
    ideal_per_unit = c["ideal_seconds_per_unit"]  # tизд = идеальный цикл / число гнёзд, секунды на штуку
    return {
        "availability": {
            "formula": "A = Tработы / Tплан",
            "numerator_seconds": c["run_seconds"],
            "denominator_seconds": c["planned_seconds"],
        },
        "performance": {
            "formula": "P = Произведено × tизд / Tработы",
            "produced_units": c["produced"],
            "ideal_seconds_per_unit": ideal_per_unit,
            "run_seconds": c["run_seconds"],
        },
        "quality": {"formula": "Q = Годные / Произведено", "good_units": c["good"], "produced_units": c["produced"]},
        "oee": {
            "formula": "OEE = A × P × Q = Годные × tизд / Tплан",
            "good_units": c["good"],
            "ideal_seconds_per_unit": ideal_per_unit,
            "planned_seconds": c["planned_seconds"],
        },
    }


# =====================================================================================================
# 3. Свидетельства: сообщения станка и записи мастера на интервале
# =====================================================================================================


def interval_evidence(
    db: Session, shift_id: str, start: datetime, end: datetime, viewer_id: str | None = None
) -> list[dict]:
    """Свидетельства, относящиеся к интервалу [start, end) смены.

    Берутся сообщения станка с временем внутри [start, end) и последние версии записей мастера,
    пересекающие интервал. Записи вне интервала не подставляются: именно интервал определяет,
    что относится к делу, и тот же набор уходит модели (ADR-0005).
    viewer_id — пользователь, для которого помечаются его собственные заметки (editable=True).
    """
    messages = db.scalars(
        select(m.ControllerMessage)
        .where(
            m.ControllerMessage.shift_id == shift_id, m.ControllerMessage.time >= start, m.ControllerMessage.time < end
        )
        .order_by(m.ControllerMessage.time)
    ).all()
    # Заметка версионируется (ADR-0006): в свидетельства идёт только её последняя версия.
    latest_rev = (
        select(m.MasterNote.record_id, func.max(m.MasterNote.revision).label("rev"))
        .where(m.MasterNote.shift_id == shift_id)
        .group_by(m.MasterNote.record_id)
        .subquery()
    )
    notes = db.scalars(
        select(m.MasterNote)
        .join(
            latest_rev, (m.MasterNote.record_id == latest_rev.c.record_id) & (m.MasterNote.revision == latest_rev.c.rev)
        )
        .where(m.MasterNote.shift_id == shift_id, m.MasterNote.start < end, m.MasterNote.end > start)
        .order_by(m.MasterNote.start)
    ).all()
    out = [
        {
            "record_id": msg.record_id,
            "kind": "controller_message",
            "schema": "messages",
            "origin": "import",
            "time": iso(msg.time),
            "text": msg.message,
        }
        for msg in messages
    ]
    for note in notes:
        author = db.get(m.User, note.author_user_id) if note.author_user_id else None
        out.append(
            {
                "record_id": note.record_id,
                "kind": "master_note",
                "schema": "notes",
                "origin": note.origin,
                "note_id": note.id,
                "start": iso(note.start),
                "end": iso(note.end),
                "text": note.comment,
                "revision": note.revision,
                "author": author.display_name if author else None,
                # у импортированной записи момент загрузки — не время наблюдения, поэтому не показываем
                "created_at": iso(note.created_at) if note.origin == "user" else None,
                "editable": bool(viewer_id and note.author_user_id == viewer_id),
            }
        )
    return out


def interval_evidence_ids(db: Session, shift: m.Shift, start: datetime, end: datetime) -> list[str]:
    """Только record_id свидетельств интервала — для ссылок из эпизода замедления."""
    return [rec["record_id"] for rec in interval_evidence(db, shift.id, start, end)]


def evidence_for(db: Session, event: m.StopEvent, viewer_id: str | None = None) -> list[dict]:
    """Свидетельства на интервале остановки (см. interval_evidence)."""
    return interval_evidence(db, event.shift_id, event.start, event.end, viewer_id)


def evidence_hash(db: Session, event: m.StopEvent) -> str:
    """Отпечаток набора свидетельств остановки (SHA-256 по record_id, версии и тексту).

    Сохраняется в решении мастера. Если позже появилась новая заметка или версия заметки, отпечаток
    меняется и событие возвращается на пересмотр, а вердикт не переписывается (review.md, п. 5).
    """
    recs = [(rec["record_id"], rec.get("revision", 0), rec["text"]) for rec in evidence_for(db, event)]
    return hashlib.sha256(repr(sorted(recs)).encode()).hexdigest()


def assessment_input(db: Session, event: m.StopEvent) -> ai.AssessmentInput:
    """Вход модели для остановки: интервал и связанные записи с их record_id (ADR-0005).

    Передаются только поля, нужные для вывода (без авторов и служебных пометок). По хешу этого входа
    оценка ИИ потом считается устаревшей, если свидетельства изменились.
    """
    shift = event.shift
    stop = {
        "event_record_id": event.state_record_id,
        "machine": shift.machine.external_id,
        "shift": shift.external_id,
        "product": shift.product,
        "start": iso(event.start),
        "end": iso(event.end),
        "duration_minutes": (event.end - event.start).total_seconds() / 60,
    }
    model_fields = ("record_id", "kind", "time", "start", "end", "text")
    records = [{k: v for k, v in rec.items() if k in model_fields} for rec in evidence_for(db, event)]
    return ai.AssessmentInput(stop=stop, records=records)


# =====================================================================================================
# 4. События остановок: статус разбора, строка списка, карточка события
# =====================================================================================================


def shift_events(db: Session, shift: m.Shift) -> list[m.StopEvent]:
    """Закрытые остановки смены в порядке начала (открытая остановка событием ещё не стала, ADR-0008)."""
    return list(db.scalars(select(m.StopEvent).where(m.StopEvent.shift_id == shift.id).order_by(m.StopEvent.start)))


def current_decision(db: Session, event: m.StopEvent) -> m.MasterDecision | None:
    """Действующее решение мастера — версия с наибольшим revision; None — решения нет."""
    return db.scalar(
        select(m.MasterDecision)
        .where(m.MasterDecision.event_id == event.id)
        .order_by(m.MasterDecision.revision.desc())
        .limit(1)
    )


def latest_assessment(db: Session, event: m.StopEvent) -> m.CauseAssessment | None:
    """Последняя по времени запуска оценка ИИ (в том числе ещё идущая или с ошибкой)."""
    return db.scalar(
        select(m.CauseAssessment)
        .where(m.CauseAssessment.event_id == event.id)
        .order_by(m.CauseAssessment.created_at.desc())
        .limit(1)
    )


def review_status(
    decision: m.MasterDecision | None, assessment: m.CauseAssessment | None, current_evidence: str | None = None
) -> str:
    """Статус разбора события для очереди мастера.

    - confirmed — есть решение, свидетельства с тех пор не менялись;
    - needs_review — есть решение, но появились новые свидетельства (current_evidence — текущий evidence_hash);
    - needs_clarification — решения нет, а ИИ нашёл противоречие в записях;
    - pending — решения нет.
    """
    if decision is not None:
        # Новое свидетельство после решения не переписывает вердикт, но возвращает событие на пересмотр.
        if decision.evidence_hash and current_evidence and decision.evidence_hash != current_evidence:
            return "needs_review"
        return "confirmed"
    if assessment is not None and assessment.status == "needs_clarification":
        return "needs_clarification"
    return "pending"


def needs_attention(db: Session, e: m.StopEvent) -> bool:
    """Событие ждёт мастера: решения нет или после решения появились новые свидетельства.

    Решения, сохранённые до появления evidence_hash (поле пустое), считаются окончательными.
    """
    decision = current_decision(db, e)
    return decision is None or (decision.evidence_hash is not None and decision.evidence_hash != evidence_hash(db, e))


def pending_count(db: Session, shift: m.Shift) -> int:
    """Сколько остановок смены ждут мастера (см. needs_attention)."""
    return sum(1 for ev in shift_events(db, shift) if needs_attention(db, ev))


def assessment_dict(db: Session, a: m.CauseAssessment | None, event: m.StopEvent) -> dict | None:
    """Оценка ИИ для ответа API: вывод модели, происхождение (провайдер, модели, версия промпта) и ошибка.

    stale=True — свидетельства изменились после анализа: оценка остаётся в истории, но мастер видит,
    что она сделана по другому набору записей (ADR-0005).
    """
    if a is None:
        return None
    finished_ok = a.status not in ("running", "error")
    return {
        "id": a.id,
        "status": a.status,
        "category": a.category,
        "category_title": CATEGORY_TITLES.get(a.category) if a.category else None,
        "explanation": a.explanation,
        "evidence_ids": a.evidence_ids,
        "conflict": a.conflict,
        "provider": a.provider,
        "model": a.model,
        "served_model": a.served_model,
        "prompt_version": a.prompt_version,
        "error": {"code": a.error_code, "message": a.error_message} if a.status == "error" else None,
        "created_at": iso(a.created_at),
        "finished_at": iso(a.finished_at),
        "stale": finished_ok and a.input_hash != assessment_input(db, event).input_hash(),
    }


def decision_dict(d: m.MasterDecision | None) -> dict | None:
    """Версия решения мастера для ответа API; based_on_assessment_id — оценка ИИ, которую мастер видел."""
    if d is None:
        return None
    return {
        "id": d.id,
        "revision": d.revision,
        "category": d.category,
        "category_title": CATEGORY_TITLES[d.category],
        "comment": d.comment,
        "author": d.author.display_name,
        "created_at": iso(d.created_at),
        "based_on_assessment_id": d.based_on_assessment_id,
    }


def event_row(db: Session, e: m.StopEvent) -> dict:
    """Строка события остановки: интервал, длительность (секунды), статус разбора, оценка ИИ и решение.

    Содержит служебные start_dt / end_dt (datetime) для расчётов внутри модуля; перед отдачей
    наружу они удаляются (_without_datetimes).
    """
    decision = current_decision(db, e)
    assessment = latest_assessment(db, e)
    # отпечаток свидетельств нужен только для сравнения с решением, без решения его не считаем
    current_evidence = evidence_hash(db, e) if decision is not None else None
    return {
        "id": e.id,
        "record_id": e.state_record_id,
        "shift_id": e.shift_id,
        "shift": e.shift.external_id,
        "machine": e.shift.machine.external_id,
        "start": iso(e.start),
        "end": iso(e.end),
        "start_dt": e.start,
        "end_dt": e.end,
        "duration_seconds": (e.end - e.start).total_seconds(),
        "review_status": review_status(decision, assessment, current_evidence),
        "assessment": assessment_dict(db, assessment, e),
        "decision": decision_dict(decision),
    }


def _without_datetimes(row: dict) -> dict:
    """Убирает из строки event_row служебные datetime-поля, которые не сериализуются в ответ."""
    row.pop("start_dt")
    row.pop("end_dt")
    return row


def get_event(db: Session, ctx: OrgContext, event_id: str, permission: str = "evidence.read") -> m.StopEvent:
    """Событие остановки с проверкой права permission на станок смены.

    Чужая организация, станок вне области и отсутствующее событие — одинаковый 404 (ADR-0007).
    Маршруты действий запрашивают production.read, а право на само действие проверяет сервисная
    функция: так «видно, но нельзя» даёт 403, а «не видно» — 404.
    """
    event = db.get(m.StopEvent, event_id)
    if event is None or event.organization_id != ctx.org.id or not ctx.can(permission, event.shift.machine.external_id):
        raise not_found("Событие не найдено.")
    return event


def list_events(
    db: Session, ctx: OrgContext, source: m.DataSource, shift_id: str | None, status: str | None
) -> list[dict]:
    """Очередь остановок источника по доступным станкам (production.read), в порядке начала.

    status — фильтр по review_status; all или None — без фильтра. Фильтр pending включает и
    needs_review: событие, вернувшееся на пересмотр, снова стоит в очереди «На проверке».
    """
    allowed = ctx.machines_with("production.read")
    query = select(m.StopEvent).where(m.StopEvent.organization_id == ctx.org.id, m.StopEvent.source_id == source.id)
    if shift_id:
        query = query.where(m.StopEvent.shift_id == shift_id)
    out = []
    for event in db.scalars(query.order_by(m.StopEvent.start)):
        if event.shift.machine.external_id not in allowed:
            continue
        row = _without_datetimes(event_row(db, event))
        row_status = row["review_status"]
        if status and status != "all":
            matches = row_status == status or (status == "pending" and row_status == "needs_review")
            if not matches:
                continue
        out.append(row)
    return out


def event_detail(db: Session, ctx: OrgContext, e: m.StopEvent) -> dict:
    """Карточка остановки (экран 03): свидетельства, состояния смены, история решений и оценок ИИ.

    version — текущая версия решения (0 — решения нет); её клиент присылает как expected_version
    при сохранении (ADR-0006). Состояния показываются только до границы известного источника.
    """
    row = _without_datetimes(event_row(db, e))
    history = db.scalars(
        select(m.MasterDecision).where(m.MasterDecision.event_id == e.id).order_by(m.MasterDecision.revision)
    ).all()
    assessments = db.scalars(
        select(m.CauseAssessment).where(m.CauseAssessment.event_id == e.id).order_by(m.CauseAssessment.created_at)
    ).all()
    states = db.scalars(
        select(m.StateObservation).where(m.StateObservation.shift_id == e.shift_id).order_by(m.StateObservation.start)
    ).all()
    return {
        **row,
        "source": db.get(m.DataSource, e.source_id).slug,
        "product": e.shift.product,
        "evidence": evidence_for(db, e, ctx.user.id),
        "states": state_rows(states, source_clock(db, e.source_id) or e.shift.end),
        "decision_history": [decision_dict(d) for d in history],
        "assessment_history": [assessment_dict(db, a, e) for a in assessments],
        "version": history[-1].revision if history else 0,
        "permissions": _action_permissions(ctx, e.shift.machine.external_id),
    }


# =====================================================================================================
# 5. Оценка ИИ (ADR-0005): запуск, фоновое выполнение, аренда зависших
# =====================================================================================================

# Аренда фонового анализа: дольше этого запись в статусе running считается потерянной
# (процесс перезапущен или вызов модели завис), см. review.md, п. 3.
ASSESSMENT_LEASE = timedelta(minutes=5)


def interrupt_stale_assessments(db: Session, older_than: timedelta | None = ASSESSMENT_LEASE) -> int:
    """Помечает ошибкой interrupted оценки, зависшие в статусе running; возвращает их число.

    Анализ выполняется в фоне процесса API и теряется при перезапуске. Без этой отметки запись вечно
    оставалась бы running, а повторный запуск возвращал бы её же. older_than=None — все running
    (вызывается при старте сервера: анализы прошлого процесса уже не продолжатся).
    """
    query = select(m.CauseAssessment).where(m.CauseAssessment.status == "running")
    if older_than is not None:
        query = query.where(m.CauseAssessment.created_at < utcnow() - older_than)
    interrupted = 0
    for a in db.scalars(query):
        a.status = "error"
        a.error_code = "interrupted"
        a.error_message = "Анализ прерван (перезапуск сервера или превышено время ожидания). Запустите повторно."
        a.finished_at = utcnow()
        interrupted += 1
    if interrupted:
        db.commit()
    return interrupted


def start_assessment(db: Session, ctx: OrgContext, e: m.StopEvent) -> m.CauseAssessment:
    """Создаёт запись оценки в статусе running; сам вызов модели — execute_assessment в фоне.

    Требует ai.ask на станок (иначе 403). Если по событию уже идёт анализ, возвращается он же:
    повторное нажатие не порождает второй платный вызов. В записи фиксируются провайдер, модель,
    версия промпта, хеш входа и список переданных record_id.
    """
    ctx.require("ai.ask", e.shift.machine.external_id)
    interrupt_stale_assessments(db)
    running = db.scalar(
        select(m.CauseAssessment).where(m.CauseAssessment.event_id == e.id, m.CauseAssessment.status == "running")
    )
    if running is not None:
        return running
    inp = assessment_input(db, e)
    provider, model = ai.provider_info()
    assessment = m.CauseAssessment(
        event_id=e.id,
        status="running",
        provider=provider,
        model=model,
        prompt_version=ai.PROMPT_VERSION,
        input_hash=inp.input_hash(),
        input_record_ids=[rec["record_id"] for rec in inp.records],
        created_by=ctx.user.id,
    )
    db.add(assessment)
    db.commit()
    return assessment


def execute_assessment(assessment_id: str) -> None:
    """Выполняет анализ в фоне (BackgroundTasks) и сохраняет результат или ошибку в ту же запись.

    Работает в собственной сессии БД: сессия запроса к этому моменту уже закрыта. Ответ модели
    проходит проверку по контракту в ai.run_assessment; любой сбой даёт статус error с кодом,
    а не «тихую» подстановку категории.
    """
    db = session_factory()()
    try:
        assessment = db.get(m.CauseAssessment, assessment_id)
        if assessment is None or assessment.status != "running":
            return  # уже помечена прерванной или выполнена — повторно не вызываем модель
        event = db.get(m.StopEvent, assessment.event_id)
        inp = assessment_input(db, event)
        if inp.input_hash() != assessment.input_hash:
            # Свидетельства изменились между запросом и выполнением: фиксируем то, что реально ушло в модель.
            assessment.input_hash = inp.input_hash()
            assessment.input_record_ids = [rec["record_id"] for rec in inp.records]
        try:
            res = ai.run_assessment(inp)
            assessment.status = res.status
            assessment.category = res.category
            assessment.explanation = res.explanation
            assessment.evidence_ids = res.evidence_ids
            assessment.conflict = res.conflict
            assessment.raw_output = res.raw_output
            assessment.served_model = res.served_model
            assessment.request_id = res.request_id
        except ai.AssessmentError as err:
            assessment.status = "error"
            assessment.error_code = err.code
            assessment.error_message = err.message
            assessment.raw_output = err.raw_output
            assessment.request_id = err.request_id
        except Exception as err:  # noqa: BLE001 - любая иная ошибка фиксируется как ошибка анализа
            assessment.status = "error"
            assessment.error_code = "internal_error"
            assessment.error_message = f"Внутренняя ошибка анализа: {type(err).__name__}"
        assessment.finished_at = utcnow()
        db.commit()
    finally:
        db.close()


# =====================================================================================================
# 6. Решение мастера (ADR-0006): версии, оптимистическая блокировка, идемпотентность
# =====================================================================================================


def _version_conflict(message: str, details: dict | None = None) -> HTTPException:
    """409 version_conflict: запись изменилась после того, как клиент её прочитал."""
    body = {"code": "version_conflict", "message": message}
    if details is not None:
        body["details"] = details
    return HTTPException(409, body)


def save_decision(
    db: Session,
    ctx: OrgContext,
    e: m.StopEvent,
    category: str,
    comment: str | None,
    expected_version: int,
    idempotency_key: str | None,
) -> dict:
    """Сохраняет решение мастера о причине остановки новой версией и возвращает пересчитанные итоги.

    Правила:
    - нужно decisions.confirm на станок, иначе 403 (событие при этом видно);
    - category — из закрытого списка, иначе 422 invalid_category;
    - повтор с тем же Idempotency-Key от того же автора возвращает прежний результат (replayed=True)
      без второй версии;
    - expected_version должен совпадать с текущей версией (0 — решения нет), иначе 409 version_conflict;
      уникальность (событие, revision) в БД страхует от гонки между проверкой и вставкой;
    - решение запоминает отпечаток свидетельств и оценку ИИ, на которую мастер мог опереться
      (только завершённую без ошибки).
    Общий простой и OEE от решения не зависят — это видно в invariants ответа.
    """
    ctx.require("decisions.confirm", e.shift.machine.external_id)
    if category not in CATEGORY_TITLES:
        raise HTTPException(422, {"code": "invalid_category", "message": "Неизвестная категория причины."})
    if idempotency_key:
        prev = db.scalar(
            select(m.MasterDecision).where(
                m.MasterDecision.event_id == e.id,
                m.MasterDecision.author_user_id == ctx.user.id,
                m.MasterDecision.idempotency_key == idempotency_key,
            )
        )
        if prev is not None:
            return decision_response(db, ctx, e, replayed=True)
    current = current_decision(db, e)
    version = current.revision if current else 0
    if expected_version != version:
        raise _version_conflict("Запись изменилась. Обновите данные.", {"current_version": version})
    assessment = latest_assessment(db, e)
    usable_assessment = assessment if assessment and assessment.status not in ("running", "error") else None
    db.add(
        m.MasterDecision(
            event_id=e.id,
            revision=version + 1,
            category=category,
            comment=(comment or "").strip() or None,
            based_on_assessment_id=usable_assessment.id if usable_assessment else None,
            evidence_hash=evidence_hash(db, e),
            author_user_id=ctx.user.id,
            idempotency_key=idempotency_key,
        )
    )
    try:
        db.commit()
    except IntegrityError:
        # Параллельное сохранение успело вставить ту же версию: для клиента это тот же конфликт.
        db.rollback()
        raise _version_conflict("Запись изменилась. Обновите данные.") from None
    return decision_response(db, ctx, e)


def decision_response(db: Session, ctx: OrgContext, e: m.StopEvent, replayed: bool = False) -> dict:
    """Ответ на сохранение решения: действующее решение, очередь смены и распределение простоя.

    downtime_by_category_seconds — секунды по причинам; «подтверждённые + на проверке» = общий STOP.
    invariants — общий простой (секунды) и OEE (доля 0..1) смены: по ним видно, что смена причины
    перераспределяет минуты, но не меняет итоги (ADR-0006).
    """
    shift = e.shift
    calc = metrics.compute(shift_input(db, shift, with_cycles=False))
    events = shift_events(db, shift)
    stops = []
    for ev in events:
        decision = current_decision(db, ev)
        stops.append(((ev.end - ev.start).total_seconds(), decision.category if decision else None))
    return {
        "decision": decision_dict(current_decision(db, e)),
        "replayed": replayed,
        "pending_count": sum(1 for ev in events if needs_attention(db, ev)),
        "downtime_by_category_seconds": metrics.category_minutes(stops),
        "invariants": {"stop_seconds": calc["stop_seconds"], "oee": calc["oee"]},
    }


# =====================================================================================================
# 7. Прогоны эмулятора (ADR-0009): доступ, карточка прогона, лента событий
# =====================================================================================================

# Подписи типов строк в ленте событий прогона.
FEED_TITLES = {
    "shifts": "Смена открыта, задание получено",
    "planned_breaks": "График перерыва",
    "state_changes": "Состояние станка",
    "messages": "Сообщение станка",
    "notes": "Запись мастера",
    "quality": "Сводка ОТК за смену",
    "shift_end": "Смена закрыта",
}
STATE_RU = {"RUN": "работа", "STOP": "остановка", "BREAK": "перерыв", "NO_SIGNAL": "нет связи"}

# Сколько последних строк (кроме циклов) показывать в ленте прогона.
FEED_LIMIT = 40

# Показатели, по которым воспроизведение S01 сверяется с исходной сменой (ADR-0008).
REPLAY_COMPARISON_KEYS = (
    "produced",
    "rejected",
    "good",
    "run_seconds",
    "stop_seconds",
    "availability",
    "performance",
    "quality",
    "oee",
    "shortfall",
)


def _feed_text(r: m.RawRecord) -> str:
    """Короткое описание строки потока для ленты прогона."""
    p = r.payload
    if r.schema == "shifts":
        return f"{p['product']}, задание {p['target_good']} годных, цикл {p['ideal_cycle_s']} с × {p['active_cavities']} гнезда"
    if r.schema == "state_changes":
        return f"→ {STATE_RU.get(p['state'], p['state'])} ({p['record_id']})"
    if r.schema == "messages":
        return p["message"]
    if r.schema == "notes":
        return p["comment"]
    if r.schema == "quality":
        return f"произведено {p['produced']}, брак {p['rejected']}"
    if r.schema == "planned_breaks":
        # ЧЧ:ММ из ISO-строки как она пришла (местное время источника), без пересчёта пояса
        return f"{p['start'][11:16]}–{p['end'][11:16]}"
    return ""


def get_run(db: Session, ctx: OrgContext, run_id: str) -> m.SimulationRun:
    """Прогон эмулятора с проверкой scenarios.read на его станок.

    Чужой, отсутствующий и недоступный по области прогон дают одинаковый 404 (ADR-0007).
    """
    run = db.get(m.SimulationRun, run_id)
    if run is None or run.organization_id != ctx.org.id:
        raise not_found("Прогон не найден.")
    if not ctx.can("scenarios.read", run_machine(db, run)):
        raise not_found("Прогон не найден.")
    return run


def run_machine(db: Session, run: m.SimulationRun) -> str:
    """external_id станка прогона: из условий сценария или из смены-шаблона воспроизведения."""
    if run.kind == "scenario":
        return db.get(m.ScenarioVersion, run.scenario_version_id).spec["machine_id"]
    return db.get(m.Shift, run.template_shift_id).machine.external_id


def run_dict(db: Session, ctx: OrgContext, run: m.SimulationRun, with_feed: bool = True) -> dict:
    """Карточка прогона: статус, скорость, виртуальные часы и прогресс (доля 0..1), владелец.

    with_feed=True добавляет счётчики принятых строк по схемам, последние строки ленты, последний цикл и,
    для завершённого воспроизведения, сверку итогов с исходной сменой (identical=True — совпали все показатели).
    can_control — управлять прогоном может только его владелец с правом runs.control_own.
    """
    # Импорт внутри функции: прикладной слой не тянет движок эмулятора при собственном импорте.
    # Связи services ↔ emulator / forecasting / generator разбираются в плане рефакторинга (review.md, п. 15).
    from .emulator import SPEEDS

    tpl = db.get(m.Shift, run.template_shift_id) if run.template_shift_id else None
    src = db.get(m.DataSource, run.source_id)
    replay_shift = db.scalar(select(m.Shift).where(m.Shift.source_id == src.id).order_by(m.Shift.start.desc()).limit(1))
    total_seconds = (run.virtual_end - run.virtual_start).total_seconds()
    elapsed_seconds = (run.virtual_now - run.virtual_start).total_seconds()
    machine = run_machine(db, run)
    out = {
        "id": run.id,
        "status": run.status,
        "speed": run.speed,
        "speeds": list(SPEEDS),
        "engine_version": run.engine_version,
        "virtual_start": iso(run.virtual_start),
        "virtual_end": iso(run.virtual_end),
        "virtual_now": iso(run.virtual_now),
        "progress": elapsed_seconds / total_seconds if total_seconds else 1.0,
        "events_delivered": run.cursor,
        "events_total": run.events_total,
        "source": {"slug": src.slug, "title": src.title},
        "kind": run.kind,
        "machine": machine,
        "template": {
            "shift_id": tpl.id,
            "shift": tpl.external_id,
            "machine": tpl.machine.external_id,
            "source": db.get(m.DataSource, tpl.source_id).slug,
        }
        if tpl
        else None,
        "scenario": _scenario_info(db, run) if run.kind == "scenario" else None,
        "replay_shift_id": replay_shift.id if replay_shift else None,
        "owner": db.get(m.User, run.created_by).display_name,
        "can_control": run.created_by == ctx.user.id and ctx.can("runs.control_own", machine),
        "created_at": iso(run.created_at),
        "finished_at": iso(run.finished_at),
        "error": run.error,
    }
    if with_feed:
        counts = dict(
            db.execute(
                select(m.RawRecord.schema, func.count())
                .where(m.RawRecord.source_id == src.id)
                .group_by(m.RawRecord.schema)
            ).all()
        )
        # Циклов тысячи — в ленте они заслонили бы редкие события; последний цикл отдаётся отдельно.
        rows = db.scalars(
            select(m.RawRecord)
            .where(m.RawRecord.source_id == src.id, m.RawRecord.schema != "cycles")
            .order_by(m.RawRecord.seq.desc())
            .limit(FEED_LIMIT)
        ).all()
        last_cycle = db.scalar(
            select(m.RawRecord)
            .where(m.RawRecord.source_id == src.id, m.RawRecord.schema == "cycles")
            .order_by(m.RawRecord.seq.desc())
            .limit(1)
        )
        out["counts"] = counts
        out["feed"] = [
            {
                "seq": rec.seq,
                "type": rec.schema,
                "title": FEED_TITLES.get(rec.schema, rec.schema),
                "text": _feed_text(rec),
                "available_at": iso(rec.available_at),
                "record_id": rec.payload.get("record_id"),
            }
            for rec in rows
        ]
        out["last_cycle"] = (
            {
                "no": int(last_cycle.payload["cycle_no"]),
                "end": last_cycle.payload["end"],
                "duration_s": float(last_cycle.payload["duration_s"]),
                "produced": int(last_cycle.payload["produced"]),
            }
            if last_cycle
            else None
        )
        if run.kind == "replay" and run.status == "completed" and replay_shift is not None:
            replay_calc = metrics.compute(shift_input(db, replay_shift))
            template_calc = metrics.compute(shift_input(db, tpl))
            out["comparison"] = {
                "keys": {k: {"replay": replay_calc[k], "template": template_calc[k]} for k in REPLAY_COMPARISON_KEYS},
                "stop_events": {
                    "replay": len(shift_events(db, replay_shift)),
                    "template": len(shift_events(db, tpl)),
                },
                "identical": all(replay_calc[k] == template_calc[k] for k in REPLAY_COMPARISON_KEYS),
            }
    return out


# =====================================================================================================
# 8. Эпизоды замедления и заметки мастера (экран 04)
# =====================================================================================================

# Окрестность эпизода на графике: столько времени до и после эпизода (в пределах смены и известной истории).
EPISODE_WINDOW_PAD = timedelta(minutes=10)


def episode_detail(db: Session, ctx: OrgContext, shift: m.Shift, index: int) -> dict:
    """Карточка эпизода замедления: циклы эпизода, окрестность для графика и свидетельства на интервале.

    index — номер эпизода в смене с 1; несуществующий — 404. Эпизод — серия подряд идущих циклов
    дольше идеального более чем на metrics.SLOW_THRESHOLD (доля); правило показывается в method.
    """
    inp = shift_input(db, shift)
    episodes = metrics.slowdown_episodes(inp)
    ep = next((x for x in episodes if x["index"] == index), None)
    if ep is None:
        raise not_found("Эпизод замедления не найден.")
    cycles = [c for c in inp.cycles if ep["first_cycle_no"] <= c.cycle_no <= ep["last_cycle_no"]]
    source = db.get(m.DataSource, shift.source_id)
    machine_ext = shift.machine.external_id
    window_start = max(ep["start"] - EPISODE_WINDOW_PAD, shift.start)
    window_end = min(ep["end"] + EPISODE_WINDOW_PAD, inp.horizon)
    threshold_pct = int(metrics.SLOW_THRESHOLD * 100)
    return {
        "context": {
            "shift_id": shift.id,
            "shift": shift.external_id,
            "machine": machine_ext,
            "product": shift.product,
            "active_cavities": shift.active_cavities,
            "ideal_cycle_s": shift.ideal_cycle_s,
            "date": _local_date(shift.start),
            "source": source.slug,
            "source_title": source.title,
            "shift_start": iso(shift.start),
            "shift_end": iso(shift.end),
        },
        "episode": {**ep, "start": iso(ep["start"]), "end": iso(ep["end"])},
        "total": len(episodes),
        "prev": index - 1 if index > 1 else None,
        "next": index + 1 if index < len(episodes) else None,
        "method": f"Циклы подряд дольше идеального ({shift.ideal_cycle_s:g} с) более чем на {threshold_pct}%; разрыв в циклах завершает эпизод.",
        "cycles": [
            {"no": c.cycle_no, "end": iso(c.end), "duration_s": c.duration_s, "produced": c.produced} for c in cycles
        ],
        "window": {"start": iso(window_start), "end": iso(window_end)},
        # в окно попадают циклы, целиком лежащие внутри него (начало цикла = конец − длительность)
        "window_cycles": [
            {"no": c.cycle_no, "end": iso(c.end), "duration_s": c.duration_s, "produced": c.produced}
            for c in inp.cycles
            if window_start <= c.end - timedelta(seconds=c.duration_s) and c.end <= window_end
        ],
        "evidence": interval_evidence(db, shift.id, ep["start"], ep["end"], ctx.user.id),
        "permissions": {
            "notes_create": ctx.can("notes.create", machine_ext),
            "raw_read": ctx.can("sources.raw.read", machine_ext),
        },
    }


def _note_bounds(shift: m.Shift, start: datetime, end: datetime):
    """Проверяет интервал наблюдения: время со смещением и start < end внутри окна смены, иначе 422."""
    if start.tzinfo is None or end.tzinfo is None:
        # время без смещения неоднозначно: сервер не угадывает пояс пользователя
        raise HTTPException(
            422, {"code": "invalid_datetime", "message": "Время наблюдения должно быть со смещением (+05:00)."}
        )
    if not (shift.start <= start < end <= shift.end):
        raise HTTPException(
            422,
            {
                "code": "outside_shift_window",
                "message": "Интервал наблюдения должен лежать внутри смены, начало раньше конца.",
            },
        )


def _note_text(comment: str) -> str:
    """Текст наблюдения без крайних пробелов; пустой — 422 required."""
    text = comment.strip()
    if not text:
        raise HTTPException(422, {"code": "required", "message": "Опишите наблюдение."})
    return text


def create_note(db: Session, ctx: OrgContext, shift: m.Shift, start: datetime, end: datetime, comment: str) -> dict:
    """Добавляет наблюдение мастера к смене (версия 1) и возвращает его note_id, record_id и revision.

    Требует notes.create на станок (иначе 403). record_id вида «<смена>-U<n>» отличает записи
    пользователей от импортированных. Исходные записи не меняются; наблюдение, пересекающее
    остановку, становится её свидетельством и может вернуть событие на пересмотр.
    """
    ctx.require("notes.create", shift.machine.external_id)
    _note_bounds(shift, start, end)
    text = _note_text(comment)
    used = (
        db.scalar(
            select(func.count(func.distinct(m.MasterNote.record_id))).where(
                m.MasterNote.shift_id == shift.id, m.MasterNote.origin == "user"
            )
        )
        or 0
    )
    note = m.MasterNote(
        shift_id=shift.id,
        record_id=f"{shift.external_id}-U{used + 1}",
        revision=1,
        start=start,
        end=end,
        comment=text,
        origin="user",
        author_user_id=ctx.user.id,
    )
    db.add(note)
    db.commit()
    return {"note_id": note.id, "record_id": note.record_id, "revision": 1}


def revise_note(
    db: Session,
    ctx: OrgContext,
    note_id: str,
    comment: str,
    start: datetime | None,
    end: datetime | None,
    expected_revision: int,
) -> dict:
    """Изменяет свою заметку новой версией; прежняя остаётся в истории, решения мастера не переписываются.

    Правила: заметка не видна (чужая организация, вне области evidence.read) — 404; заметка чужая или
    импортированная — 403; нет notes.revise_own — 403; expected_revision не равен последней версии —
    409 version_conflict. start / end не заданы — берутся из исходной версии.
    """
    note = db.get(m.MasterNote, note_id)
    shift = db.get(m.Shift, note.shift_id) if note else None
    if note is None or shift.organization_id != ctx.org.id or not ctx.can("evidence.read", shift.machine.external_id):
        raise not_found("Заметка не найдена.")
    if note.origin != "user" or note.author_user_id != ctx.user.id:
        raise HTTPException(403, {"code": "forbidden", "message": "Изменить можно только свою заметку."})
    ctx.require("notes.revise_own", shift.machine.external_id)
    latest = db.scalar(
        select(func.max(m.MasterNote.revision)).where(
            m.MasterNote.shift_id == shift.id, m.MasterNote.record_id == note.record_id
        )
    )
    if expected_revision != latest:
        raise _version_conflict("Заметка изменилась. Обновите данные.", {"current_revision": latest})
    start, end = start or note.start, end or note.end
    _note_bounds(shift, start, end)
    new = m.MasterNote(
        shift_id=shift.id,
        record_id=note.record_id,
        revision=latest + 1,
        start=start,
        end=end,
        comment=_note_text(comment),
        origin="user",
        author_user_id=ctx.user.id,
    )
    db.add(new)
    try:
        db.commit()
    except IntegrityError:
        # уникальность (смена, record_id, revision) поймала параллельную правку той же заметки
        db.rollback()
        raise _version_conflict("Заметка изменилась. Обновите данные.") from None
    return {"note_id": new.id, "record_id": new.record_id, "revision": new.revision}


# =====================================================================================================
# 9. Сводка руководителя (экран 16)
# =====================================================================================================

SECONDS_PER_MINUTE = 60


def overview_summary(db: Session, ctx: OrgContext, source: m.DataSource, day: str | None) -> dict:
    """Сводка разрешённых станков за день (ГГГГ-ММ-ДД в поясе отображения; None — последний день с данными).

    Детали разных изделий не суммируются, OEE не усредняется: общие числа — только сопоставимые
    (количество станков и смен, смены ниже задания по полным данным, суммарные машинные секунды простоя).
    Неполные смены показываются отдельно и не считаются «ниже задания» — неизвестное не выдаётся за плохое.
    Дата без смен — 404 no_shifts_for_date со списком доступных дат.
    """
    allowed = ctx.machines_with("production.read")
    all_shifts = [
        shift
        for shift in db.scalars(
            select(m.Shift)
            .where(m.Shift.organization_id == ctx.org.id, m.Shift.source_id == source.id)
            .order_by(m.Shift.start)
        )
        if shift.machine.external_id in allowed
    ]
    dates = sorted({_local_date(shift.start) for shift in all_shifts})
    if day is None:
        day = dates[-1] if dates else None
    elif day not in dates and dates:
        raise HTTPException(
            404,
            {"code": "no_shifts_for_date", "message": "За эту дату нет доступных смен.", "details": {"dates": dates}},
        )
    shifts = [shift for shift in all_shifts if _local_date(shift.start) == day]

    rows = []
    for shift in shifts:
        inp = shift_input(db, shift)
        calc = metrics.compute(inp)
        events = shift_events(db, shift)
        pending = [ev for ev in events if needs_attention(db, ev)]
        episodes = metrics.slowdown_episodes(inp)
        rows.append(
            {
                "shift_id": shift.id,
                "shift": shift.external_id,
                "machine": shift.machine.external_id,
                "product": shift.product,
                "complete": calc["complete"],
                "open": calc["open"],
                "incomplete_reasons": calc["incomplete_reasons"],
                "good": calc["good"],
                "target_good": shift.target_good,
                "fulfillment": calc["fulfillment"],
                "shortfall": calc["shortfall"],
                "oee": calc["oee"],
                "stop_seconds": calc["stop_seconds"],
                "no_signal_seconds": calc["no_signal_seconds"],
                "stops": len(events),
                "pending_events": len(pending),
                "slowdown_episodes": len(episodes),
                "slowdown_units": calc["losses"]["slowdown_units"] if calc["losses"] else None,
            }
        )
    rows.sort(key=lambda r: (r["machine"], r["shift"]))

    below = [r for r in rows if r["complete"] and r["shortfall"] and r["shortfall"] > 0]
    incomplete = [r for r in rows if not r["complete"]]
    attention = []
    # Из смен ниже задания в «Требует внимания» выносится одна — с наименьшим выполнением.
    worst = min(below, key=lambda r: r["fulfillment"], default=None)
    if worst:
        parts = []
        if worst["stops"]:
            parts.append("остановки")
        if worst["slowdown_episodes"]:
            parts.append("замедления")
        attention.append(
            {
                "kind": "below_target",
                "machine": worst["machine"],
                "shift": worst["shift"],
                "shift_id": worst["shift_id"],
                "title": f"{worst['machine']}: ниже выполнение задания",
                "text": f"Проверьте {' и '.join(parts)}." if parts else "Проверьте смену.",
            }
        )
    for r in incomplete:
        if r["open"]:
            text = "Смена ещё идёт: итог появится после закрытия."
        elif r["no_signal_seconds"]:
            no_signal_min = round(r["no_signal_seconds"] / SECONDS_PER_MINUTE)
            text = f"Нет связи {no_signal_min} мин — итоговый OEE и выполнение задания неизвестны."
        else:
            text = "Сводка качества неполная — итоговые показатели неизвестны."
        attention.append(
            {
                "kind": "incomplete",
                "machine": r["machine"],
                "shift": r["shift"],
                "shift_id": r["shift_id"],
                "title": f"{r['machine']}: неполные данные",
                "text": text,
            }
        )

    pending_total = sum(r["pending_events"] for r in rows)
    first_pending = next((r["shift_id"] for r in rows if r["pending_events"]), None)
    return {
        "context": {
            "organization": ctx.org.slug,
            "source": source.slug,
            "source_title": source.title,
            "date": day,
            "dates": dates,
            "view": "machines",
        },
        "as_of": iso(utcnow()),
        "totals": {
            "machines": len({r["machine"] for r in rows}),
            "shifts": len(rows),
            "below_target": len(below),
            "incomplete": len(incomplete),
            # машинные секунды простоя складываются корректно; детали разных изделий — нет
            "downtime_machine_seconds": sum(r["stop_seconds"] for r in rows),
            "products": sorted({r["product"] for r in rows}),
        },
        "machines": rows,
        "attention": attention,
        "pending_events": {"count": pending_total, "first_shift_id": first_pending},
        "all_shifts": [
            {
                "shift_id": shift.id,
                "shift": shift.external_id,
                "machine": shift.machine.external_id,
                "date": _local_date(shift.start),
                "product": shift.product,
            }
            for shift in all_shifts
        ],
        "permissions": {"decide": ctx.can_any("decisions.confirm")},
    }


# =====================================================================================================
# 10. Сценарии и прогнозы (экраны 06, 07; ADR-0010, ADR-0011)
# =====================================================================================================


def _scenario_info(db: Session, run: m.SimulationRun) -> dict:
    """Условия и ход прогона по сценарию: версия условий, seed, сколько дней прошло, ближайшая смена.

    Расписание пересчитывается генератором из тех же условий и даты начала — оно детерминировано (ADR-0010).
    """
    from . import generator  # импорт внутри функции — по той же причине, что и emulator в run_dict

    ver = db.get(m.ScenarioVersion, run.scenario_version_id)
    plans = generator.schedule(ver.spec, run.start_date)
    done = sum(1 for p in plans if p.end <= run.virtual_now)
    current = next((p for p in plans if p.end > run.virtual_now), None)
    return {
        "version_id": ver.id,
        "draft_id": ver.draft_id,
        "version": ver.version,
        "name": ver.spec["name"],
        "spec": ver.spec,
        "description": ver.description,
        "effects_origin": ver.effects_origin,
        "seed": run.seed,
        "start_date": run.start_date,
        "generator_version": generator.GENERATOR_VERSION,
        "days_total": len(plans),
        "days_done": done,
        "day_now": min(done + 1, len(plans)),
        "next_shift": {"shift": current.shift_id, "start": iso(current.start), "end": iso(current.end)}
        if current
        else None,
    }


def _evaluation_dict(ev: m.ForecastEvaluation | None) -> dict | None:
    """Проверка прогноза по факту: evaluated (с ошибкой в штуках) или deferred (факт неполон); None — ещё рано."""
    if ev is None:
        return None
    return {
        "status": ev.status,
        "actual_good": ev.actual_good,
        "abs_error": ev.abs_error,
        "in_range": ev.in_range,
        "reason": ev.reason,
        "evaluated_at": iso(ev.evaluated_at),
    }


def forecast_dict(db: Session, f: m.Forecast) -> dict:
    """Выпущенный прогноз годных (штуки) с диапазоном, основаниями и результатом проверки.

    Прогноз неизменен после выпуска; проверка хранится отдельно (ADR-0011).
    """
    evaluation = db.scalar(select(m.ForecastEvaluation).where(m.ForecastEvaluation.forecast_id == f.id))
    target_shift = db.scalar(
        select(m.Shift)
        .join(m.SimulationRun, m.SimulationRun.source_id == m.Shift.source_id)
        .where(m.SimulationRun.id == f.run_id, m.Shift.external_id == f.target_shift)
    )
    return {
        "id": f.id,
        "run_id": f.run_id,
        "issued_at": iso(f.issued_at),
        "cutoff": iso(f.cutoff),
        "target_shift": f.target_shift,
        "target_start": iso(f.target_start),
        "target_end": iso(f.target_end),
        "target_good": f.target_good,
        # ссылка на результат целевой смены — только после её проверки, чтобы не подталкивать к будущему
        "target_shift_id": target_shift.id if target_shift is not None and evaluation is not None else None,
        "model_version": f.model_version,
        "predicted_good": f.predicted_good,
        "range_low": f.range_low,
        "range_high": f.range_high,
        "n_observations": f.n_observations,
        "basis": f.basis,
        "evaluation": _evaluation_dict(evaluation),
    }


def forecast_view(db: Session, ctx: OrgContext, run: m.SimulationRun) -> dict:
    """Экран прогноза прогона: наблюдения до текущих виртуальных часов, выпущенные прогнозы и факторы.

    Ничего позже часов прогона не показывается (ADR-0009). current — последний ещё не проверенный прогноз;
    mean_abs_error — средняя абсолютная ошибка (штуки) по проверенным; history_needed — сколько полных
    смен не хватает до первого прогноза.
    """
    # Локальный импорт: forecasting сам импортирует services.shift_input, импорт на уровне модуля
    # с обеих сторон замкнул бы цикл.
    from . import forecasting

    hist = forecasting.history(db, run.source_id, run.virtual_now)
    forecasts = db.scalars(
        select(m.Forecast).where(m.Forecast.run_id == run.id).order_by(m.Forecast.target_start)
    ).all()
    issued = [forecast_dict(db, f) for f in forecasts]
    current = next((f for f in reversed(issued) if f["evaluation"] is None), None)
    checked = [f for f in issued if f["evaluation"] and f["evaluation"]["status"] == "evaluated"]
    complete = [h for h in hist if h["complete"]]
    mean_abs_error = (sum(f["evaluation"]["abs_error"] for f in checked) / len(checked)) if checked else None
    return {
        "as_of": iso(run.virtual_now),
        "observations": [
            {
                "shift": h["shift"],
                "shift_id": h["shift_id"],
                "date": _local_date(h["start"]),
                "good": h["good"],
                "complete": h["complete"],
                "target_good": h["target_good"],
                "incomplete_reasons": h["incomplete_reasons"],
            }
            for h in hist
        ],
        "forecasts": issued,
        "current": current,
        "summary": {
            "issued": len(issued),
            "evaluated": len(checked),
            "in_range": sum(1 for f in checked if f["evaluation"]["in_range"]),
            "deferred": sum(1 for f in issued if f["evaluation"] and f["evaluation"]["status"] == "deferred"),
            "pending": sum(1 for f in issued if f["evaluation"] is None),
            "mean_abs_error": mean_abs_error,
        },
        "history_needed": max(0, forecasting.MIN_HISTORY - len(complete)),
        "min_history": forecasting.MIN_HISTORY,
        "model_version": forecasting.MODEL_VERSION,
        "factors": forecasting.factors(db, run.source_id, run.virtual_now),
    }


def get_forecast(db: Session, ctx: OrgContext, forecast_id: str) -> m.Forecast:
    """Прогноз по id; доступ — как у его прогона (scenarios.read на станок), иначе одинаковый 404."""
    f = db.get(m.Forecast, forecast_id)
    if f is None or f.organization_id != ctx.org.id:
        raise not_found("Прогноз не найден.")
    get_run(db, ctx, f.run_id)  # та же проверка области, что у прогона
    return f


def list_forecasts(db: Session, ctx: OrgContext) -> list[dict]:
    """Прогоны по сценарию с их прогнозами, новые сверху; прогоны станков вне области пропускаются."""
    out = []
    for run in db.scalars(
        select(m.SimulationRun)
        .where(m.SimulationRun.organization_id == ctx.org.id, m.SimulationRun.kind == "scenario")
        .order_by(m.SimulationRun.created_at.desc())
    ):
        if not ctx.can("scenarios.read", run_machine(db, run)):
            continue
        forecasts = db.scalars(
            select(m.Forecast).where(m.Forecast.run_id == run.id).order_by(m.Forecast.target_start)
        ).all()
        out.append(
            {"run": run_dict(db, ctx, run, with_feed=False), "forecasts": [forecast_dict(db, f) for f in forecasts]}
        )
    return out
