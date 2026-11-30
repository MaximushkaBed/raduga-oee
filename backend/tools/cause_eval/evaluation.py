"""Сопоставление проверенных ответов с разметкой, включая отказы до получения ответа."""

import logging
from collections import Counter, defaultdict
from dataclasses import asdict, dataclass, field
from time import monotonic

from app.investigations import ai
from app.llm.port import ModelError
from app.observability.formatter import log_event
from tools.cause_eval.dataset import Case

logger = logging.getLogger(__name__)


@dataclass
class Observation:
    """Одна попытка. В отчёт попадают исход и идентификаторы допустимых записей."""

    case_id: str
    expected: str
    actual: str
    duration_ms: int
    issues: list[str] = field(default_factory=list)
    evidence_ids: list[str] = field(default_factory=list)
    served_model: str | None = None
    error_code: str | None = None


def evaluate(case: Case) -> Observation:
    """Проверяет ответ тем же путём, которым проходит запрос мастера."""
    started = monotonic()
    try:
        answer = ai.run_assessment(case.assessment_input())
    except ModelError as exc:
        actual = "invalid_output" if exc.code == "invalid_output" else "technical_failure"
        issue = "invalid_reference" if isinstance(exc, ai.EvidenceReferenceError) else actual
        result = Observation(case.id, case.expected, actual, 0, [issue], error_code=exc.code)
    else:
        actual = answer.category if answer.status == "proposed" else answer.status
        issues = []
        if actual != case.expected:
            issues.append("wrong_outcome")
        if answer.conflict != (case.expected == "needs_clarification"):
            issues.append("wrong_conflict")
        cited = set(answer.evidence_ids)
        if not case.required <= cited or not cited <= case.allowed:
            issues.append("wrong_evidence")
        result = Observation(case.id, case.expected, actual, 0, issues, answer.evidence_ids, answer.served_model)
    result.duration_ms = round((monotonic() - started) * 1000)
    log_event(
        logger,
        logging.WARNING if result.error_code else logging.INFO,
        "assessment.evaluated",
        case_id=case.id,
        outcome=result.actual,
        error_code=result.error_code,
        duration_ms=result.duration_ms,
    )
    return result


def ratio(numerator: int, denominator: int) -> dict:
    """Пустой знаменатель означает, что долю на выборке измерить нельзя."""
    return dict(numerator=numerator, denominator=denominator, value=numerator / denominator if denominator else None)


def summarize(rows: list[Observation]) -> dict:
    """Строит матрицу всех попыток и доли с явными знаменателями."""
    matrix = defaultdict(Counter)
    for row in rows:
        matrix[row.expected][row.actual] += 1
    conflicts = [row for row in rows if row.expected == "needs_clarification"]
    clear = [row for row in rows if row.expected != "needs_clarification"]
    received = [row for row in rows if row.actual != "technical_failure"]
    bad_refs = sum(bool({"invalid_reference", "wrong_evidence"}.intersection(row.issues)) for row in received)
    return {
        "cases": len(rows),
        "passed": ratio(sum(not row.issues for row in rows), len(rows)),
        "correct_clarifications": ratio(sum(not row.issues for row in conflicts), len(conflicts)),
        "unnecessary_clarifications": ratio(sum(row.actual == "needs_clarification" for row in clear), len(clear)),
        "evidence_errors": ratio(bad_refs, len(received)),
        "technical_failures": ratio(len(rows) - len(received), len(rows)),
        "confusion_matrix": dict(matrix),
        "cost": None,
        "cost_reason": "Адаптер не возвращает подтверждённую стоимость запроса.",
        "results": [asdict(row) for row in rows],
    }
