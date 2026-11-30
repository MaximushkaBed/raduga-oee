"""Наблюдения (заметки) мастера к смене: создание и правка новой версией (экран 04).

Заметка не переписывается: правка добавляет версию, прежняя остаётся в истории, а устаревшая
ожидаемая версия даёт 409 version_conflict (adr/0006-versioned-decisions-and-concurrency.md).
Исходные импортированные записи не меняются (adr/0003-immutable-source-records.md).
"""

from __future__ import annotations

from datetime import datetime

from fastapi import HTTPException
from sqlalchemy.orm import Session

from app.accounts.auth import OrgContext
from app.core.errors import not_found, version_conflict
from app.db.base import new_id
from app.db.crud import investigations as investigations_crud
from app.db.crud import shifts as shifts_crud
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

    Требует notes.create на станок. Идентификатор наблюдения выделяется независимо от длины
    кода смены и одновременной работы других авторов. Исходные записи не меняются; наблюдение, пересекающее
    остановку, становится её свидетельством и может вернуть событие на пересмотр.
    """
    ctx.require("notes.create", shift.machine.external_id)
    _note_bounds(shift, start, end)
    text = _note_text(comment)
    note = investigations_crud.create_master_note(
        db,
        shift_id=shift.id,
        record_id=f"U-{new_id()}",
        revision=1,
        start=start,
        end=end,
        comment=text,
        origin="user",
        author_user_id=ctx.user.id,
    )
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
    409 version_conflict. start / end не заданы — берутся из действующей версии.
    """
    note = investigations_crud.get_master_note(db, note_id)
    shift = shifts_crud.get_shift(db, note.shift_id) if note else None
    if note is None or shift.organization_id != ctx.org.id or not ctx.can("evidence.read", shift.machine.external_id):
        raise not_found("Заметка не найдена.")
    if note.origin != "user" or note.author_user_id != ctx.user.id:
        raise HTTPException(403, {"code": "forbidden", "message": "Изменить можно только свою заметку."})
    ctx.require("notes.revise_own", shift.machine.external_id)
    latest = investigations_crud.latest_note(db, shift.id, note.record_id)
    if expected_revision != latest.revision:
        raise version_conflict("Заметка изменилась. Обновите данные.", {"current_revision": latest.revision})
    start, end = start or latest.start, end or latest.end
    _note_bounds(shift, start, end)
    new = investigations_crud.append_user_note_revision(db, latest, ctx.user.id, start, end, _note_text(comment))
    if new is None:
        raise version_conflict("Заметка изменилась. Обновите данные.")
    db.commit()
    return {"note_id": new.id, "record_id": new.record_id, "revision": new.revision}
