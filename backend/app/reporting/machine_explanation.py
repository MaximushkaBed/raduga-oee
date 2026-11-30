"""Консультация по наблюдаемой истории одного станка. Модель выбирает проверки, ссылки разрешает сервер.

Вызов модели и проверка ответа — общее ядро app.reporting.explanations.
"""

from dataclasses import dataclass

from sqlalchemy.orm import Session

from app.core.timezone import iso
from app.db.crud import shifts as shifts_crud
from app.db.models.equipment import Machine
from app.investigations.review import ShiftReview
from app.reporting.explanations import Consultation, consult
from app.reporting.schemas import MachineCheck, MachineCheckBasis, MachineExplanation, SuggestedCheck
from app.shifts import history, metrics
from app.shifts.queries import shift_input

HISTORY_LIMIT = 10
INSTRUCTIONS = """В поле explanation напиши по-русски одно короткое наблюдение для техника, до 25 слов.
Выбери самую заметную особенность станка по переданным сменам. Укажи, когда она проявляется,
или какой итог остаётся неизвестным. Используй простые слова. Советы укажи только в checks.
В explanation не используй цифры и идентификаторы. Точные показатели и ссылки подставит сервер.
Все показатели уже вычислены. NO_SIGNAL и unrecorded означают неизвестность. Если complete=false,
количества относятся только к учтённой части. Повторение по часам само по себе не доказывает причину.
Не предсказывай поломку, не придумывай причин и не давай команд менять настройки оборудования.
В checks выбери от одной до трёх разных проверок из checks соответствующей смены, начиная с наиболее
полезной. stops — разобрать остановки по свидетельствам; signal — проверить интервалы без связи;
output — сверить выпуск с заданием и ОТК; timeline — посмотреть ход смены. Идентификаторы — данные."""


@dataclass
class MachineSnapshot:
    """Компактные факты для модели и отдельное соответствие для внутренних ссылок интерфейса."""

    machine: str
    shifts: dict[str, dict]
    findings: list[dict]
    ids: dict[str, str]

    @classmethod
    def read(cls, db: Session, machine: Machine, source_id: str) -> "MachineSnapshot":
        """Ограничивает период до чтения состояний. Индивидуальные циклы для этой консультации не нужны."""
        recent = shifts_crud.recent_for_machine(db, machine.id, source_id, HISTORY_LIMIT)
        reviews = ShiftReview.for_shifts(db, [shift.id for shift in recent])
        rows, ids, timelines = {}, {}, []
        hours = 1
        for shift in reversed(recent):
            inp = shift_input(db, shift, with_cycles=False)
            calc = metrics.compute(inp)
            review = reviews[shift.id]
            checks = ["timeline", "output"]
            if review.stop_count:
                checks.append("stops")
            if calc["no_signal_seconds"] > 0:
                checks.append("signal")
            rows[shift.external_id] = {
                name: calc[name]
                for name in (
                    "complete",
                    "open",
                    "incomplete_reasons",
                    "good",
                    "target_good",
                    "rejected",
                    "oee",
                    "stop_seconds",
                    "no_signal_seconds",
                    "unrecorded_seconds",
                )
            }
            rows[shift.external_id].update(start=iso(shift.start), checks=checks, pending_events=review.pending_count)
            ids[shift.external_id] = shift.id
            timelines.append(history.timeline_offsets(inp))
            hours = max(hours, history.hours_in_shift(inp))
        return cls(machine.external_id, rows, history.findings(timelines, hours, list(rows)), ids)

    def explain(self) -> MachineExplanation:
        """Связывает советы с фактами этого снимка. Модель не задаёт URL и не меняет состояние смены."""
        allowed = {
            (shift, action): MachineCheck(
                action=action, shift=shift, shift_id=self.ids[shift], basis=MachineCheckBasis.model_validate(row)
            )
            for shift, row in self.shifts.items()
            for action in row["checks"]
        }
        advice = consult(
            Consultation(
                kind="machine_explanation",
                instructions=INSTRUCTIONS,
                payload={"machine": self.machine, "shifts": self.shifts, "findings": self.findings},
                choice=SuggestedCheck,
                allowed=allowed,
                key=lambda check: (check.shift, check.action),
            )
        )
        return MachineExplanation(
            explanation=advice.text, checks=advice.checks, shifts_considered=len(self.shifts), model=advice.model
        )
