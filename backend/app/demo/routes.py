"""POST /api/v1/demo/session — учебный вход мастером, руководителем или администратором без пароля (только DEMO_MODE=on).

Правила и границы — в app/accounts/demo_accounts.py. Здесь транспорт: проверка DEMO_MODE раньше любого
разбора тела (иначе 422 выдал бы существование маршрута), строгий JSON и штатные выход/вход.
"""

from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, HTTPException, Request, Response
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, ConfigDict, ValidationError

from app.accounts import demo_accounts
from app.accounts.auth import COOKIE, create_session, set_session_cookie
from app.core.config import API_PREFIX
from app.db.session import session_factory

router = APIRouter(prefix=API_PREFIX)

# Тело учебного входа короткое; больше — не наш клиент, разбирать не нужно.
MAX_BODY_BYTES = 1024


class DemoSessionIn(BaseModel):
    """Только ключ роли: логин, организацию и область клиент выбрать не может (лишние поля — 422)."""

    model_config = ConfigDict(extra="forbid")
    role: Literal["master", "manager", "admin"]


def _not_found() -> HTTPException:
    # тот же ответ, что у неизвестного API-маршрута в main.py
    return HTTPException(404, {"code": "not_found", "message": "Маршрут не найден."})


def _invalid() -> HTTPException:
    return HTTPException(422, {"code": "validation_error", "message": "Укажите роль: master, manager или admin."})


def _switch(old_token: str | None, role: str) -> str:
    """Проверяет эталонный доступ, закрывает прежнюю сессию этого браузера и открывает новую; токен — только в cookie."""
    with session_factory()() as db:
        try:
            user = demo_accounts.resolve_account(db, role)
        except demo_accounts.RoleSwitchUnavailable as exc:
            status = 503 if exc.code == "demo_not_ready" else 409
            raise HTTPException(status, {"code": exc.code, "message": exc.message}) from None
        return create_session(db, user, replace_token=old_token)


@router.post(
    "/demo/session",
    openapi_extra={
        "requestBody": {
            "required": True,
            "content": {"application/json": {"schema": DemoSessionIn.model_json_schema()}},
        }
    },
)
async def demo_session(request: Request, response: Response):
    """Учебный вход: {"role": "master" | "manager" | "admin"} → cookie штатной сессии учётки учебной организации.

    Профиль manager открывает обзор учебного производства, admin управляет участниками и источниками.
    Повторный вход восстанавливает назначения выбранного профиля.
    Доступно без входа и только при DEMO_MODE=on, иначе 404. 422 — не JSON или не та роль;
    503 demo_not_ready — учётка не создана seed-командой; 409 demo_unavailable — учётка или организация
    не соответствуют эталону. Выход — обычный POST /auth/logout.
    """
    if not demo_accounts.demo_mode_enabled():
        raise _not_found()
    if request.headers.get("content-type", "").partition(";")[0].strip().lower() != "application/json":
        raise _invalid()
    raw = bytearray()
    async for chunk in request.stream():
        if len(raw) + len(chunk) > MAX_BODY_BYTES:
            raise _invalid()
        raw.extend(chunk)
    try:
        body = DemoSessionIn.model_validate_json(raw)
    except ValidationError:
        raise _invalid() from None
    # синхронная БД — в пуле потоков, как у обычных sync-эндпоинтов FastAPI
    token = await run_in_threadpool(_switch, request.cookies.get(COOKIE), body.role)
    set_session_cookie(response, token)
    return {"ok": True, "role": body.role, "organization": demo_accounts.ROLE_SWITCH_ORG}
