"""Версии учебных наборов и шагов. Старые сессии сохраняют правила закреплённой версии."""

import csv
from dataclasses import dataclass
from io import StringIO
from pathlib import Path

from app.core.config import PARTICIPANT_DIR


@dataclass(frozen=True)
class Dataset:
    """Версия и порядок шагов определяют, какие материалы видит владелец сессии."""

    tour: str
    version: str
    machine: str
    steps: tuple[str, ...]


@dataclass(frozen=True)
class ShiftDataset(Dataset):
    """Для личной смены закреплены исходный комплект CSV и разбираемая остановка."""

    event_record: str
    checksum: str


S01 = ShiftDataset(
    "s01",
    "basic/S01-v1",
    "TPA-01",
    ("Обзор", "Источники", "Решение мастера", "Результат"),
    "S01-D0",
    "7e6fafdb4b0ec7a8714abd8530450580015b72a144ae1b15bf6ba6fa911c8df4",
)
S10 = ShiftDataset(
    "s10",
    "advanced/S10-v1",
    "TPA-02",
    ("Обзор", "Интервал без связи", "Свидетельства остановки"),
    "S10-D2",
    "66dfdae95241646d76aeaf440230d2915f152a3300f52de0e72c157484638307",
)
DAYS21 = Dataset(
    "days21",
    "forecast/21-days-v1",
    "TPA-01",
    ("Условия", "Ход смен", "Прогноз", "Проверка по факту"),
)
BY_TOUR = {d.tour: d for d in (S01, S10, DAYS21)}
BY_VERSION = {d.version: d for d in BY_TOUR.values()}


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


def files(dataset: ShiftDataset) -> list[tuple[str, bytes]]:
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
