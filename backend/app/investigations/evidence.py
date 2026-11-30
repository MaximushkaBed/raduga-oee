"""Свидетельства на интервале: сообщения станка и последние версии записей мастера.

Интервал определяет, что относится к делу, и тот же набор уходит модели
(adr/0005-llm-as-advisor-with-validated-output.md). Модуль только читает: исходные записи
не меняются (adr/0003-immutable-source-records.md), к модели не обращается — запрос в app.investigations.ai.
"""

from __future__ import annotations

import hashlib
from collections import defaultdict
from collections.abc import Collection
from datetime import datetime

from sqlalchemy.orm import Session

from app.core.timezone import iso
from app.db.crud.evidence import EvidenceWindows
from app.db.models.shifts import Shift, StopEvent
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
    return _records(EvidenceWindows.for_interval(db, shift_id, start, end), editor_id).get(shift_id, [])


def evidence_for_events(db: Session, event_ids: Collection[str]) -> dict[str, list[dict]]:
    """Свидетельства нескольких остановок для проверки актуальности оценок и решений."""
    if not event_ids:
        return {}
    return _records(EvidenceWindows.for_events(db, event_ids))


def _records(windows: EvidenceWindows, editor_id: str | None = None) -> dict[str, list[dict]]:
    by_window = defaultdict(list)
    for key, msg in windows.messages():
        by_window[key].append(
            {
                "record_id": msg.record_id,
                "kind": "controller_message",
                "schema": "messages",
                "origin": "import",
                "time": iso(msg.time),
                "text": msg.message,
            }
        )
    for key, note, author in windows.notes():
        by_window[key].append(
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
                "author": author,
                # у импортированной записи момент загрузки — не время наблюдения, поэтому не показываем
                "created_at": iso(note.created_at) if note.origin == "user" else None,
                "editable": bool(editor_id and note.author_user_id == editor_id),
            }
        )
    return dict(by_window)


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
    return records_hash(evidence_for(db, event))


def records_hash(records: list[dict]) -> str:
    """Совместимый с сохранёнными решениями отпечаток уже прочитанных свидетельств."""
    recs = [(rec["record_id"], rec.get("revision", 0), rec["text"]) for rec in records]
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
