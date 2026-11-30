"""Версии учебных наборов и шагов. Старые сессии сохраняют правила закреплённой версии."""

import csv
from dataclasses import dataclass
from io import StringIO
from pathlib import Path

from app.core.config import PARTICIPANT_DIR


@dataclass(frozen=True)
class Dataset:
    """Набор, станок и единственная остановка, доступная в учебном адаптере."""

    tour: str
    version: str
    machine: str
    event_record: str
    steps: tuple[str, ...]
    checksum: str


S01 = Dataset(
    "s01",
    "basic/S01-v1",
    "TPA-01",
    "S01-D0",
    ("Обзор", "Источники", "Решение мастера", "Результат"),
    "7e6fafdb4b0ec7a8714abd8530450580015b72a144ae1b15bf6ba6fa911c8df4",
)
S10 = Dataset(
    "s10",
    "advanced/S10-v1",
    "TPA-02",
    "S10-D2",
    ("Обзор", "Интервал без связи", "Свидетельства остановки"),
    "66dfdae95241646d76aeaf440230d2915f152a3300f52de0e72c157484638307",
)
BY_TOUR = {d.tour: d for d in (S01, S10)}
BY_VERSION = {d.version: d for d in (S01, S10)}


class DatasetUnavailable(Exception):
    """Комплект релиза не соответствует версии учебного разбора."""


def _s10_file(path: Path) -> bytes:
    with path.open(encoding="utf-8-sig", newline="") as source:
        reader = csv.reader(source, strict=True)
        header = next(reader, [])
        if "shift_id" not in header or "machine_id" not in header:
            raise DatasetUnavailable("В наборе отсутствуют поля смены.")
        shift, machine = header.index("shift_id"), header.index("machine_id")
        output = StringIO(newline="")
        writer = csv.writer(output)
        writer.writerow(header)
        for row in reader:
            if len(row) != len(header):
                raise DatasetUnavailable("Нарушена структура строки учебного набора.")
            if row[shift] == "S10" and row[machine] == S10.machine:
                writer.writerow(row)
        return output.getvalue().encode("utf-8-sig")


def files(dataset: Dataset) -> list[tuple[str, bytes]]:
    """S01 хранится отдельным комплектом. Из общего advanced берём только строки личной S10."""
    folder = PARTICIPANT_DIR / ("basic/S01" if dataset == S01 else "advanced")
    result = []
    try:
        for name in ("shifts", "states", "cycles", "messages", "notes", "quality", "planned_breaks"):
            path = folder / f"{name}.csv"
            content = path.read_bytes() if dataset == S01 else _s10_file(path)
            result.append((path.name, content))
    except (UnicodeError, csv.Error) as exc:
        raise DatasetUnavailable("Нарушен формат учебного набора.") from exc
    return result
