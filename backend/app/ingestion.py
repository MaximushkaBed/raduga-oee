"""Импорт участнических CSV в два шага: preview (разбор и проверка) → явный атомарный commit.

Каждая принятая строка сохраняется как пришла (RawRecord: ключ, файл, номер строки, payload и его SHA-256),
рядом — нормализованные таблицы смены (см. docs/architecture/adr/0003-immutable-source-records.md).
Правила: совпадающий повтор — «дубликат» и пропускается; тот же ключ с иным содержимым — конфликт;
новые строки для уже принятой смены отклоняются. Ошибки указывают файл, строку, поле и код,
но не раскрывают значения из строки.

Модуль не считает показатели (это metrics.py) и не проверяет права пользователя (это делает API);
preview ничего не добавляет в аналитику. Разбор строки (_parse_row) переиспользует поток событий
(streaming.py), чтобы файл, эмулятор и станок проходили одни и те же проверки.
"""

from __future__ import annotations

import csv
import hashlib
import io
import json
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import datetime

from sqlalchemy import select
from sqlalchemy.orm import Session

from . import models as m
from .db import utcnow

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
# Без этих записей итоги новой смены посчитать нельзя: пакет с такой сменой не принимается.
REQUIRED_FOR_NEW_SHIFT = ("states", "quality", "cycles")
STATES = {"RUN", "STOP", "BREAK", "NO_SIGNAL"}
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
# Порядок вставки при commit: смена раньше зависимых записей, которым нужен её id.
ORDER = ["shifts", "states", "planned_breaks", "cycles", "messages", "notes", "quality"]
# Сколько ошибок отдать в тексте ImportError_: полный список уже есть в отчёте preview.
MAX_REPORTED_ERRORS = 50


class ImportError_(Exception):
    """Пакет не прошёл повторную проверку при commit; текст — JSON со списком ошибок.

    Подчёркивание в имени — чтобы не затенять встроенный ImportError.
    """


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


def sha256(text: str) -> str:
    """SHA-256 текста в UTF-8, шестнадцатеричной строкой."""
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _canonical(payload: dict) -> str:
    """Канонический JSON строки: хеш не зависит от порядка колонок и пробелов форматирования."""
    return json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def _parse_dt(value: str) -> datetime:
    """ISO 8601 строго со смещением: время без пояса дало бы тихий сдвиг на 5 часов (ADR-0002)."""
    dt = datetime.fromisoformat(value)
    if dt.tzinfo is None:
        raise ValueError("timezone offset required")
    return dt


def _err(an: Analysis, filename: str, row: int | None, fieldname: str | None, code: str):
    """Добавляет ошибку с местом и кодом; значение поля намеренно не включается."""
    an.errors.append({"filename": filename, "row": row, "field": fieldname, "code": code})


def _parse_row(schema: str, raw: dict[str, str], an: Analysis, filename: str, rn: int) -> dict | None:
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
            _err(an, filename, rn, name, "required")
            ok = False
            return
        try:
            value = conv(text)
        except (ValueError, TypeError):
            if conv is _parse_dt:
                type_code = "invalid_datetime"
            elif conv in (int, float):
                type_code = "invalid_number"
            else:
                type_code = code
            _err(an, filename, rn, name, type_code)
            ok = False
            return
        if check is not None and not check(value):
            _err(an, filename, rn, name, code)
            ok = False
            return
        out[name] = value

    need("machine_id", str)
    need("shift_id", str)
    if schema == "shifts":
        need("product", str)
        need("start", _parse_dt)
        need("end", _parse_dt)
        need("planned_seconds", int, lambda x: x > 0, "must_be_positive")
        need("ideal_cycle_s", float, lambda x: x > 0, "must_be_positive")
        need("active_cavities", int, lambda x: x > 0, "must_be_positive")
        need("target_good", int, lambda x: x >= 0, "must_be_non_negative")
    elif schema == "states":
        need("record_id", str)
        need("start", _parse_dt)
        need("end", _parse_dt)
        need("state", str, lambda x: x in STATES, "unknown_state")
    elif schema == "cycles":
        need("cycle_no", int, lambda x: x > 0, "must_be_positive")
        need("end", _parse_dt)
        need("duration_s", float, lambda x: x > 0, "must_be_positive")
        need("produced", int, lambda x: x >= 0, "must_be_non_negative")
    elif schema == "messages":
        need("record_id", str)
        need("time", _parse_dt)
        need("message", str)
    elif schema == "notes":
        need("record_id", str)
        need("start", _parse_dt)
        need("end", _parse_dt)
        need("comment", str)
    elif schema == "quality":
        need("scope", str, lambda x: x in QUALITY_SCOPES, "unknown_scope")
        need("produced", int, lambda x: x >= 0, "must_be_non_negative")
        need("rejected", int, lambda x: x >= 0, "must_be_non_negative")
        if ok and out["rejected"] > out["produced"]:
            _err(an, filename, rn, "rejected", "rejected_exceeds_produced")
            ok = False
    elif schema == "planned_breaks":
        need("start", _parse_dt)
        need("end", _parse_dt)
    if ok and "start" in out and "end" in out and out["end"] <= out["start"]:
        _err(an, filename, rn, "end", "end_not_after_start")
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
        try:
            text = data.decode("utf-8-sig")
        except UnicodeDecodeError:
            _err(an, filename, None, None, "encoding_not_utf8")
            continue
        reader = csv.reader(io.StringIO(text))
        try:
            header = [h.strip() for h in next(reader)]
        except StopIteration:
            _err(an, filename, None, None, "empty_file")
            continue
        schema = detect_schema(header)
        if schema is None:
            _err(an, filename, 1, None, "unknown_header")
            continue
        an.files.append(
            {
                "filename": filename,
                "schema": schema,
                "sha256": hashlib.sha256(data).hexdigest(),
                "rows": 0,
                "_text": text,  # для SourceFile: commit перепроверяет тот же текст, что видел preview
            }
        )
        # Нумерация как в редакторе: строка 1 — заголовок, первая запись — строка 2.
        for i, values in enumerate(reader, start=2):
            if not any(v.strip() for v in values):
                continue
            if len(values) != len(header):
                _err(an, filename, i, None, "column_count")
                continue
            raw = dict(zip(header, values, strict=False))
            parsed = _parse_row(schema, raw, an, filename, i)
            an.files[-1]["rows"] += 1
            an.counts[schema]["rows"] += 1
            if parsed is None:
                continue
            key = "|".join(str(raw[f]).strip() for f in KEY_FIELDS[schema])
            an.rows.append(Row(schema, filename, i, raw, parsed, key, sha256(_canonical(raw))))


def analyze(db: Session, org: m.Organization, source: m.DataSource, files: list[tuple[str, bytes]]) -> Analysis:
    """Разбирает пакет и сверяет его с уже принятыми записями источника; в БД ничего не пишет.

    Классифицирует каждую строку как новую, дубликат или конфликт (по ключу и хешу — и с БД, и внутри
    пакета), проверяет ссылки на станок и смену, полноту новой смены, пересечения состояний и окно смены.
    Вызывается и для preview, и повторно при commit — уже по текущему состоянию БД.
    """
    an = Analysis()
    parse_files(files, an)

    machines = {mc.external_id: mc for mc in db.scalars(select(m.Machine).where(m.Machine.organization_id == org.id))}
    existing = {
        (r.schema, r.record_key): r.payload_hash
        for r in db.scalars(
            select(m.RawRecord).where(m.RawRecord.organization_id == org.id, m.RawRecord.source_id == source.id)
        )
    }
    existing_shifts = {
        (s.machine.external_id, s.external_id)
        for s in db.scalars(select(m.Shift).where(m.Shift.organization_id == org.id, m.Shift.source_id == source.id))
    }

    # 1. Новая / дубликат / конфликт. Сначала сверка с принятым ранее, затем — внутри самого пакета.
    seen: dict[tuple[str, str], Row] = {}
    for row in an.rows:
        counts = an.counts[row.schema]
        if row.parsed["machine_id"] not in machines:
            _err(an, row.filename, row.row_number, "machine_id", "unknown_machine")
            continue
        record_key = (row.schema, row.key)
        prev_hash = existing.get(record_key)
        if prev_hash is not None:
            if prev_hash == row.payload_hash:
                counts["duplicate"] += 1
            else:
                counts["conflict"] += 1
                _err(an, row.filename, row.row_number, None, "conflict_existing_key")
            continue
        if record_key in seen:
            if seen[record_key].payload_hash == row.payload_hash:
                counts["duplicate"] += 1
            else:
                counts["conflict"] += 1
                _err(an, row.filename, row.row_number, None, "conflict_in_batch")
            continue
        seen[record_key] = row
        counts["new"] += 1
        an.new_rows.append(row)

    # 2. Привязка новых строк к сменам: смена должна быть в пакете или принята ранее.
    batch_shifts = {(r.parsed["machine_id"], r.parsed["shift_id"]): r for r in an.new_rows if r.schema == "shifts"}
    known_shifts = existing_shifts | set(batch_shifts)
    by_shift: dict[tuple[str, str], dict[str, list[Row]]] = defaultdict(lambda: defaultdict(list))
    for r in an.new_rows:
        shift_key = (r.parsed["machine_id"], r.parsed["shift_id"])
        if r.schema != "shifts" and shift_key not in known_shifts:
            _err(an, r.filename, r.row_number, "shift_id", "unknown_shift")
            continue
        if r.schema != "shifts" and shift_key in existing_shifts and shift_key not in batch_shifts:
            # Смена уже принята: дописывание исказит её итоги (простой больше плана и т. п.).
            # Обновлённая история загружается отдельным источником (spec/docs/architecture.md, «Импорт»).
            _err(an, r.filename, r.row_number, "shift_id", "shift_already_imported")
            continue
        by_shift[shift_key][r.schema].append(r)

    # 3. Целостность каждой новой смены целиком: commit не должен оставить «половину смены».
    for shift_key, shift_row in batch_shifts.items():
        machine_ext, shift_ext = shift_key
        groups = by_shift.get(shift_key, {})
        for schema in REQUIRED_FOR_NEW_SHIFT:
            if not groups.get(schema):
                _err(an, shift_row.filename, shift_row.row_number, None, f"missing_{schema}")
        shift_fields = shift_row.parsed
        states = sorted((r.parsed for r in groups.get("states", [])), key=lambda p: p["start"])
        # Записи состояний не должны пересекаться: иначе одна минута попала бы и в RUN, и в STOP.
        for prev_state, next_state in zip(states, states[1:], strict=False):
            if next_state["start"] < prev_state["end"]:
                _err(an, "states", None, "start", f"state_overlap:{shift_ext}")
        # NO_SIGNAL — допустимые данные и предупреждение о полноте, а не ошибка формата.
        if any(p["state"] == "NO_SIGNAL" for p in states):
            an.warnings.append({"shift": shift_ext, "machine": machine_ext, "code": "no_signal"})
        for r in groups.get("states", []):
            p = r.parsed
            if p["start"] < shift_fields["start"] or p["end"] > shift_fields["end"]:
                _err(an, r.filename, r.row_number, "start", "outside_shift_window")
        quality = groups.get("quality", [])
        cycles = groups.get("cycles", [])
        if quality and cycles:
            # Расхождение сводки ОТК с суммой циклов — повод проверить, но не блокировать импорт:
            # в расчёте выпуск всё равно берётся из сводки.
            summary = quality[0].parsed
            total = sum(c.parsed["produced"] for c in cycles)
            if total != summary["produced"]:
                an.warnings.append({"shift": shift_ext, "machine": machine_ext, "code": "cycles_quality_mismatch"})
        an.shifts.append(
            {
                "machine": machine_ext,
                "shift": shift_ext,
                "status": "new",
                "records": {k: len(v) for k, v in groups.items()},
            }
        )
    for shift_key, groups in by_shift.items():
        if shift_key not in batch_shifts:
            an.shifts.append(
                {
                    "machine": shift_key[0],
                    "shift": shift_key[1],
                    "status": "existing",
                    "records": {k: len(v) for k, v in groups.items()},
                }
            )
    an.shifts.sort(key=lambda s: (s["shift"], s["machine"]))
    return an


def batch_checksum(files: list[tuple[str, bytes]]) -> str:
    """Контрольная сумма пакета по содержимому файлов, не зависящая от их порядка и имён."""
    return sha256("\n".join(sorted(hashlib.sha256(d).hexdigest() for _, d in files)))


def create_preview(
    db: Session, org: m.Organization, source: m.DataSource, files: list[tuple[str, bytes]], user_id: str | None
) -> m.ImportBatch:
    """Шаг 1: сохраняет пакет со статусом preview, текстом файлов и отчётом проверки.

    В аналитику ничего не попадает; текст файлов хранится, чтобы commit проверил то же самое.
    """
    an = analyze(db, org, source, files)
    report = an.report()
    # Текст файлов хранится только в SourceFile. В отчёт (JSON-колонка) он не попадает: изменение словаря
    # после записи колонка не отслеживает, поэтому убираем поле до присваивания, а не после.
    report["files"] = [{k: v for k, v in f.items() if k != "_text"} for f in report["files"]]
    batch = m.ImportBatch(
        organization_id=org.id,
        source_id=source.id,
        status="preview",
        checksum=batch_checksum(files),
        created_by=user_id,
        report=report,
    )
    db.add(batch)
    db.flush()
    for f in an.files:
        db.add(
            m.SourceFile(
                batch_id=batch.id, filename=f["filename"], schema=f["schema"], sha256=f["sha256"], content=f["_text"]
            )
        )
    db.commit()
    return batch


def commit_batch(db: Session, org: m.Organization, source: m.DataSource, batch: m.ImportBatch) -> dict:
    """Шаг 2: повторно проверяет пакет по текущему состоянию БД и атомарно добавляет новые записи.

    Повторная проверка нужна, потому что между preview и commit могли принять другой пакет.
    Любая ошибка — ImportError_ и ничего не записано; повторный commit того же пакета возвращает
    прежний отчёт. Вместе с RawRecord создаются нормализованные записи, а STOP — сразу StopEvent.
    """
    if batch.status == "committed":
        return batch.report  # идемпотентность: повторное нажатие «Принять» не удваивает данные
    files = [(f.filename, f.content.encode("utf-8")) for f in batch.files]
    an = analyze(db, org, source, files)
    report = an.report()
    for f in report["files"]:
        f.pop("_text", None)
    if an.errors:
        raise ImportError_(json.dumps({"errors": an.errors[:MAX_REPORTED_ERRORS]}, ensure_ascii=False))

    machines = {mc.external_id: mc for mc in db.scalars(select(m.Machine).where(m.Machine.organization_id == org.id))}
    shift_ids: dict[tuple[str, str], str] = {
        (s.machine.external_id, s.external_id): s.id
        for s in db.scalars(select(m.Shift).where(m.Shift.organization_id == org.id, m.Shift.source_id == source.id))
    }
    # Весь пакет — одна транзакция: ошибка на любой строке откатывает пакет целиком.
    try:
        for schema in ORDER:
            for r in (x for x in an.new_rows if x.schema == schema):
                p = r.parsed
                db.add(
                    m.RawRecord(
                        organization_id=org.id,
                        source_id=source.id,
                        batch_id=batch.id,
                        schema=schema,
                        record_key=r.key,
                        filename=r.filename,
                        row_number=r.row_number,
                        payload=r.payload,
                        payload_hash=r.payload_hash,
                    )
                )
                shift_key = (p["machine_id"], p["shift_id"])
                if schema == "shifts":
                    sh = m.Shift(
                        organization_id=org.id,
                        source_id=source.id,
                        machine_id=machines[p["machine_id"]].id,
                        external_id=p["shift_id"],
                        product=p["product"],
                        start=p["start"],
                        end=p["end"],
                        planned_seconds=p["planned_seconds"],
                        ideal_cycle_s=p["ideal_cycle_s"],
                        active_cavities=p["active_cavities"],
                        target_good=p["target_good"],
                    )
                    db.add(sh)
                    db.flush()  # id смены нужен зависимым записям ниже
                    shift_ids[shift_key] = sh.id
                    continue
                sid = shift_ids[shift_key]
                if schema == "states":
                    db.add(
                        m.StateObservation(
                            shift_id=sid, record_id=p["record_id"], start=p["start"], end=p["end"], state=p["state"]
                        )
                    )
                    if p["state"] == "STOP":
                        db.add(
                            m.StopEvent(
                                organization_id=org.id,
                                source_id=source.id,
                                shift_id=sid,
                                state_record_id=p["record_id"],
                                start=p["start"],
                                end=p["end"],
                            )
                        )
                elif schema == "cycles":
                    db.add(
                        m.Cycle(
                            shift_id=sid,
                            cycle_no=p["cycle_no"],
                            end=p["end"],
                            duration_s=p["duration_s"],
                            produced=p["produced"],
                        )
                    )
                elif schema == "messages":
                    db.add(
                        m.ControllerMessage(
                            shift_id=sid, record_id=p["record_id"], time=p["time"], message=p["message"]
                        )
                    )
                elif schema == "notes":
                    db.add(
                        m.MasterNote(
                            shift_id=sid,
                            record_id=p["record_id"],
                            start=p["start"],
                            end=p["end"],
                            comment=p["comment"],
                            origin="import",
                        )
                    )
                elif schema == "quality":
                    db.add(
                        m.QualitySummary(shift_id=sid, scope=p["scope"], produced=p["produced"], rejected=p["rejected"])
                    )
                elif schema == "planned_breaks":
                    db.add(m.PlannedBreak(shift_id=sid, start=p["start"], end=p["end"]))
        batch.status = "committed"
        batch.committed_at = utcnow()
        batch.report = report
        db.commit()
    except Exception:
        db.rollback()
        raise
    return report
