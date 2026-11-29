"""Импорт участнических CSV: preview → проверка → явный атомарный commit.

Повторная доставка той же строки не удваивает данные; тот же ключ с иным содержимым — конфликт.
Ошибки указывают файл, строку, поле и код, без раскрытия содержимого строки.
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
REQUIRED_FOR_NEW_SHIFT = ("states", "quality", "cycles")
STATES = {"RUN", "STOP", "BREAK", "NO_SIGNAL"}
QUALITY_SCOPES = {"whole_shift", "observed_cycles_only"}
KEY_FIELDS = {
    "shifts": ("machine_id", "shift_id"),
    "states": ("machine_id", "shift_id", "record_id"),
    "cycles": ("machine_id", "shift_id", "cycle_no"),
    "messages": ("machine_id", "shift_id", "record_id"),
    "notes": ("machine_id", "shift_id", "record_id"),
    "quality": ("machine_id", "shift_id"),
    "planned_breaks": ("machine_id", "shift_id", "start"),
}
# порядок вставки: смены раньше зависимых записей
ORDER = ["shifts", "states", "planned_breaks", "cycles", "messages", "notes", "quality"]


class ImportError_(Exception):
    pass


@dataclass
class Row:
    schema: str
    filename: str
    row_number: int
    payload: dict[str, str]
    parsed: dict
    key: str
    payload_hash: str


@dataclass
class Analysis:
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
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _canonical(payload: dict) -> str:
    return json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def _parse_dt(value: str) -> datetime:
    dt = datetime.fromisoformat(value)
    if dt.tzinfo is None:
        raise ValueError("timezone offset required")
    return dt


def _err(an: Analysis, filename: str, row: int | None, fieldname: str | None, code: str):
    an.errors.append({"filename": filename, "row": row, "field": fieldname, "code": code})


def _parse_row(schema: str, raw: dict[str, str], an: Analysis, filename: str, rn: int) -> dict | None:
    out: dict = {}
    ok = True

    def need(name, conv, check=None, code="invalid_value"):
        nonlocal ok
        v = (raw.get(name) or "").strip()
        if v == "":
            _err(an, filename, rn, name, "required")
            ok = False
            return
        try:
            val = conv(v)
        except (ValueError, TypeError):
            _err(
                an,
                filename,
                rn,
                name,
                "invalid_datetime" if conv is _parse_dt else "invalid_number" if conv in (int, float) else code,
            )
            ok = False
            return
        if check is not None and not check(val):
            _err(an, filename, rn, name, code)
            ok = False
            return
        out[name] = val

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
    for name, cols in SCHEMAS.items():
        if header == cols:
            return name
    return None


def parse_files(files: list[tuple[str, bytes]], an: Analysis) -> None:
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
                "_text": text,
            }
        )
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

    seen: dict[tuple[str, str], Row] = {}
    for row in an.rows:
        c = an.counts[row.schema]
        if row.parsed["machine_id"] not in machines:
            _err(an, row.filename, row.row_number, "machine_id", "unknown_machine")
            continue
        k = (row.schema, row.key)
        prev_hash = existing.get(k)
        if prev_hash is not None:
            if prev_hash == row.payload_hash:
                c["duplicate"] += 1
            else:
                c["conflict"] += 1
                _err(an, row.filename, row.row_number, None, "conflict_existing_key")
            continue
        if k in seen:
            if seen[k].payload_hash == row.payload_hash:
                c["duplicate"] += 1
            else:
                c["conflict"] += 1
                _err(an, row.filename, row.row_number, None, "conflict_in_batch")
            continue
        seen[k] = row
        c["new"] += 1
        an.new_rows.append(row)

    batch_shifts = {(r.parsed["machine_id"], r.parsed["shift_id"]): r for r in an.new_rows if r.schema == "shifts"}
    known_shifts = existing_shifts | set(batch_shifts)
    by_shift: dict[tuple[str, str], dict[str, list[Row]]] = defaultdict(lambda: defaultdict(list))
    for r in an.new_rows:
        sk = (r.parsed["machine_id"], r.parsed["shift_id"])
        if r.schema != "shifts" and sk not in known_shifts:
            _err(an, r.filename, r.row_number, "shift_id", "unknown_shift")
            continue
        if r.schema != "shifts" and sk in existing_shifts and sk not in batch_shifts:
            # Смена уже принята: дописывание исказит её итоги (простой больше плана и т. п.).
            # Обновлённая история загружается отдельным источником (architecture.md, «Импорт»).
            _err(an, r.filename, r.row_number, "shift_id", "shift_already_imported")
            continue
        by_shift[sk][r.schema].append(r)

    for sk, shift_row in batch_shifts.items():
        groups = by_shift.get(sk, {})
        for schema in REQUIRED_FOR_NEW_SHIFT:
            if not groups.get(schema):
                _err(an, shift_row.filename, shift_row.row_number, None, f"missing_{schema}")
        sh = shift_row.parsed
        states = sorted((r.parsed for r in groups.get("states", [])), key=lambda p: p["start"])
        for a, b in zip(states, states[1:], strict=False):
            if b["start"] < a["end"]:
                _err(an, "states", None, "start", f"state_overlap:{sk[1]}")
        if any(p["state"] == "NO_SIGNAL" for p in states):
            an.warnings.append({"shift": sk[1], "machine": sk[0], "code": "no_signal"})
        for r in groups.get("states", []):
            p = r.parsed
            if p["start"] < sh["start"] or p["end"] > sh["end"]:
                _err(an, r.filename, r.row_number, "start", "outside_shift_window")
        quality = groups.get("quality", [])
        cycles = groups.get("cycles", [])
        if quality and cycles:
            q = quality[0].parsed
            total = sum(c.parsed["produced"] for c in cycles)
            if total != q["produced"]:
                an.warnings.append({"shift": sk[1], "machine": sk[0], "code": "cycles_quality_mismatch"})
        an.shifts.append(
            {
                "machine": sk[0],
                "shift": sk[1],
                "status": "new",
                "records": {k: len(v) for k, v in groups.items()},
            }
        )
    for sk, groups in by_shift.items():
        if sk not in batch_shifts:
            an.shifts.append(
                {
                    "machine": sk[0],
                    "shift": sk[1],
                    "status": "existing",
                    "records": {k: len(v) for k, v in groups.items()},
                }
            )
    an.shifts.sort(key=lambda s: (s["shift"], s["machine"]))
    return an


def batch_checksum(files: list[tuple[str, bytes]]) -> str:
    return sha256("\n".join(sorted(hashlib.sha256(d).hexdigest() for _, d in files)))


def create_preview(
    db: Session, org: m.Organization, source: m.DataSource, files: list[tuple[str, bytes]], user_id: str | None
) -> m.ImportBatch:
    an = analyze(db, org, source, files)
    batch = m.ImportBatch(
        organization_id=org.id,
        source_id=source.id,
        status="preview",
        checksum=batch_checksum(files),
        created_by=user_id,
        report=an.report(),
    )
    db.add(batch)
    db.flush()
    for f in an.files:
        db.add(
            m.SourceFile(
                batch_id=batch.id, filename=f["filename"], schema=f["schema"], sha256=f["sha256"], content=f["_text"]
            )
        )
    for f in batch.report["files"]:
        f.pop("_text", None)
    db.commit()
    return batch


def commit_batch(db: Session, org: m.Organization, source: m.DataSource, batch: m.ImportBatch) -> dict:
    """Повторно проверяет пакет по текущему состоянию БД и атомарно добавляет новые записи."""
    if batch.status == "committed":
        return batch.report
    files = [(f.filename, f.content.encode("utf-8")) for f in batch.files]
    an = analyze(db, org, source, files)
    report = an.report()
    for f in report["files"]:
        f.pop("_text", None)
    if an.errors:
        raise ImportError_(json.dumps({"errors": an.errors[:50]}, ensure_ascii=False))

    machines = {mc.external_id: mc for mc in db.scalars(select(m.Machine).where(m.Machine.organization_id == org.id))}
    shift_ids: dict[tuple[str, str], str] = {
        (s.machine.external_id, s.external_id): s.id
        for s in db.scalars(select(m.Shift).where(m.Shift.organization_id == org.id, m.Shift.source_id == source.id))
    }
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
                sk = (p["machine_id"], p["shift_id"])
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
                    db.flush()
                    shift_ids[sk] = sh.id
                    continue
                sid = shift_ids[sk]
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
