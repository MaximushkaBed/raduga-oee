"""Импорт участнических CSV в два шага: preview (разбор и проверка) → явный атомарный commit.

Каждая принятая строка сохраняется как пришла (RawRecord: ключ, файл, номер строки, payload и его SHA-256),
рядом — нормализованные таблицы смены (см. specs/backend/modules/production.md).
Правила: совпадающий повтор — «дубликат» и пропускается; тот же ключ с иным содержимым — конфликт;
новые строки для уже принятой смены отклоняются. Ошибки указывают файл, строку, поле и код,
но не раскрывают значения из строки.

Модуль не считает показатели (это metrics.py) и не решает, что разрешено пользователю: права проверяет API,
а commit лишь вызывает переданную проверку для множества станков пакета в нужный момент протокола.
Preview ничего не добавляет в аналитику. Разбор строки (parse_row) переиспользует поток событий
(streaming.py), чтобы файл, эмулятор и станок проходили одни и те же проверки.

Конкурентный commit (ТЗ production.md, «Конкурентный commit импорта»): запись фактов источника
сериализуется строчной блокировкой data_source (SELECT … FOR UPDATE), порядок блокировок — источник,
затем пакет. Окончательные счётчики определяет транзакция commit, а не preview.
"""

from __future__ import annotations

import json
from collections import defaultdict
from collections.abc import Callable, Iterable
from dataclasses import dataclass

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.db.models.accounts import Organization
from app.db.models.equipment import Machine
from app.db.models.investigations import MasterNote
from app.db.models.shifts import (
    ControllerMessage,
    Cycle,
    PlannedBreak,
    QualitySummary,
    Shift,
    StateObservation,
    StopEvent,
)
from app.db.models.sources import DataSource, ImportBatch, RawRecord, SourceFile
from app.db.types import utcnow
from app.sources import parser
from app.sources.parser import Analysis, Row, add_error, machine_ids, parse_files, sha256, sha256_bytes

# Без этих записей итоги новой смены посчитать нельзя: пакет с такой сменой не принимается.
REQUIRED_FOR_NEW_SHIFT = ("states", "quality")
# Порядок вставки при commit: смена раньше зависимых записей, которым нужен её id.
ORDER = ["shifts", "states", "planned_breaks", "cycles", "messages", "notes", "quality"]
# Сколько ошибок отдать в тексте ImportError_: полный список уже есть в отчёте preview.
MAX_REPORTED_ERRORS = 50
# Делим большие пакеты на порции для поиска по уникальному индексу raw_records.
KEY_LOOKUP_CHUNK = 500


class ImportError_(Exception):
    """Пакет не прошёл повторную проверку при commit; текст — JSON со списком ошибок.

    Подчёркивание в имени — чтобы не затенять встроенный ImportError.
    """


# Виды источников, в которые принимается CSV: рабочий импорт и витрина (демо-участок, app/demo/floor.py).
# Витрина загружается тем же preview → commit с теми же проверками, но не становится источником
# по умолчанию и не служит шаблоном эмулятора — для этого у неё свой вид.
IMPORTABLE_KINDS = frozenset({"import", "showcase"})


class SourceNotImport(Exception):
    """Архив CSV можно принимать только в файловый источник организации."""


class ImportPreviewOutdated(Exception):
    """Правила проверки пакета изменились или неизвестны для прежнего предпросмотра."""


class BatchNotFound(LookupError):
    """Пакета нет в этой организации. API отвечает тем же 404, что и для чужого пакета (ADR-0007)."""


@dataclass
class CommitResult:
    """Итог commit: пакет, отчёт первого принятия и признак повтора.

    replayed=True — этот вызов ничего не дописал, а вернул сохранённые счётчики первого commit.
    """

    batch: ImportBatch
    report: dict
    replayed: bool


def _existing_hashes(db: Session, org: Organization, source: DataSource, rows: list[Row]) -> dict:
    """Хеши уже принятых записей источника только для ключей пакета: (схема, ключ) → payload_hash.

    Порции IN по уникальному индексу вместо загрузки всех исходных строк источника в Python
    (ТЗ production.md, «Конкурентный commit импорта», п. 3). Выбираются колонки, а не объекты,
    чтобы тысячи RawRecord не оседали в identity map сессии.
    """
    keys_by_schema: dict[str, set[str]] = defaultdict(set)
    for row in rows:
        keys_by_schema[row.schema].add(row.key)
    found: dict[tuple[str, str], str] = {}
    for schema, keys in keys_by_schema.items():
        ordered = sorted(keys)
        for start in range(0, len(ordered), KEY_LOOKUP_CHUNK):
            query = select(RawRecord.record_key, RawRecord.payload_hash).where(
                RawRecord.organization_id == org.id,
                RawRecord.source_id == source.id,
                RawRecord.schema == schema,
                RawRecord.record_key.in_(ordered[start : start + KEY_LOOKUP_CHUNK]),
            )
            for record_key, payload_hash in db.execute(query):
                found[(schema, record_key)] = payload_hash
    return found


def _source_shifts(db: Session, org: Organization, source: DataSource) -> dict[tuple[str, str], str]:
    """Принятые смены источника: (станок, смена) → id; одним запросом, без ленивой загрузки станка на смену."""
    query = (
        select(Machine.external_id, Shift.external_id, Shift.id)
        .join(Machine, Shift.machine_id == Machine.id)
        .where(Shift.organization_id == org.id, Shift.source_id == source.id)
    )
    return {(machine_ext, shift_ext): shift_id for machine_ext, shift_ext, shift_id in db.execute(query)}


def analyze(db: Session, org: Organization, source: DataSource, files: list[tuple[str, bytes]]) -> Analysis:
    """Разбирает пакет и сверяет его с уже принятыми записями источника; в БД ничего не пишет.

    Классифицирует каждую строку как новую, дубликат или конфликт (по ключу и хешу — и с БД, и внутри
    пакета), проверяет ссылки на станок и смену, полноту новой смены, пересечения состояний и окно смены.
    Вызывается и для preview, и повторно при commit — уже по текущему состоянию БД.
    """
    an = Analysis()
    parse_files(files, an)

    machines = {mc.external_id: mc for mc in db.scalars(select(Machine).where(Machine.organization_id == org.id))}
    existing = _existing_hashes(db, org, source, an.rows)
    existing_shifts = set(_source_shifts(db, org, source))

    # 1. Новая / дубликат / конфликт. Сначала сверка с принятым ранее, затем — внутри самого пакета.
    seen: dict[tuple[str, str], Row] = {}
    fact_keys: set[tuple] = set()
    for row in an.rows:
        counts = an.counts[row.schema]
        if row.parsed["machine_id"] not in machines:
            add_error(an, row.filename, row.row_number, "machine_id", "unknown_machine")
            continue
        record_key = (row.schema, row.key)
        prev_hash = existing.get(record_key)
        if prev_hash is not None:
            if prev_hash == row.payload_hash:
                counts["duplicate"] += 1
            else:
                counts["conflict"] += 1
                add_error(an, row.filename, row.row_number, None, "conflict_existing_key")
            continue
        # Номер цикла и момент начала перерыва идентифицируют факт и при разных написаниях в файле.
        fact_key = (row.schema, *(row.parsed[field] for field in parser.KEY_FIELDS[row.schema]))
        if record_key in seen or fact_key in fact_keys:
            if record_key in seen and seen[record_key].payload_hash == row.payload_hash:
                counts["duplicate"] += 1
            else:
                counts["conflict"] += 1
                add_error(an, row.filename, row.row_number, None, "conflict_in_batch")
            continue
        seen[record_key] = row
        fact_keys.add(fact_key)
        counts["new"] += 1
        an.new_rows.append(row)

    # 2. Привязка новых строк к сменам: смена должна быть в пакете или принята ранее.
    batch_shifts = {(r.parsed["machine_id"], r.parsed["shift_id"]): r for r in an.new_rows if r.schema == "shifts"}
    by_shift: dict[tuple[str, str], dict[str, list[Row]]] = defaultdict(lambda: defaultdict(list))
    for r in an.new_rows:
        shift_key = (r.parsed["machine_id"], r.parsed["shift_id"])
        shift_row = batch_shifts.get(shift_key)
        if shift_row is None:
            # К принятой смене можно повторно прислать прежние факты. Такие дубли отсеяны до проверки новых строк.
            code = "shift_already_imported" if shift_key in existing_shifts else "unknown_shift"
            add_error(an, r.filename, r.row_number, "shift_id", code)
            continue
        field = parser.row_window_error(r.schema, r.parsed, shift_row.parsed["start"], shift_row.parsed["end"])
        if field:
            add_error(an, r.filename, r.row_number, field, "outside_shift_window")
        by_shift[shift_key][r.schema].append(r)

    # 3. Целостность каждой новой смены целиком: commit не должен оставить «половину смены».
    has_cycles_file = any(file["schema"] == "cycles" for file in an.files)
    for shift_key, shift_row in batch_shifts.items():
        machine_ext, shift_ext = shift_key
        groups = by_shift.get(shift_key, {})
        for schema in REQUIRED_FOR_NEW_SHIFT:
            if not groups.get(schema):
                add_error(an, shift_row.filename, shift_row.row_number, None, f"missing_{schema}")
        quality = groups.get("quality", [])
        cycles = groups.get("cycles", [])
        # Полный простой даёт ноль циклов. Ноль подтверждает ОТК за всю смену,
        # а наличие файла циклов отличает пустую выгрузку от забытого файла.
        if not cycles and not (
            has_cycles_file
            and quality
            and quality[0].parsed["scope"] == "whole_shift"
            and quality[0].parsed["produced"] == 0
        ):
            add_error(an, shift_row.filename, shift_row.row_number, None, "missing_cycles")
        states = sorted((r.parsed for r in groups.get("states", [])), key=lambda p: p["start"])
        # Записи состояний не должны пересекаться: иначе одна минута попала бы и в RUN, и в STOP.
        for prev_state, next_state in zip(states, states[1:], strict=False):
            if next_state["start"] < prev_state["end"]:
                add_error(an, "states", None, "start", f"state_overlap:{shift_ext}")
        # NO_SIGNAL — допустимые данные и предупреждение о полноте, а не ошибка формата.
        if any(p["state"] == "NO_SIGNAL" for p in states):
            an.warnings.append({"shift": shift_ext, "machine": machine_ext, "code": "no_signal"})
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


def _batch_checksum(digests: Iterable[str]) -> str:
    """Контрольная сумма пакета по содержимому файлов, не зависящая от их порядка и имён."""
    return sha256("\n".join(sorted(digests)))


def create_preview(
    db: Session,
    org: Organization,
    source: DataSource,
    files: list[tuple[str, bytes]],
    user_id: str | None,
    *,
    can_import: Callable[[str], bool] | None = None,
) -> ImportBatch:
    """Шаг 1: сохраняет пакет со статусом preview, исходными байтами всех файлов и отчётом проверки.

    В аналитику ничего не попадает. Байты хранятся только в SourceFile, чтобы commit проверил то же самое;
    в отчёт (JSON) содержимое файлов не попадает.
    """
    if source.kind not in IMPORTABLE_KINDS:
        raise SourceNotImport
    if can_import is not None and any(not can_import(machine) for machine in machine_ids(files)):
        # Для чужого станка даже счётчик совпавших строк раскрывает ранее принятые факты.
        # Сохраняем архив и диагностику формата, без сравнения с производственными данными.
        an = Analysis()
        parse_files(files, an)
        add_error(an, None, None, "machine_id", "machine_outside_scope")
    else:
        an = analyze(db, org, source, files)
    batch = ImportBatch(
        organization_id=org.id,
        source_id=source.id,
        status="preview",
        checksum=_batch_checksum(entry["sha256"] for entry in an.files),
        created_by=user_id,
        report=an.report(),
    )
    db.add(batch)
    db.flush()
    # Сопоставление по позиции, а не по имени: в пакете могут быть одноимённые файлы.
    for position, ((filename, data), entry) in enumerate(zip(files, an.files, strict=True)):
        db.add(
            SourceFile(
                batch_id=batch.id,
                position=position,
                filename=filename,
                schema=entry["schema"],
                sha256=entry["sha256"],
                content_bytes=data,
            )
        )
    db.commit()
    return batch


def _lock_source_and_batch(db: Session, org: Organization, batch_id: str) -> tuple[DataSource, ImportBatch]:
    """Захватывает строку источника пакета, затем сам пакет, и перечитывает их после захвата.

    Порядок «источник → пакет» общий для всех команд, публикующих импортированные факты источника:
    иначе две транзакции могли бы ждать друг друга. Импорт другого источника блокирует свою строку
    и не ждёт этот. В READ COMMITTED каждый запрос после ожидания блокировки видит снимок с уже
    зафиксированным конкурентом. populate_existing нужен потому, что ImportBatch и DataSource могли
    быть загружены этой сессией раньше (до захвата) и остаться в identity map с прежним статусом.
    """
    # Идентификатор источника читается колонкой, а не объектом: identity map здесь не участвует.
    source_id = db.scalar(
        select(ImportBatch.source_id).where(ImportBatch.id == batch_id, ImportBatch.organization_id == org.id)
    )
    if source_id is None:
        raise BatchNotFound(batch_id)
    source = db.scalar(
        select(DataSource)
        .where(DataSource.id == source_id, DataSource.organization_id == org.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    batch = db.scalar(
        select(ImportBatch)
        .where(ImportBatch.id == batch_id, ImportBatch.organization_id == org.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if source is None or batch is None or batch.source_id != source.id:
        raise BatchNotFound(batch_id)
    return source, batch


def _verify_stored_files(batch: ImportBatch, stored: list[SourceFile]) -> None:
    """Отклоняет пакет, если сохранённые байты не совпадают с тем, что проверял preview.

    Сверяются SHA-256 каждого файла и контрольная сумма всего пакета. Так отклоняется и preview старого
    формата, где хранился только текст распознанных файлов, — даже если это подмножество само по себе
    дало бы допустимый импорт.
    """
    if any(file.content_bytes is None for file in stored):
        code = "source_original_unavailable"
    elif any(sha256_bytes(file.content_bytes) != file.sha256 for file in stored):
        code = "file_hash_mismatch"
    elif _batch_checksum(file.sha256 for file in stored) != batch.checksum:
        code = "batch_checksum_mismatch"
    else:
        return
    error = {"filename": None, "row": None, "field": None, "code": code}
    raise ImportError_(json.dumps({"errors": [error]}))


def commit_import(
    db: Session,
    org: Organization,
    batch_id: str,
    authorize: Callable[[set[str]], None] | None = None,
) -> CommitResult:
    """Шаг 2: принимает пакет по batch_id одной транзакцией с защитой от конкурентных commit.

    Протокол (ТЗ production.md, «Конкурентный commit импорта»):
    1. найти источник пакета в организации и взять FOR UPDATE на строку data_source, затем на пакет;
    2. после захвата перечитать пакет и вызвать authorize с множеством станков всех строк пакета,
       включая совпадающие, — до выдачи сохранённого результата (authorize бросает исключение при отказе);
    3. сверить SHA-256 сохранённых байтов каждого файла и контрольную сумму пакета;
    4. для принятого пакета вернуть сохранённый отчёт первого commit с replayed=True;
    5. для нового пакета проверить версию правил предпросмотра, сверить ключи с БД и вставить только новые
       строки. Совпадающие факты дают «0 новых» в собственном отчёте пакета, тот же ключ с иным
       содержимым — ImportError_ с координатами conflict_existing_key, и ничего не записано.

    Любая ошибка откатывает транзакцию и снимает блокировки. authorize=None — служебный вызов без
    пользователя (seed, тесты). BatchNotFound — пакета нет в этой организации.
    """
    try:
        source, batch = _lock_source_and_batch(db, org, batch_id)
        stored = list(batch.files)
        files = [(f.filename, f.content_bytes) for f in stored if f.content_bytes is not None]
        if authorize is not None:
            authorize(machine_ids(files))
        _verify_stored_files(batch, stored)
        if batch.status == "committed":
            report = batch.report
            # Записывать нечего; commit завершает транзакцию и снимает блокировку источника.
            # expire_on_commit=False (db.py) оставляет атрибуты пакета читаемыми.
            db.commit()
            return CommitResult(batch, report, replayed=True)
        if source.kind not in IMPORTABLE_KINDS:
            raise SourceNotImport
        # Старой квитанции версия не нужна. Новый приём допускается только по правилам, которые видел мастер.
        if (batch.report or {}).get("parser_version") != parser.PARSER_VERSION:
            raise ImportPreviewOutdated
        an = analyze(db, org, source, files)
        report = an.report()
        if an.errors:
            raise ImportError_(json.dumps({"errors": an.errors[:MAX_REPORTED_ERRORS]}, ensure_ascii=False))
        _insert_new_rows(db, org, source, batch, an)
        batch.status = "committed"
        batch.committed_at = utcnow()
        batch.report = report
        db.commit()
    except IntegrityError as exc:
        # Все commit импорта сериализованы блокировкой источника, поэтому нарушение уникальности здесь
        # означает запись в источник в обход протокола. Ответ — отклонение пакета (409), а не 500;
        # повторный commit перечитает принятые факты и классифицирует их заново.
        db.rollback()
        if getattr(exc.orig, "sqlstate", None) != "23505":
            raise
        error = {"filename": None, "row": None, "field": None, "code": "concurrent_write_conflict"}
        raise ImportError_(json.dumps({"errors": [error]}, ensure_ascii=False)) from exc
    except BaseException:
        db.rollback()
        raise
    return CommitResult(batch, report, replayed=False)


def commit_batch(db: Session, org: Organization, source: DataSource, batch: ImportBatch) -> dict:
    """Прежняя точка входа commit для служебного кода (seed, тесты): commit_import без проверки прав.

    Возвращает отчёт пакета; для уже принятого — сохранённый отчёт первого commit. Переданный объект
    batch используется только ради id: состояние перечитывается после захвата блокировки.
    """
    if batch.organization_id != org.id or batch.source_id != source.id:
        raise BatchNotFound(batch.id)
    return commit_import(db, org, batch.id).report


def _insert_new_rows(db: Session, org: Organization, source: DataSource, batch: ImportBatch, an: Analysis) -> None:
    """Вставляет новые строки пакета: RawRecord и нормализованные записи, для STOP — сразу StopEvent.

    Вызывается под блокировкой источника; фиксацию делает commit_import, весь пакет — одна транзакция.
    """
    machines = {mc.external_id: mc for mc in db.scalars(select(Machine).where(Machine.organization_id == org.id))}
    shift_ids = _source_shifts(db, org, source)
    for schema in ORDER:
        for r in (x for x in an.new_rows if x.schema == schema):
            p = r.parsed
            db.add(
                RawRecord(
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
                sh = Shift(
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
                    StateObservation(
                        shift_id=sid, record_id=p["record_id"], start=p["start"], end=p["end"], state=p["state"]
                    )
                )
                if p["state"] == "STOP":
                    db.add(
                        StopEvent(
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
                    Cycle(
                        shift_id=sid,
                        cycle_no=p["cycle_no"],
                        end=p["end"],
                        duration_s=p["duration_s"],
                        produced=p["produced"],
                    )
                )
            elif schema == "messages":
                db.add(ControllerMessage(shift_id=sid, record_id=p["record_id"], time=p["time"], message=p["message"]))
            elif schema == "notes":
                db.add(
                    MasterNote(
                        shift_id=sid,
                        record_id=p["record_id"],
                        start=p["start"],
                        end=p["end"],
                        comment=p["comment"],
                        origin="import",
                    )
                )
            elif schema == "quality":
                db.add(QualitySummary(shift_id=sid, scope=p["scope"], produced=p["produced"], rejected=p["rejected"]))
            elif schema == "planned_breaks":
                db.add(PlannedBreak(shift_id=sid, start=p["start"], end=p["end"]))
