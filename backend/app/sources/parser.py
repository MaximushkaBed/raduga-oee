"""Разбор CSV и общие правила значений для потока станка. В этом модуле нет обращений к БД."""

from __future__ import annotations

import csv
import hashlib
import io
import json
import math
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta

from app.shifts.intervals import contains_instant, cycle_window_error, interval_window_error

# Меняем при несовместимом изменении правил разбора CSV или проверки пакета в ingestion.analyze.
PARSER_VERSION = "csv-v5"

# Точный заголовок каждого CSV: схема файла определяется по нему, а не по имени файла.
SCHEMAS: dict[str, list[str]] = {
    "shifts": [
        "machine_id",
        "shift_id",
        "product",
        "start",
        "end",
        "planned_seconds",
        "ideal_cycle_s",
        "active_cavities",
        "target_good",
    ],
    "states": ["machine_id", "shift_id", "record_id", "start", "end", "state"],
    "cycles": ["machine_id", "shift_id", "cycle_no", "end", "duration_s", "produced"],
    "messages": ["machine_id", "shift_id", "record_id", "time", "message"],
    "notes": ["machine_id", "shift_id", "record_id", "start", "end", "comment"],
    "quality": ["machine_id", "shift_id", "scope", "produced", "rejected"],
    "planned_breaks": ["machine_id", "shift_id", "start", "end"],
}
# Схема файла, который не удалось разобрать (пустой, не UTF-8, неизвестный заголовок).
UNKNOWN_SCHEMA = "unknown"
STATES = {"RUN", "STOP", "BREAK", "NO_SIGNAL"}
MAX_INTEGER = 2**31 - 1
FIELD_LENGTHS = {"machine_id": 64, "shift_id": 64, "record_id": 64, "product": 128}
QUALITY_SCOPES = {"whole_shift", "observed_cycles_only"}
# Естественный ключ записи (ADR-0003): по нему повтор отличается от новой записи и от конфликта.
KEY_FIELDS = {
    "shifts": ("machine_id", "shift_id"),
    "states": ("machine_id", "shift_id", "record_id"),
    "cycles": ("machine_id", "shift_id", "cycle_no"),
    "messages": ("machine_id", "shift_id", "record_id"),
    "notes": ("machine_id", "shift_id", "record_id"),
    "quality": ("machine_id", "shift_id"),
    "planned_breaks": ("machine_id", "shift_id", "start"),
}


@dataclass
class Row:
    """Разобранная строка CSV: исходный payload (как пришёл), типизированные значения, ключ и хеш."""

    schema: str
    filename: str
    row_number: int
    payload: dict[str, str]
    parsed: dict
    key: str
    payload_hash: str


@dataclass
class Analysis:
    """Результат разбора и проверки пакета: файлы, строки, ошибки, предупреждения и счётчики по схемам.

    new_rows — только строки, которых ещё нет в источнике; именно их вставляет commit.
    files содержит метаданные всех вложений в исходном порядке, включая нераспознанные.
    """

    files: list[dict] = field(default_factory=list)
    rows: list[Row] = field(default_factory=list)
    errors: list[dict] = field(default_factory=list)
    warnings: list[dict] = field(default_factory=list)
    counts: dict = field(
        default_factory=lambda: defaultdict(lambda: {"rows": 0, "new": 0, "duplicate": 0, "conflict": 0})
    )
    new_rows: list[Row] = field(default_factory=list)
    shifts: list[dict] = field(default_factory=list)

    def report(self) -> dict:
        """Отчёт для экрана preview; commit разрешён только без ошибок и конфликтов."""
        return {
            "parser_version": PARSER_VERSION,
            # Успешная проверка покрывает и совпавшие строки. Поле сохраняет область для
            # просмотра отчёта даже у пакета без единой новой записи.
            "machines": sorted({row.parsed["machine_id"] for row in self.rows}) if not self.errors else None,
            "files": self.files,
            "counts": {k: dict(v) for k, v in self.counts.items()},
            "errors": self.errors,
            "warnings": self.warnings,
            "shifts": self.shifts,
            "can_commit": not self.errors and self._conflicts() == 0,
            "new_records": len(self.new_rows),
        }

    def _conflicts(self) -> int:
        return sum(v["conflict"] for v in self.counts.values())


def sha256_bytes(data: bytes) -> str:
    """SHA-256 байтов, шестнадцатеричной строкой."""
    return hashlib.sha256(data).hexdigest()


def sha256(text: str) -> str:
    """SHA-256 текста в UTF-8, шестнадцатеричной строкой."""
    return sha256_bytes(text.encode("utf-8"))


def canonical_payload(payload: dict) -> str:
    """Канонический JSON строки: хеш не зависит от порядка колонок и пробелов форматирования."""
    return json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def parse_datetime(value: str) -> datetime:
    """Переводит ISO 8601 с явным смещением в UTC. Исходная запись времени остаётся в payload."""
    dt = datetime.fromisoformat(value)
    if dt.tzinfo is None:
        raise ValueError("timezone offset required")
    try:
        return dt.astimezone(UTC)
    except OverflowError:
        # У крайней даты со смещением UTC может оказаться за пределами диапазона datetime.
        raise ValueError("datetime outside UTC range") from None


def add_error(an: Analysis, filename: str | None, row: int | None, fieldname: str | None, code: str):
    """Добавляет ошибку с местом и кодом; значение поля намеренно не включается."""
    an.errors.append({"filename": filename, "row": row, "field": fieldname, "code": code})


def row_window_error(schema: str, values: dict, shift_start: datetime, shift_end: datetime) -> str | None:
    """Поле исходной строки, выходящее за смену. CSV и поток передают уже разобранные значения."""
    if schema in {"states", "planned_breaks", "notes"}:
        return interval_window_error(shift_start, shift_end, values["start"], values["end"])
    if schema == "cycles":
        return cycle_window_error(shift_start, shift_end, values["end"], values["duration_s"])
    if schema == "messages" and not contains_instant(shift_start, shift_end, values["time"]):
        return "time"
    return None


def _representable_shift_rates(shift: dict) -> bool:
    """Проверяет, что норматив допускает конечные коэффициенты и потери для разрешённых измерений."""
    per_unit = shift["ideal_cycle_s"] / shift["active_cavities"]
    if per_unit == 0:
        return False
    # У номера цикла и выпуска за цикл тип INTEGER. Их произведение ограничивает
    # выпуск в live. Самый короткий измеримый RUN длится одну микросекунду.
    max_live_output = MAX_INTEGER * MAX_INTEGER
    fastest_rate = max_live_output * per_unit / timedelta.resolution.total_seconds()
    # Даже если интервалы всех циклов накладываются, сумма их длительностей
    # ограничена числом циклов и окном. Потери эпизода делят эту сумму на норматив.
    window = (shift["end"] - shift["start"]).total_seconds()
    max_duration = max(shift["planned_seconds"], window * MAX_INTEGER)
    return math.isfinite(fastest_rate) and math.isfinite(max_duration / per_unit)


def parse_row(schema: str, raw: dict[str, str], an: Analysis, filename: str, rn: int) -> dict | None:
    """Типизирует и проверяет одну строку схемы; при ошибках пишет их в an и возвращает None.

    rn — номер строки в файле (для потока — номер события). Проверяются обязательность, тип,
    допустимые значения, неотрицательность количеств, end > start и брак не больше выпуска.
    """
    out: dict = {}
    ok = True

    def need(name, conv, check=None, code="invalid_value"):
        """Обязательное поле: conv — преобразование типа, check — правило значения с кодом ошибки code."""
        nonlocal ok
        text = (raw.get(name) or "").strip()
        if text == "":
            add_error(an, filename, rn, name, "required")
            ok = False
            return
        if name in FIELD_LENGTHS and len(text) > FIELD_LENGTHS[name]:
            add_error(an, filename, rn, name, "value_too_long")
            ok = False
            return
        try:
            value = conv(text)
        except (ValueError, TypeError):
            if conv is parse_datetime:
                type_code = "invalid_datetime"
            elif conv in (int, float):
                type_code = "invalid_number"
            else:
                type_code = code
            add_error(an, filename, rn, name, type_code)
            ok = False
            return
        # PostgreSQL INTEGER имеет 32 бита. Ошибку диапазона и нечисловые float
        # показываем рядом с полем CSV уже на preview, пока пакет ещё можно исправить.
        if (conv is float and not math.isfinite(value)) or (
            conv is int and not -MAX_INTEGER - 1 <= value <= MAX_INTEGER
        ):
            add_error(an, filename, rn, name, "invalid_number")
            ok = False
            return
        if check is not None and not check(value):
            add_error(an, filename, rn, name, code)
            ok = False
            return
        out[name] = value

    need("machine_id", str)
    need("shift_id", str)
    if schema == "shifts":
        need("product", str)
        need("start", parse_datetime)
        need("end", parse_datetime)
        need("planned_seconds", int, lambda x: x > 0, "must_be_positive")
        need("ideal_cycle_s", float, lambda x: x > 0, "must_be_positive")
        need("active_cavities", int, lambda x: x > 0, "must_be_positive")
        need("target_good", int, lambda x: x >= 0, "must_be_non_negative")
    elif schema in {"states", "state_changes"}:
        need("record_id", str)
        need("start", parse_datetime)
        if schema == "states":
            need("end", parse_datetime)
        need("state", str, lambda x: x in STATES, "unknown_state")
    elif schema == "cycles":
        need("cycle_no", int, lambda x: x > 0, "must_be_positive")
        need("end", parse_datetime)
        need("duration_s", float, lambda x: x > 0, "must_be_positive")
        need("produced", int, lambda x: x >= 0, "must_be_non_negative")
    elif schema == "messages":
        need("record_id", str)
        need("time", parse_datetime)
        need("message", str)
    elif schema == "notes":
        need("record_id", str)
        need("start", parse_datetime)
        need("end", parse_datetime)
        need("comment", str)
    elif schema == "quality":
        need("scope", str, lambda x: x in QUALITY_SCOPES, "unknown_scope")
        need("produced", int, lambda x: x >= 0, "must_be_non_negative")
        need("rejected", int, lambda x: x >= 0, "must_be_non_negative")
        if ok and out["rejected"] > out["produced"]:
            add_error(an, filename, rn, "rejected", "rejected_exceeds_produced")
            ok = False
    elif schema == "planned_breaks":
        need("start", parse_datetime)
        need("end", parse_datetime)
    elif schema in {"state_ends", "shift_end"}:
        if schema == "state_ends":
            need("record_id", str)
        need("end", parse_datetime)
    if ok and "start" in out and "end" in out and out["end"] <= out["start"]:
        add_error(an, filename, rn, "end", "end_not_after_start")
        ok = False
    if ok and schema == "shifts" and not _representable_shift_rates(out):
        add_error(an, filename, rn, "ideal_cycle_s", "unrepresentable_rate")
        ok = False
    return out if ok else None


def detect_schema(header: list[str]) -> str | None:
    """Схема по точному совпадению заголовка (порядок колонок важен); None — заголовок неизвестен."""
    for name, cols in SCHEMAS.items():
        if header == cols:
            return name
    return None


def parse_files(files: list[tuple[str, bytes]], an: Analysis) -> None:
    """Разбирает файлы пакета (имя, байты) в an.rows; ошибки формата копятся в an, а не прерывают разбор.

    Состояние БД здесь не учитывается — это делает analyze.
    """
    for filename, data in files:
        entry = {
            "filename": filename,
            "schema": UNKNOWN_SCHEMA,
            "sha256": sha256_bytes(data),
            "size_bytes": len(data),
            "rows": 0,
        }
        an.files.append(entry)
        try:
            text = data.decode("utf-8-sig")
        except UnicodeDecodeError:
            add_error(an, filename, None, None, "encoding_not_utf8")
            continue
        if "\x00" in text:
            add_error(an, filename, None, None, "nul_byte")
            continue
        reader = csv.reader(io.StringIO(text, newline=""), strict=True)
        try:
            first_row = next(reader, None)
            if first_row is None:
                add_error(an, filename, None, None, "empty_file")
                continue
            header = [h.strip() for h in first_row]
            schema = detect_schema(header)
            if schema is None:
                add_error(an, filename, 1, None, "unknown_header")
                continue
            entry["schema"] = schema
            # Нумерация как в редакторе: строка 1 — заголовок, первая запись — строка 2.
            for i, values in enumerate(reader, start=2):
                if not any(v.strip() for v in values):
                    continue
                if len(values) != len(header):
                    add_error(an, filename, i, None, "column_count")
                    continue
                raw = dict(zip(header, values, strict=False))
                parsed = parse_row(schema, raw, an, filename, i)
                entry["rows"] += 1
                an.counts[schema]["rows"] += 1
                if parsed is None:
                    continue
                key = "|".join(str(raw[f]).strip() for f in KEY_FIELDS[schema])
                if len(key) > 256:
                    add_error(an, filename, i, None, "record_key_too_long")
                    continue
                an.rows.append(Row(schema, filename, i, raw, parsed, key, sha256(canonical_payload(raw))))
        except csv.Error:
            add_error(an, filename, reader.line_num, None, "invalid_csv")


def machine_ids(files: list[tuple[str, bytes]]) -> set[str]:
    """Станки (machine_id) всех записей пакета — и новых, и совпадающих с принятыми, и с ошибками формата.

    По этому множеству проверяется область импорта (ТЗ production.md, «Конкурентный commit импорта», п. 2):
    пакет из одних повторов чужого станка тоже нельзя принять или узнать его результат. Строки с неверным
    числом колонок не учитываются: значение колонки в них не определено, а пакет всё равно отклонится.
    """
    found: set[str] = set()
    for _filename, data in files:
        try:
            text = data.decode("utf-8-sig")
        except UnicodeDecodeError:
            continue
        if "\x00" in text:
            continue
        try:
            reader = csv.reader(io.StringIO(text, newline=""), strict=True)
            header = [h.strip() for h in next(reader, [])]
            # Заголовки старого архива могут выйти из текущего набора SCHEMAS.
            # Колонка станка остаётся основанием для проверки права при выдаче квитанции.
            if header.count("machine_id") != 1:
                continue
            column = header.index("machine_id")
            for values in reader:
                if len(values) == len(header) and values[column].strip():
                    found.add(values[column].strip())
        except csv.Error:
            continue
    return found
