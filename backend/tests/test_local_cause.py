"""Проверки подсказки по новым формулировкам, конфликтам и происхождению свидетельств."""

import pytest

from app.investigations.local_cause import local_cause_hint


def _record(key, text):
    return {"record_id": key, "text": text}


@pytest.mark.parametrize(
    ("text", "category"),
    [
        ("Ремонт неисправного насоса завершили ночью", "failure"),
        ("Проводили наладку новой оснастки в начале смены", "changeover"),
        ("Гранулят доставили к бункеру только после обеда", "material_wait"),
        ("Операторы проводят санитарную уборку", "other"),
    ],
)
def test_local_cause_matches_new_wording_without_changing_source(text, category):
    records = [_record("ID-42", text), _record("ID-X", "Запись доступна для просмотра")]
    assert local_cause_hint(records) == {
        "status": "proposed",
        "category": category,
        "method": "naive_bayes_v1",
        "evidence_ids": ["ID-42"],
    }
    assert records[0]["text"] == text


@pytest.mark.parametrize(
    "texts",
    [
        [],
        ["Объявление о погоде"],
        ["Насос насос насос"],
        ["Гранулят доставили к бункеру", "Ремонтировали гидравлику и редуктор"],
        ["Ремонт насоса или переналадка пресса"],
        ["Ремонт насоса. Проводили наладку новой оснастки"],
        ["Отказ насоса не подтвердился"],
        ["Для ремонта привода?", "Гранулят доставили к бункеру"],
    ],
)
def test_local_cause_abstains_for_unknown_negated_and_contradictory_records(texts):
    records = [_record(str(i), text) for i, text in enumerate(texts)]
    assert local_cause_hint(records) == {
        "status": "insufficient_evidence",
        "category": None,
        "evidence_ids": [],
        "method": "naive_bayes_v1",
    }


def test_local_cause_uses_only_given_text_and_verbatim_distinct_ids():
    reason = "Склад задержал доставку сырья"
    rows = [
        {"record_id": "material_wait", "text": "Запись доступна для просмотра", "author": reason},
        _record("пример / 12", reason),
        _record("пример / 12", reason),
        _record("0008", "Гранулят доставили к бункеру"),
        _record(None, "Ремонт привода"),
    ]
    result = local_cause_hint(rows)
    assert result["category"] == "material_wait"
    assert result["evidence_ids"] == ["пример / 12", "0008"]


def test_weak_fragment_is_not_cited_but_its_conflicting_indicator_blocks_the_hint():
    strong = _record("A", "Ремонт неисправного насоса завершили ночью")
    assert local_cause_hint([strong, _record("B", "Устранили замечание")])["evidence_ids"] == ["A"]
    assert local_cause_hint([strong, _record("C", "Бункер")])["status"] == "insufficient_evidence"
