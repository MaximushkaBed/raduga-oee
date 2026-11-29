"""Границы производственного цикла для приёма данных и расчёта эпизодов смены."""

from datetime import UTC, datetime, timedelta


def cycle_window_error(start: datetime, end: datetime, cycle_end: datetime, duration_s: float) -> str | None:
    """Возвращает поле, из-за которого интервал цикла не помещается в окно, либо None."""
    start, end, cycle_end = start.astimezone(UTC), end.astimezone(UTC), cycle_end.astimezone(UTC)
    if not start < cycle_end <= end:
        return "end"
    try:
        duration = timedelta(seconds=duration_s)
    except (OverflowError, ValueError):
        return "duration_s"
    # Сравниваем интервалы с точностью PostgreSQL до микросекунды. Вычитание огромной
    # длительности непосредственно из timestamp могло бы выйти за диапазон datetime.
    if not timedelta(0) < duration <= cycle_end - start:
        return "duration_s"
    return None
