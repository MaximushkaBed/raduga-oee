"""Проверки контрольного набора и метрик через рабочий контракт анализа остановок."""

import json
import sys

import pytest
from pydantic import ValidationError

from app.investigations import ai
from app.llm.port import ModelError, ModelReply
from tools.cause_eval.__main__ import main
from tools.cause_eval.dataset import DATASET, Dataset
from tools.cause_eval.evaluation import evaluate, summarize


@pytest.fixture
def cases():
    return {case.id: case for case in Dataset.model_validate_json(DATASET.read_bytes()).cases}


class FixedReply:
    """Возвращает контрольный ответ через порт модели и сохраняет переданный вход."""

    def __init__(self, status, category, ids, conflict):
        self.data = dict(
            status=status,
            category=category,
            evidence_ids=ids,
            conflict=conflict,
            explanation="Сопоставлены записи на интервале.",
        )
        self.payload = None

    def generate(self, **kwargs):
        self.payload = kwargs["payload"]
        return ModelReply(self.data, json.dumps(self.data), "fixture", None)


def test_conflict_requires_both_sources_and_no_label_leaks(monkeypatch, cases):
    case = cases["H05"]
    reply = FixedReply("needs_clarification", "none", ["M01", "N01"], True)
    monkeypatch.setattr(ai.provider, "get_model", lambda: reply)
    row = evaluate(case)
    assert row.issues == []
    assert reply.payload == {"stop": case.assessment_input().stop, "records": case.assessment_input().records}
    assert "H05" not in json.dumps(reply.payload) and case.family not in json.dumps(reply.payload)
    assert summarize([row])["correct_clarifications"] == {"numerator": 1, "denominator": 1, "value": 1}
    reply.data["evidence_ids"] = ["M01"]
    row = evaluate(case)
    assert row.issues == ["wrong_evidence"]
    assert summarize([row])["correct_clarifications"]["numerator"] == 0


def test_confusion_includes_unknown_refs_abstention_and_provider_failure(monkeypatch, cases):
    reply = FixedReply("needs_clarification", "none", ["M01", "N01"], True)
    monkeypatch.setattr(ai.provider, "get_model", lambda: reply)
    extra = evaluate(cases["H01"])
    reply.data["evidence_ids"] = ["X00"]
    invented = evaluate(cases["H05"])
    assert invented.issues == ["invalid_reference"]
    assert invented.error_code == "invalid_output"
    reply.data.update(status="insufficient_evidence", evidence_ids=[], conflict=False)
    missing = evaluate(cases["H06"])
    assert missing.issues == []

    def unavailable():
        raise ModelError("connection_error", "Соединение прервано")

    monkeypatch.setattr(ai.provider, "get_model", unavailable)
    failure = evaluate(cases["H02"])
    report = summarize([extra, invented, missing, failure])
    assert report["confusion_matrix"]["changeover"] == {"technical_failure": 1}
    assert report["confusion_matrix"]["needs_clarification"] == {"invalid_output": 1}
    assert report["passed"]["numerator"] == 1
    assert report["unnecessary_clarifications"] == {"numerator": 1, "denominator": 3, "value": 1 / 3}
    assert report["technical_failures"] == {"numerator": 1, "denominator": 4, "value": 0.25}
    assert report["evidence_errors"] == {"numerator": 1, "denominator": 3, "value": 1 / 3}
    assert summarize([failure])["evidence_errors"]["value"] is None


def test_dataset_partitions_and_reference_integrity(cases):
    data = json.loads(DATASET.read_bytes())
    for split in ("holdout", "dev"):
        assert {c.expected for c in cases.values() if c.split == split} == set(ai.CATEGORY_TITLES) | {
            "needs_clarification",
            "insufficient_evidence",
        }
    data["cases"][-1]["family"] = data["cases"][0]["family"]
    with pytest.raises(ValidationError, match="непересекающиеся"):
        Dataset.model_validate(data)
    with pytest.raises(ValidationError, match="границы"):
        type(cases["H06"]).model_validate({**cases["H06"].model_dump(), "allowed": ["N01"]})


def test_category_without_citation_is_an_evidence_error(monkeypatch, cases):
    reply = FixedReply("proposed", "failure", [], False)
    monkeypatch.setattr(ai.provider, "get_model", lambda: reply)
    result = evaluate(cases["H01"])
    assert result.issues == ["invalid_reference"]
    assert result.error_code == "invalid_output"


def test_default_cli_only_checks_dataset(monkeypatch, capsys):
    monkeypatch.setattr(ai.provider, "get_model", lambda: pytest.fail("Обращение к модели без --live"))
    monkeypatch.setattr(sys, "argv", ["cause_eval"])
    assert main() == 0
    report = json.loads(capsys.readouterr().out)
    assert report["cases"] == 6
    assert report["mode"] == "validate"
    assert "passed" not in report
