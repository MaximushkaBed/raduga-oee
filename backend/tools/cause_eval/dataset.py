"""Контрольные интервалы с разметкой причин, отделённой от входа анализатора."""

from pathlib import Path
from typing import Literal, Self

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.investigations.ai import AssessmentInput
from app.investigations.policy import CATEGORY_TITLES

DATASET = Path(__file__).with_name("cases.v1.json")
START = "2026-10-12T08:00:00+05:00"
END = "2026-10-12T08:10:00+05:00"
ABSTENTIONS = {"needs_clarification", "insufficient_evidence"}


class Case(BaseModel):
    """Одна остановка и требования к ссылкам в ответе."""

    model_config = ConfigDict(extra="forbid", frozen=True)
    id: str = Field(min_length=1)
    family: str = Field(min_length=1)
    split: Literal["dev", "holdout"]
    machine: str | None = Field(min_length=1)
    note: str | None = Field(min_length=1)
    expected: str
    allowed: frozenset[str]
    required: frozenset[str] = frozenset()

    def assessment_input(self) -> AssessmentInput:
        """Собирает обычный снимок остановки. Разметку видит только оценщик."""
        records = []
        if self.machine:
            records.append(dict(record_id="M01", kind="controller_message", time=START, text=self.machine))
        if self.note:
            records.append(dict(record_id="N01", kind="master_note", start=START, end=END, text=self.note))
        return AssessmentInput(
            stop=dict(
                event_record_id="E01",
                machine="ТПА-01",
                shift="S01",
                product="Крышка",
                start=START,
                end=END,
                duration_minutes=10.0,
            ),
            records=records,
        )

    @model_validator(mode="after")
    def check_labels(self) -> Self:
        """У каждого обязательного свидетельства есть строка в исходном интервале."""
        supplied = {r["record_id"] for r in self.assessment_input().records}
        if self.expected not in CATEGORY_TITLES and self.expected not in ABSTENTIONS:
            raise ValueError("Неизвестный исход в разметке")
        if not self.required <= self.allowed <= supplied:
            raise ValueError("Ссылка в разметке выходит за границы свидетельств")
        if self.expected in CATEGORY_TITLES and not self.allowed:
            raise ValueError("Для установленной причины нужно свидетельство")
        if self.expected == "needs_clarification" and len(self.required) < 2:
            raise ValueError("Для противоречия нужны обе записи")
        return self


class Dataset(BaseModel):
    """Версия набора и разбиение, устойчивое к близким перефразировкам."""

    model_config = ConfigDict(extra="forbid")
    version: str = Field(min_length=1)
    cases: list[Case] = Field(min_length=1)

    @model_validator(mode="after")
    def check_splits(self) -> Self:
        """Семейство событий принадлежит только одной выборке."""
        if len({case.id for case in self.cases}) != len(self.cases):
            raise ValueError("Идентификаторы случаев должны быть уникальны")
        dev = {case.family for case in self.cases if case.split == "dev"}
        holdout = {case.family for case in self.cases if case.split == "holdout"}
        if not dev or not holdout or dev & holdout:
            raise ValueError("Нужны две непересекающиеся выборки семейств")
        return self
