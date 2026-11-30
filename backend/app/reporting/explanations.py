"""Общее ядро пояснений ИИ на экранах: один вызов модели, проверка ответа и перевод ошибок в HTTP.

Каждый экран (станок, день, смена, аналитика) сам собирает снимок посчитанных сервером чисел и
перечень допустимых проверок. Ядро отвечает за правила, одинаковые для всех экранов:
- модель получает только снимок и инструкцию и возвращает короткий текст и выбор проверок;
- в тексте нет цифр: точные показатели подставляет сервер в basis, иначе модель могла бы их исказить;
- проверка допустима только из перечня снимка, ссылку (id смены, эпизод) подставляет сервер;
- соединение с БД закрывается до сетевого вызова, ошибки модели дают 503 (повторяемые) или 502;
- в журнал попадают вид пояснения, исход и код ошибки, но не текст модели и не данные смены.
Права и выборка остаются в модулях снимков: ядро не знает о станках и организациях.
"""

from __future__ import annotations

import logging
import time
from collections.abc import Callable, Hashable, Mapping
from dataclasses import dataclass

from fastapi import HTTPException
from pydantic import BaseModel, ValidationError
from sqlalchemy.orm import Session

from app.accounts.auth import OrgContext
from app.core.errors import forbidden
from app.llm import provider
from app.llm.port import ModelError
from app.observability import log_event

log = logging.getLogger(__name__)

TEXT_LIMIT = 700
MAX_CHECKS = 3
MAX_TOKENS = 1600
# Ошибки, после которых имеет смысл повторить запрос позже: стенд без ключа, лимит, обрыв связи.
UNAVAILABLE_CODES = {"not_configured", "rate_limited", "connection_error"}
MS_PER_SECOND = 1000


class _Answer[C: BaseModel](BaseModel, extra="forbid"):
    """Ответ модели: текст и выбор проверок в формате снимка."""

    explanation: str
    checks: list[C]


@dataclass(frozen=True)
class Consultation[C: BaseModel, R]:
    """Запрос к модели по одному снимку.

    allowed — допустимые проверки: ключ выбора модели → готовая проверка с ссылкой и basis от сервера.
    key — как из выбора модели получить ключ (у станка это (смена, действие), у экранов — (действие, ref)).
    """

    kind: str
    instructions: str
    payload: dict
    choice: type[C]
    allowed: Mapping[Hashable, R]
    key: Callable[[C], Hashable]


@dataclass(frozen=True)
class Advice[R]:
    """Проверенный ответ: текст без цифр и 1–3 проверки из разрешённых снимком."""

    text: str
    checks: list[R]
    model: str


def consult[C: BaseModel, R](request: Consultation[C, R]) -> Advice[R]:
    """Спросить модель и принять ответ только по правилам ядра. Нарушение — ModelError invalid_output."""
    reply = provider.get_model().generate(
        name=request.kind,
        schema=_Answer[request.choice].model_json_schema(),
        instructions=request.instructions,
        payload=request.payload,
        max_tokens=MAX_TOKENS,
    )
    try:
        answer = _Answer[request.choice].model_validate(reply.data)
    except ValidationError as exc:
        raise ModelError("invalid_output", "Модель вернула некорректное пояснение.") from exc
    text = answer.explanation.strip()
    # Цифры в тексте запрещены целиком: числа показывает сервер из снимка, модель их не пересказывает.
    if not 1 <= len(text) <= TEXT_LIMIT or any(c.isdecimal() for c in text):
        raise ModelError("invalid_output", "Текст пояснения не соответствует правилам.")
    keys = [request.key(check) for check in answer.checks]
    if not 1 <= len(keys) <= MAX_CHECKS or len(set(keys)) != len(keys):
        raise ModelError("invalid_output", "Некорректный список проверок.")
    if any(key not in request.allowed for key in keys):
        raise ModelError("invalid_output", "Рекомендация не соответствует данным.")
    return Advice(text, [request.allowed[key] for key in keys], reply.model)


def answer_offline[T](db: Session, kind: str, explain: Callable[[], T]) -> T:
    """Закрыть соединение с БД и выполнить вызов модели; ошибки модели перевести в HTTP 503/502.

    Снимок к этому моменту уже собран: соединение из пула не должно ждать сетевого ответа модели.
    """
    db.close()
    started = time.monotonic()
    try:
        result = explain()
    except ModelError as exc:
        status = 503 if exc.code in UNAVAILABLE_CODES else 502
        log_event(
            log,
            logging.WARNING,
            "ai.explanation",
            kind=kind,
            outcome="error",
            error_code=exc.code,
            duration_ms=_elapsed_ms(started),
        )
        raise HTTPException(status, {"code": exc.code, "message": exc.message}) from exc
    log_event(
        log,
        logging.INFO,
        "ai.explanation",
        kind=kind,
        outcome="ok",
        checks=len(getattr(result, "checks", [])),
        duration_ms=_elapsed_ms(started),
    )
    return result


def _elapsed_ms(started: float) -> int:
    return round((time.monotonic() - started) * MS_PER_SECOND)


@dataclass
class AiScope(OrgContext):
    """Контекст для многостаночного снимка: «видимы» только станки с production.read и ai.ask.

    Сводка дня и дашборд читают область через ctx.machines_with("production.read"). Подставляя этот
    контекст, мы получаем те же числа, но только по станкам, данные которых можно отправить модели,
    без копии логики выборки. Остальные разрешения не меняются.
    """

    def can(self, permission: str, machine_external_id: str | None = None) -> bool:
        allowed = OrgContext.can(self, permission, machine_external_id)
        if permission == "production.read":
            return allowed and OrgContext.can(self, "ai.ask", machine_external_id)
        return allowed


def ai_scope(ctx: OrgContext) -> OrgContext:
    """Сузить область до станков, где разрешены и чтение, и консультация. Нет таких станков — 403."""
    scoped = AiScope(ctx.user, ctx.org, ctx.grants, ctx.machine_area)
    if not ctx.can_any("production.read"):
        raise forbidden("Нет доступа к производственным данным.")
    if not scoped.machines_with("production.read"):
        raise HTTPException(403, {"code": "forbidden", "message": "Недостаточно прав для этого действия."})
    return scoped


def no_history(message: str) -> HTTPException:
    """409 до обращения к модели: объяснять нечего, ответ модели был бы выдумкой."""
    return HTTPException(409, {"code": "no_shift_history", "message": message})
