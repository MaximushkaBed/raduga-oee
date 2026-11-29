"""HTTP-контракты записи решения и наблюдений мастера."""

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field, field_validator


class DecisionIn(BaseModel):
    """Решение мастера; expected_version — версия решения, которую видел клиент (0 — решения не было)."""

    category: str
    comment: str | None = Field(default=None, max_length=1000)
    expected_version: int

    @field_validator("comment")
    @classmethod
    def strip_comment(cls, value: str | None) -> str | None:
        return (value or "").strip() or None


class NoteIn(BaseModel):
    """Новое наблюдение мастера: интервал внутри смены (время со смещением) и текст."""

    shift_id: str
    start: datetime
    end: datetime
    comment: str = Field(max_length=1000)


class NoteRevisionIn(BaseModel):
    """Новая версия своей заметки; не заданные start / end берутся из прежней версии."""

    comment: str = Field(max_length=1000)
    start: datetime | None = None
    end: datetime | None = None
    expected_revision: int


class DecisionOut(BaseModel):
    """Действующая версия решения, автор и оценка, доступная при подтверждении."""

    id: str
    revision: int
    category: str
    category_title: str
    comment: str | None
    author: str
    created_at: str
    based_on_assessment_id: str | None


class ShiftInvariants(BaseModel):
    """Простой и OEE рассчитаны по производственным фактам смены."""

    stop_seconds: float
    oee: float | None


class DecisionResult(BaseModel):
    """Ревизия команды может отличаться от текущей при повторе с ключом идемпотентности."""

    decision: DecisionOut
    applied_revision: int
    replayed: bool
    pending_count: int
    downtime_by_category_seconds: dict[str, float]
    invariants: ShiftInvariants


class NoteResult(BaseModel):
    """Идентификатор версии и общий для версий идентификатор свидетельства."""

    note_id: str
    record_id: str
    revision: int


class AssessmentLinks(BaseModel):
    """Адрес карточки остановки, где появятся вывод и его основания."""

    event: str


class AssessmentAccepted(BaseModel):
    """Оценка принята в очередь или уже выполняется для этой остановки."""

    assessment_id: str
    status: Literal["running"]
    links: AssessmentLinks
