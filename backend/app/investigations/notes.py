"""Наблюдения (заметки) мастера к смене: создание и правка новой версией (экран 04).

Заметка не переписывается: правка добавляет версию, прежняя остаётся в истории, а устаревшая
ожидаемая версия даёт 409 version_conflict (adr/0006-versioned-decisions-and-concurrency.md).
Исходные импортированные записи не меняются (adr/0003-immutable-source-records.md).
"""

from __future__ import annotations

from datetime import datetime

from fastapi import HTTPException
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.accounts.auth import OrgContext
from app.core.errors import _version_conflict, not_found
from app.db.models.investigations import MasterNote
from app.db.models.shifts import Shift
from app.shifts.intervals import interval_window_error


def _note_bounds(shift: Shift, start: datetime, end: datetime):
    """Проверяет интервал наблюдения: время со смещением и start < end внутри окна смены, иначе 422."""
    if start.tzinfo is None or end.tzinfo is None:
        # время без смещения неоднозначно: сервер не угадывает пояс пользователя
        raise HTTPException(
            422, {"code": "invalid_datetime", "message": "Время наблюдения должно быть со смещением (+05:00)."}
        )
    if field := interval_window_error(shift.start, shift.end, start, end):
        raise HTTPException(
            422,
            {
                "code": "outside_shift_window",
                "message": "Интервал наблюдения должен лежать внутри смены, начало раньше конца.",
                "details": {"field": field},
            },
        )


def _note_text(comment: str) -> str:
    """Текст наблюдения без крайних пробелов; пустой — 422 required."""
    text = comment.strip()
    if not text:
        raise HTTPException(422, {"code": "required", "message": "Опишите наблюдение."})
    return text


def create_note(db: Session, ctx: OrgContext, shift: Shift, start: datetime, end: datetime, comment: str) -> dict:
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
            select(func.count(func.distinct(MasterNote.record_id))).where(
                MasterNote.shift_id == shift.id, MasterNote.origin == "user"
            )
        )
        or 0
    )
    note = MasterNote(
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
    note = db.get(MasterNote, note_id)
    shift = db.get(Shift, note.shift_id) if note else None
    if note is None or shift.organization_id != ctx.org.id or not ctx.can("evidence.read", shift.machine.external_id):
        raise not_found("Заметка не найдена.")
    if note.origin != "user" or note.author_user_id != ctx.user.id:
        raise HTTPException(403, {"code": "forbidden", "message": "Изменить можно только свою заметку."})
    ctx.require("notes.revise_own", shift.machine.external_id)
    latest = db.scalar(
        select(func.max(MasterNote.revision)).where(
            MasterNote.shift_id == shift.id, MasterNote.record_id == note.record_id
        )
    )
    if expected_revision != latest:
        raise _version_conflict("Заметка изменилась. Обновите данные.", {"current_revision": latest})
    start, end = start or note.start, end or note.end
    _note_bounds(shift, start, end)
    new = MasterNote(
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
