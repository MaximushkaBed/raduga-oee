"""Контракты опубликованных инструкций и переходов к действиям на стенде."""

from datetime import date
from typing import Literal

from pydantic import BaseModel, Field


class RelatedAction(BaseModel):
    """Маршрут интерфейса и право, которое нужно проверить в выбранной организации."""

    title: str
    path: str
    permission: str
    roles: list[str] = Field(
        description="Названия ролей с этим правом из permissions.json: интерфейс объясняет, кому доступно действие."
    )


class ArticleSummary(BaseModel):
    """Метаданные одной опубликованной версии для поиска и списка."""

    id: str
    slug: str
    version: int
    updated_at: date
    language: str
    type: Literal["article", "demo"]
    title: str
    summary: str


class Article(ArticleSummary):
    """Статья с абзацами обычного текста в порядке чтения."""

    content: list[str]
    related_actions: list[RelatedAction]
    tour: Literal["s01", "s10", "days21"] | None = None


class ArticleList(BaseModel):
    """Результат поиска среди открытых для общего чтения статей."""

    data: list[ArticleSummary]
    total: int
