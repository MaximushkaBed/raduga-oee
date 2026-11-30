"""История совпавших сигналов. Актуальность решения определяют общие правила очереди мастера."""

import logging
from collections.abc import Iterator
from dataclasses import dataclass
from itertools import islice
from typing import ClassVar

from sqlalchemy.orm import Session

from app.db.crud.decisions import HistoricalDecision, matching_history_page
from app.db.crud.proposals import active_counts_by_revision
from app.db.models.shifts import StopEvent
from app.investigations.policy import CATEGORY_TITLES
from app.investigations.review import requires_review, review_evidence
from app.investigations.schemas import SimilarStop
from app.observability import log_event

log = logging.getLogger(__name__)


@dataclass(frozen=True, slots=True)
class ConfirmedStopHistory:
    """Подбор для одной доступной остановки в текущей сессии PostgreSQL."""

    db: Session
    event: StopEvent
    _PAGE_SIZE: ClassVar[int] = 32

    def read(self) -> list[SimilarStop]:
        """Возвращает до трёх последних подтверждённых случаев в порядке времени остановки."""
        result = [
            SimilarStop(
                event_id=row.event_id,
                shift_id=row.shift_id,
                shift=row.shift,
                start=row.start,
                matched_message=row.message,
                category=row.decision.category,
                category_title=CATEGORY_TITLES[row.decision.category],
                revision=row.decision.revision,
                comment=row.decision.comment,
            )
            for row in islice(self._confirmed(), 3)
        ]
        log_event(log, logging.INFO, "investigation.similar_stops", event_id=self.event.id, count=len(result))
        return result

    def _confirmed(self) -> Iterator[HistoricalDecision]:
        before = None
        while rows := matching_history_page(self.db, self.event, before=before, limit=self._PAGE_SIZE):
            decisions = {row.event_id: row.decision for row in rows}
            counts = active_counts_by_revision(self.db, decisions.keys())
            evidence = review_evidence(self.db, decisions, counts)
            for row in rows:
                late = row.decision.revision in counts.get(row.event_id, {})
                if not requires_review(row.decision, late, evidence.get(row.event_id, [])):
                    yield row
            if len(rows) < self._PAGE_SIZE:
                return
            before = (rows[-1].start, rows[-1].event_id)
