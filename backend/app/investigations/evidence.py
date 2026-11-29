"""Свидетельства на интервале: сообщения станка и последние версии записей мастера.

Интервал определяет, что относится к делу, и тот же набор уходит модели
(adr/0005-llm-as-advisor-with-validated-output.md). Модуль только читает: исходные записи
не меняются (adr/0003-immutable-source-records.md), к модели не обращается — запрос в app.investigations.ai.
"""

from __future__ import annotations

import hashlib
from datetime import datetime

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.timezone import iso
from app.db.models.accounts import User
from app.db.models.investigations import MasterNote
from app.db.models.shifts import ControllerMessage, Shift, StopEvent
from app.investigations import ai


def interval_evidence(
    db: Session, shift_id: str, start: datetime, end: datetime, editor_id: str | None = None
) -> list[dict]:
    """Свидетельства, относящиеся к интервалу [start, end) смены.

    Берутся сообщения станка с временем внутри [start, end) и последние версии записей мастера,
    пересекающие интервал. Записи вне интервала не подставляются: именно интервал определяет,
    что относится к делу, и тот же набор уходит модели (ADR-0005).
    editor_id — пользователь с правом править свои заметки на этом станке; у читателя значение None.
    """
    messages = db.scalars(
        select(ControllerMessage)
        .where(ControllerMessage.shift_id == shift_id, ControllerMessage.time >= start, ControllerMessage.time < end)
        .order_by(ControllerMessage.time, ControllerMessage.record_id)
    ).all()
    # Заметка версионируется (ADR-0006): в свидетельства идёт только её последняя версия.
    latest_rev = (
        select(MasterNote.record_id, func.max(MasterNote.revision).label("rev"))
        .where(MasterNote.shift_id == shift_id)
        .group_by(MasterNote.record_id)
        .subquery()
    )
    notes = db.scalars(
        select(MasterNote)
        .join(latest_rev, (MasterNote.record_id == latest_rev.c.record_id) & (MasterNote.revision == latest_rev.c.rev))
        .where(MasterNote.shift_id == shift_id, MasterNote.start < end, MasterNote.end > start)
        .order_by(MasterNote.start, MasterNote.record_id)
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
        author = db.get(User, note.author_user_id) if note.author_user_id else None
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
                "editable": bool(editor_id and note.author_user_id == editor_id),
            }
        )
    return out


def interval_evidence_ids(db: Session, shift: Shift, start: datetime, end: datetime) -> list[str]:
    """Только record_id свидетельств интервала — для ссылок из эпизода замедления."""
    return [rec["record_id"] for rec in interval_evidence(db, shift.id, start, end)]


def evidence_for(db: Session, event: StopEvent, editor_id: str | None = None) -> list[dict]:
    """Свидетельства на интервале остановки (см. interval_evidence)."""
    return interval_evidence(db, event.shift_id, event.start, event.end, editor_id)


def evidence_hash(db: Session, event: StopEvent) -> str:
    """Отпечаток набора свидетельств остановки (SHA-256 по record_id, версии и тексту).

    Сохраняется в решении мастера. Если позже появилась новая заметка или версия заметки, отпечаток
    меняется и событие возвращается на пересмотр, а вердикт не переписывается (review.md, п. 5).
    """
    recs = [(rec["record_id"], rec.get("revision", 0), rec["text"]) for rec in evidence_for(db, event)]
    return hashlib.sha256(repr(sorted(recs)).encode()).hexdigest()


def assessment_input(event: StopEvent, evidence: list[dict]) -> ai.AssessmentInput:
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
    records = [{k: v for k, v in rec.items() if k in model_fields} for rec in evidence]
    return ai.AssessmentInput(stop=stop, records=records)
