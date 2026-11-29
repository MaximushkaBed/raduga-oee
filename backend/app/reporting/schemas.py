"""Параметры подписки на обновления производственных экранов."""

from typing import Self

from pydantic import BaseModel, Field, model_validator


class StreamTarget(BaseModel):
    """В одном соединении клиент следит за одним объектом открытого экрана."""

    shift_id: str | None = Field(default=None, min_length=1)
    event_id: str | None = Field(default=None, min_length=1)
    run_id: str | None = Field(default=None, min_length=1)

    @model_validator(mode="after")
    def one_resource(self) -> Self:
        """У каждого события SSE есть одна карточка, которую клиент может перечитать."""
        if sum(value is not None for value in (self.shift_id, self.event_id, self.run_id)) != 1:
            raise ValueError("Укажите один из параметров shift_id, event_id или run_id.")
        return self
