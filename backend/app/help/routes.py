"""Каталог и чтение открытых инструкций. Источник выдачи ограничен публичными материалами релиза."""

from typing import Annotated, Literal

from fastapi import APIRouter, Query

from app.core.config import API_PREFIX
from app.core.errors import not_found
from app.help.catalog import PUBLIC_ARTICLES
from app.help.schemas import Article, ArticleList

router = APIRouter(prefix=f"{API_PREFIX}/help")
Language = Annotated[str, Query(min_length=2, max_length=16)]


@router.get("/articles", response_model=ArticleList)
def articles(
    q: Annotated[str, Query(max_length=200)] = "",
    language: Language = "ru",
    kind: Annotated[Literal["article", "demo"] | None, Query(alias="type")] = None,
):
    """Поиск по названию и описанию опубликованных материалов. Пустой результат возвращает 200."""
    needle = q.strip().casefold()
    items = [
        a
        for a in PUBLIC_ARTICLES
        if a.language == language
        and kind in (None, a.type)
        and (needle in a.title.casefold() or needle in a.summary.casefold())
    ]
    return {"data": items, "total": len(items)}


@router.get(
    "/articles/{slug}", response_model=Article, responses={404: {"description": "Статья или перевод отсутствуют"}}
)
def read_article(slug: str, language: Language = "ru"):
    """Прочитать опубликованную версию по slug и языку. Переход к действию требует его обычных прав."""
    for article in PUBLIC_ARTICLES:
        if (article.slug, article.language) == (slug, language):
            return article
    raise not_found("Статья не найдена.")
