"""HTTP-контракты потокового приёма производственных событий."""

from pydantic import BaseModel, ConfigDict, Field


class StreamEvent(BaseModel):
    """Строка контроллера или шлюза. Числа принимаются и из JSON, и в текстовом формате CSV."""

    model_config = ConfigDict(strict=True, allow_inf_nan=False)
    type: str
    row: dict[str, str | int | float]


class StreamIn(BaseModel):
    """Одна отправка занимает одну транзакцию и блокирует остальные записи этого источника."""

    events: list[StreamEvent] = Field(max_length=500)
