"""Категории причин остановок и правила пересмотра решения мастера."""

CATEGORY_TITLES = {
    "failure": "Поломка",
    "changeover": "Переналадка",
    "material_wait": "Ожидание сырья",
    "other": "Иное",
}


class DecisionError(Exception):
    """Отказ в применении команды. При конфликте версии возвращает номер действующего решения."""

    def __init__(self, code: str, message: str, *, current_version: int | None = None):
        super().__init__(message)
        self.code = code
        self.current_version = current_version


def review_status(has_decision: bool, evidence_changed: bool, assessment_status: str | None) -> str:
    """Мастер пересматривает утверждённое решение только после изменения свидетельств."""
    if has_decision:
        return "needs_review" if evidence_changed else "confirmed"
    return "needs_clarification" if assessment_status == "needs_clarification" else "pending"
