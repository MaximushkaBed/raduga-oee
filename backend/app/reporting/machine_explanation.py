"""Консультация по наблюдаемой истории одного станка. Модель выбирает проверки, ссылки разрешает сервер."""

from dataclasses import dataclass

from pydantic import BaseModel, ValidationError
from sqlalchemy.orm import Session

from app.core.timezone import iso
from app.db.crud import shifts as shifts_crud
from app.db.models.equipment import Machine
from app.investigations.review import ShiftReview
from app.llm import provider
from app.llm.port import ModelError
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


class _ModelAnswer(BaseModel, extra="forbid"):
    explanation: str
    checks: list[SuggestedCheck]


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
        reply = provider.get_model().generate(
            name="machine_explanation",
            schema=_ModelAnswer.model_json_schema(),
            instructions=INSTRUCTIONS,
            payload={"machine": self.machine, "shifts": self.shifts, "findings": self.findings},
            max_tokens=1600,
        )
        try:
            answer = _ModelAnswer.model_validate(reply.data)
        except ValidationError as exc:
            raise ModelError("invalid_output", "Модель вернула некорректное пояснение.") from exc
        text = answer.explanation.strip()
        if not 1 <= len(text) <= 700 or any(c.isdecimal() for c in text):
            raise ModelError("invalid_output", "Текст пояснения не соответствует правилам.")
        pairs = {(c.shift, c.action) for c in answer.checks}
        if not 1 <= len(answer.checks) <= 3 or len(pairs) != len(answer.checks):
            raise ModelError("invalid_output", "Некорректный список проверок.")
        checks = []
        for check in answer.checks:
            row = self.shifts.get(check.shift)
            if row is None or check.action not in row["checks"]:
                raise ModelError("invalid_output", "Рекомендация не соответствует данным смены.")
            checks.append(
                MachineCheck(
                    action=check.action,
                    shift=check.shift,
                    shift_id=self.ids[check.shift],
                    basis=MachineCheckBasis.model_validate(row),
                )
            )
        return MachineExplanation(
            explanation=text, checks=checks, shifts_considered=len(self.shifts), model=reply.model
        )
