"""Временные границы сообщений, циклов и эпизодов производственной смены."""

from datetime import UTC, datetime, timedelta


def contains_instant(start: datetime, end: datetime, instant: datetime) -> bool:
    """Момент на стыке двух смежных интервалов принадлежит интервалу, который открывается."""
    return start.astimezone(UTC) <= instant.astimezone(UTC) < end.astimezone(UTC)


def interval_window_error(shift_start: datetime, shift_end: datetime, start: datetime, end: datetime) -> str | None:
    """Полный интервал записи может совпасть с окном смены. Пустой интервал недопустим."""
    if not shift_start <= start < shift_end:
        return "start"
    if not start < end <= shift_end:
        return "end"
    return None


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
