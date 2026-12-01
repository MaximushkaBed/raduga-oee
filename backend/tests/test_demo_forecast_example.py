"""Версия учебного прогона сохраняет известные исходы и открывает факт D21 только после прогноза."""

from datetime import datetime

from app.demo.tours import forecast_example


def test_days21_forecast_is_issued_before_target_fact(monkeypatch):
    generated = []
    original = forecast_example._good

    def observed(day_index):
        generated.append(day_index)
        return original(day_index)

    monkeypatch.setattr(forecast_example, "_good", observed)
    conditions = forecast_example.example_for_step(1)
    assert conditions["history"] == [] and conditions["forecast"] is None and conditions["evaluation"] is None
    assert generated == []
    history = forecast_example.example_for_step(2)
    assert len(history["history"]) == 20
    assert history["forecast"] is None and history["evaluation"] is None

    issued = forecast_example.example_for_step(3)
    prediction = issued["forecast"]
    assert issued["history"] == history["history"] and issued["evaluation"] is None
    assert set(generated) == set(range(20))
    assert prediction["cutoff"] == history["history"][-1]["end"]
    assert datetime.fromisoformat(prediction["cutoff"]) < datetime.fromisoformat(prediction["target_start"])
    assert prediction["input_shifts"] == [entry["shift"] for entry in history["history"][-7:]]
    assert (
        prediction["target_shift"],
        prediction["predicted_good"],
        prediction["range_low"],
        prediction["range_high"],
    ) == ("D21", 1158, 1006, 1309)

    checked = forecast_example.example_for_step(4)
    assert checked["forecast"] == prediction
    assert checked["evaluation"] == {
        "actual_good": 1156,
        "abs_error": 2,
        "in_range": True,
        "evaluated_at": "2026-11-21T16:00:00+05:00",
    }
    assert generated[-1] == 20
    assert forecast_example.example_for_step(3) == issued
