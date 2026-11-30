"""HTTP-контракты потокового приёма и чтения исходных записей."""

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field


class StreamEvent(BaseModel):
    """Строка контроллера или шлюза. Числа принимаются и из JSON, и в текстовом формате CSV."""

    model_config = ConfigDict(strict=True, allow_inf_nan=False)
    type: str
    row: dict[str, str | int | float]


class StreamIn(BaseModel):
    """Одна отправка занимает одну транзакцию и блокирует остальные записи этого источника."""

    events: list[StreamEvent] = Field(max_length=500)


class SourceRecordOut(BaseModel):
    """Неизменяемый оригинал с порядком доставки и двумя часами источника."""

    model_config = ConfigDict(from_attributes=True)
    schema_type: str = Field(alias="schema")
    record_key: str
    filename: str
    row: int = Field(validation_alias="row_number")
    payload: dict
    batch_id: str | None
    seq: int | None = Field(description="Порядковый номер приёма в потоке источника.")
    available_at: AwareDatetime | None = Field(
        description="Когда запись стала доступна, для эмулятора по виртуальным часам."
    )
    ingested_at: AwareDatetime | None = Field(description="Когда сервер впервые записал событие, по часам сервера.")


class SourceRecordPage(BaseModel):
    """Страница оригиналов в области доступных станков."""

    data: list[SourceRecordOut]
    next_cursor: str | None
