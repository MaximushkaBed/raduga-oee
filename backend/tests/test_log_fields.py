"""Проверки границы между прикладным событием и произвольным текстом библиотек."""

import json
import logging

from app.observability.formatter import JsonFormatter


def test_formatter_drops_free_text_and_foreign_event_fields():
    secret = "заметка-мастера-для-проверки"
    formatter = JsonFormatter(service="api", release="test")
    record = logging.LogRecord("httpx", logging.INFO, __file__, 1, "GET /?q=%s", (secret,), None)
    assert secret not in formatter.format(record)
    record.event = "db.integrity_conflict"
    record.fields = {"route": secret, "raw_note": secret, "error_type": "UniqueViolation"}
    encoded = formatter.format(record)
    assert secret not in encoded
    assert json.loads(encoded)["error_type"] == "UniqueViolation"
