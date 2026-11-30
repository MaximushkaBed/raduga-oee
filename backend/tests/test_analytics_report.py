"""Отчёт ИИ по аналитике: числа текста только из фактов, повторная попытка, Word, права, без ключа."""

import io

import pytest
from docx import Document

from app.accounts.auth import OrgContext
from app.reporting import analytics_report

ORG = "/api/v1/organizations/raduga-demo"
PARAMS = {"source": "training-01"}


def _text(facts: dict) -> dict:
    """Текст «модели», который цитирует только числа фактов."""
    t = facts["totals"]
    oee = str(t["oee_pct"]).replace(".", ",")
    return {
        "summary": f"OEE за период {oee}%, простой {t['stop_min']} мин.",
        "totals": f"Выполнение {str(t['fulfillment_pct']).replace('.', ',')}%.",
        "causes": f"Причина {t['unreviewed_min']} мин простоя не установлена.",
        "timing": "Остановки повторяются во 2-м часу смены.",
        "trend": "Смены идут ровно.",
        "machines": [{"machine": m["machine"], "text": f"Простой {m['stop_min']} мин."} for m in facts["machines"]],
        "actions": ["Разобрать остановки на TPA-01 во 2-м часу смены."],
    }


def test_report_text_quotes_only_facts(as_user, fake_model):
    model = fake_model(lambda payload: _text(payload["facts"]))
    r = as_user("anna").post(f"{ORG}/analytics/report", params=PARAMS)
    r.raise_for_status()
    report = r.json()
    assert report["source"] == "training-01" and report["model"] == "fixture"
    assert report["facts"]["period"]["shifts"] == 10
    assert report["narrative"]["summary"].startswith("OEE за период")
    assert model.generate.call_count == 1
    # модели уходят только факты в единицах экрана, без внутренних идентификаторов смен
    sent = model.generate.call_args.kwargs["payload"]
    assert "shift_id" not in str(sent)


def test_foreign_number_gets_one_retry_then_502(as_user, fake_model):
    calls = []

    def answer(payload):
        calls.append(payload)
        text = _text(payload["facts"])
        text["summary"] = "OEE вырос на 12,3%."  # такого числа в фактах нет
        return text

    model = fake_model(answer)
    r = as_user("anna").post(f"{ORG}/analytics/report", params=PARAMS)
    assert r.status_code == 502 and r.json()["error"]["code"] == "invalid_output"
    assert model.generate.call_count == 2
    # во второй попытке модель видит, какие числа отклонены
    assert calls[1]["rejected_numbers"] == ["12,3"]


def test_retry_fixes_text(as_user, fake_model):
    def answer(payload):
        text = _text(payload["facts"])
        if "rejected_numbers" not in payload:
            text["trend"] = "Рост на 7,7%."
        return text

    model = fake_model(answer)
    r = as_user("anna").post(f"{ORG}/analytics/report", params=PARAMS)
    assert r.status_code == 200 and model.generate.call_count == 2


def test_word_document_has_sections_tables_and_charts(as_user, fake_model):
    fake_model(lambda payload: _text(payload["facts"]))
    client = as_user("anna")
    report = client.post(f"{ORG}/analytics/report", params=PARAMS).json()
    r = client.post(f"{ORG}/analytics/report.docx", params={**PARAMS, "model": "fixture"}, json=report["narrative"])
    assert r.status_code == 200
    assert r.headers["content-type"].startswith("application/vnd.openxmlformats-officedocument.wordprocessingml")
    assert "attachment" in r.headers["content-disposition"]
    doc = Document(io.BytesIO(r.content))
    headings = [p.text for p in doc.paragraphs if p.style.name.startswith("Heading")]
    assert {"Главное", "Причины остановок", "Когда случаются остановки", "Как менялись смены", "Что сделать"} <= set(
        headings
    )
    assert len(doc.inline_shapes) == 3 and len(doc.tables) >= 3


def test_word_with_numbers_not_in_current_data_is_409(as_user, fake_model):
    fake_model(lambda payload: _text(payload["facts"]))
    client = as_user("anna")
    narrative = client.post(f"{ORG}/analytics/report", params=PARAMS).json()["narrative"]
    narrative["summary"] = "Простой 9999 мин."
    r = client.post(f"{ORG}/analytics/report.docx", params=PARAMS, json=narrative)
    assert r.status_code == 409 and r.json()["error"]["code"] == "report_stale"


def test_without_ai_ask_403_and_model_not_called(as_user, fake_model, monkeypatch):
    original = OrgContext.can
    monkeypatch.setattr(OrgContext, "can", lambda self, p, m=None: False if p == "ai.ask" else original(self, p, m))
    model = fake_model(lambda payload: _text(payload["facts"]))
    r = as_user("anna").post(f"{ORG}/analytics/report", params=PARAMS)
    assert r.status_code == 403 and model.generate.call_count == 0


@pytest.mark.parametrize(("user", "params", "status"), [("dmitry", {**PARAMS, "machine": "TPA-02"}, 404)])
def test_foreign_machine_is_404(as_user, user, params, status):
    assert as_user(user).post(f"{ORG}/analytics/report", params=params).status_code == status


def test_without_key_503(as_user, monkeypatch):
    monkeypatch.setenv("AI_PROVIDER", "gemini")
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    r = as_user("anna").post(f"{ORG}/analytics/report", params=PARAMS)
    assert r.status_code == 503 and r.json()["error"]["code"] == "not_configured"


def test_free_integers_and_dates_are_allowed():
    facts = {"period": {"from": "2026-11-01"}, "totals": {"oee_pct": 79.6}}
    ok = analytics_report.ReportNarrative(
        summary="С 1 по 5 ноября 2026 OEE 79,6%, смена S10, 2-й час.",
        totals="-",
        causes="-",
        timing="-",
        trend="-",
        machines=[],
        actions=["-"],
    )
    assert analytics_report.foreign_numbers(ok, facts) == []
    bad = ok.model_copy(update={"summary": "OEE 80%"})
    assert analytics_report.foreign_numbers(bad, facts) == ["80"]
