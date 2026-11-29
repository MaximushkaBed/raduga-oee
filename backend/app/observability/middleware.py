"""ASGI-прослойка запроса: серверный request_id и одно событие http.request на каждый HTTP-запрос.

id генерирует сервер; присланный клиентом X-Request-ID не принимается — иначе клиент мог бы
подставить чужой id или произвольную строку в логи. Тот же id уходит в заголовок X-Request-ID
и в конверт ошибки (через request.state.request_id). В событие попадают только метод, шаблон
маршрута, статус и длительность: путь с параметрами, query, cookie и тело не пишутся.
"""

from __future__ import annotations

import logging
import time
import uuid

from starlette.datastructures import MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from .formatter import log_event, request_id_var

REQUEST_ID_HEADER = "X-Request-ID"
_KNOWN_METHODS = frozenset({"GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"})

log = logging.getLogger("raduga.http")


def route_template(scope: Scope) -> str | None:
    """Шаблон выбранного маршрута ("/api/v1/organizations/{org_slug}/..."); None — маршрут не найден."""
    # Router кладёт выбранный маршрут в общий scope; у APIRoute из APIRouter(prefix=...) шаблон полный
    route = scope.get("route")
    if route is None:
        return None
    return getattr(route, "path_format", None) or getattr(route, "path", None)


class RequestLoggingMiddleware:
    """Чистая ASGI-прослойка (не BaseHTTPMiddleware): не буферизует ответ и не ломает contextvars."""

    def __init__(self, app: ASGIApp):
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        request_id = uuid.uuid4().hex
        # scope["state"] — то, что обработчики видят как request.state, включая обработчик 500
        # в ServerErrorMiddleware снаружи этой прослойки (contextvar к тому моменту уже сброшен)
        scope.setdefault("state", {})["request_id"] = request_id
        token = request_id_var.set(request_id)
        started = time.perf_counter()
        status: int | None = None

        async def send_with_id(message: Message) -> None:
            nonlocal status
            if message["type"] == "http.response.start":
                status = message["status"]
                MutableHeaders(scope=message)[REQUEST_ID_HEADER] = request_id  # заменяет, а не дублирует
            await send(message)

        error: Exception | None = None
        try:
            await self.app(scope, receive, send_with_id)
        except Exception as exc:
            error = exc
            raise  # ответ 500 соберёт ServerErrorMiddleware, исключение увидит и сервер
        finally:
            method = scope["method"] if scope["method"] in _KNOWN_METHODS else "OTHER"
            if error is not None and status is None:
                status = 500  # ответ ещё не начат: клиент получит 500 от внешнего обработчика
            log_event(
                log,
                logging.ERROR if error is not None or (status or 0) >= 500 else logging.INFO,
                "http.request",
                exc=error,
                method=method,
                route=route_template(scope),
                status=status,
                duration_ms=round((time.perf_counter() - started) * 1000, 1),
            )
            request_id_var.reset(token)
