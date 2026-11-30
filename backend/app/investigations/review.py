"""Состояние разбора остановок. Очередь мастера и сводки используют одни правила пересмотра."""

from collections.abc import Collection
from dataclasses import dataclass, field
from typing import Self

from sqlalchemy.orm import Session

from app.db.crud.decisions import latest_decisions
from app.db.crud.proposals import active_counts_by_revision
from app.db.models.investigations import MasterDecision
from app.investigations.evidence import evidence_for_events, records_hash


def review_evidence(
    db: Session,
    decisions: dict[str, MasterDecision],
    counts: dict[str, dict[int, int]],
    assessed_event_ids: Collection[str] = (),
) -> dict[str, list[dict]]:
    """Свидетельства нужны для оценки ИИ или для сравнения решения, ещё не открытого поздним предложением."""
    event_ids = set(assessed_event_ids)
    event_ids.update(
        event_id
        for event_id, decision in decisions.items()
        if decision.evidence_hash is not None and decision.revision not in counts.get(event_id, {})
    )
    return evidence_for_events(db, event_ids)


def requires_review(decision: MasterDecision | None, has_late_proposal: bool, records: list[dict]) -> bool:
    """Без вердикта остановка ждёт решения. У старых решений без отпечатка учитываем только новые предложения."""
    return (
        decision is None
        or has_late_proposal
        or (decision.evidence_hash is not None and decision.evidence_hash != records_hash(records))
    )


@dataclass(slots=True)
class ShiftReview:
    """Текущие решения по записям STOP одной смены и число остановок, требующих внимания мастера."""

    _by_record: dict[str, MasterDecision | None] = field(default_factory=dict)
    _pending_records: set[str] = field(default_factory=set)
    # запись STOP → остановка (StopEvent.id): по ней сводки находят предложение ИИ для неразобранных
    _event_by_record: dict[str, str] = field(default_factory=dict)

    @property
    def pending_count(self) -> int:
        """Количество остановок без решения или с вердиктом на пересмотре."""
        return len(self._pending_records)

    def confirmed_categories(self) -> dict[str, str]:
        """Категории для статистики причин после исключения остановок на пересмотре."""
        return {
            key: decision.category
            for key, decision in self._by_record.items()
            if decision is not None and key not in self._pending_records
        }

    @property
    def stop_count(self) -> int:
        """Число всех остановок смены, включая ещё не рассмотренные."""
        return len(self._by_record)

    def unconfirmed_events(self) -> dict[str, str]:
        """Остановки без подтверждённой категории (нет решения или оно на пересмотре): запись STOP → остановка."""
        confirmed = self.confirmed_categories()
        return {key: event_id for key, event_id in self._event_by_record.items() if key not in confirmed}

    def decision_for(self, record_id: str) -> MasterDecision | None:
        """Действующий вердикт по идентификатору исходной записи STOP в пределах этой смены."""
        return self._by_record.get(record_id)

    def categories(self) -> dict[str, str]:
        """Для расчёта минут действует последняя подтверждённая категория, в том числе при пересмотре."""
        return {key: decision.category for key, decision in self._by_record.items() if decision is not None}

    @classmethod
    def for_shift(cls, db: Session, shift_id: str) -> Self:
        """Разбор одной смены по тем же правилам, что и в дневной сводке."""
        return cls.for_shifts(db, [shift_id])[shift_id]

    @classmethod
    def for_shifts(cls, db: Session, shift_ids: Collection[str]) -> dict[str, Self]:
        """Собирает разбор для каждой доступной смены из выборки, включая смены без остановок."""
        reviews = {shift_id: cls() for shift_id in shift_ids}
        rows = latest_decisions(db, shift_ids)
        decisions = {stop.id: decision for stop, decision in rows if decision is not None}
        counts = active_counts_by_revision(db, decisions.keys())
        evidence = review_evidence(db, decisions, counts)
        for stop, decision in rows:
            review = reviews[stop.shift_id]
            review._by_record[stop.state_record_id] = decision
            review._event_by_record[stop.state_record_id] = stop.id
            has_late = decision is not None and decision.revision in counts.get(stop.id, {})
            if requires_review(decision, has_late, evidence.get(stop.id, [])):
                review._pending_records.add(stop.state_record_id)
        return reviews
