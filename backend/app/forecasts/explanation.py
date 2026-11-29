"""Пояснение к выпущенному прогнозу по снимку данных, сохранённому при его выпуске."""

from app.db.models.forecasts import Forecast
from app.llm import provider
from app.llm.port import ModelError

_SCHEMA = {
    "type": "object",
    "properties": {
        "explanation": {"type": "string"},
        "source_shifts": {"type": "array", "items": {"type": "string"}},
    },
    "required": ["explanation", "source_shifts"],
    "additionalProperties": False,
}

_INSTRUCTIONS = """Кратко поясни мастеру по-русски направление тренда и ограничения прогноза выпуска
годных изделий. Используй только предоставленные данные. Не делай нового прогноза, не называй
причины изменения выпуска или фактический результат целевой смены. В source_shifts перечисли смены
из inputs, по которым сделан вывод. Ответь в пределах трёх предложений."""


def forecast_snapshot(forecast: Forecast) -> dict:
    """Выбрать из сохранённого расчёта лишь данные, известные на момент выпуска."""
    return {
        "predicted_good": forecast.predicted_good,
        "range_low": forecast.range_low,
        "range_high": forecast.range_high,
        "target_good": forecast.target_good,
        "n_observations": forecast.n_observations,
        "inputs": forecast.basis["inputs"],
        "slope_per_shift": forecast.basis["slope_per_shift"],
        "residual_sd": forecast.basis["residual_sd"],
    }


def explain(snapshot: dict) -> dict:
    """Сверить ссылки модели со сменами, вошедшими в расчёт выпуска."""
    reply = provider.get_model().generate(
        name="forecast_explanation", schema=_SCHEMA, instructions=_INSTRUCTIONS, payload=snapshot, max_tokens=1600
    )
    data = reply.data
    if not isinstance(data, dict) or set(data) != set(_SCHEMA["required"]):
        raise ModelError("invalid_output", "Ответ модели не соответствует схеме пояснения.")
    text, shifts = data["explanation"], data["source_shifts"]
    if not isinstance(text, str) or not 1 <= len(text.strip()) <= 700:
        raise ModelError("invalid_output", "Модель вернула некорректный текст пояснения.")
    if (
        not isinstance(shifts, list)
        or not shifts
        or not all(isinstance(s, str) and s in snapshot["inputs"] for s in shifts)
        or len(set(shifts)) != len(shifts)
    ):
        raise ModelError("invalid_output", "Ссылки пояснения не соответствуют сменам в прогнозе.")
    return {"explanation": text.strip(), "source_shifts": shifts, "model": reply.model}
