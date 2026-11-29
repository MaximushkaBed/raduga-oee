"""Наблюдаемость backend: безопасные JSON-логи и сквозной request_id для HTTP.

Границы: модуль не знает о предметной области и не пишет бизнес-данные — только служебные поля
запроса (метод, шаблон маршрута, статус, длительность) и тип ошибки со стеком без текста.
"""

from .formatter import JsonFormatter, configure_logging, log_event, request_id_var
from .middleware import REQUEST_ID_HEADER, RequestLoggingMiddleware, route_template

__all__ = [
    "REQUEST_ID_HEADER",
    "JsonFormatter",
    "RequestLoggingMiddleware",
    "configure_logging",
    "log_event",
    "request_id_var",
    "route_template",
]
