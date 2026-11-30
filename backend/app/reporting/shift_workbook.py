"""Книга для передачи сменного факта. Значения и ревизии берутся из разбора смены."""

from io import BytesIO

from openpyxl import Workbook
from openpyxl.cell.cell import ILLEGAL_CHARACTERS_RE, Cell
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.worksheet import Worksheet

from app.investigations.policy import CATEGORY_TITLES

XLSX_MEDIA = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
_READINESS = {
    "ready": "Готово к передаче",
    "needs_review": "Требуется разбор",
    "open": "Смена идёт",
    "incomplete": "Неполные данные",
}
_REASONS = {
    "shift_open": "Смена ещё идёт",
    "missing_shift_end": "Нет подтверждения конца смены",
    "planned_time_mismatch": "Плановое время расходится с графиком",
    "state_data_missing": "Есть промежутки без записей состояния",
    "no_signal": "Есть интервалы без связи",
    "quality_missing": "Нет сводки ОТК",
    "quality_partial_scope": "Сводка ОТК охватывает только зарегистрированные циклы",
}


class ShiftWorkbook:
    """Представление одного снимка отчёта в виде двух листов Excel."""

    def __init__(self, report: dict):
        self.report = report

    @staticmethod
    def _row(sheet: Worksheet, *values, header: bool = False):
        # Excel распознаёт начальный знак равенства как формулу даже у комментария мастера.
        # Записываем все строки с явным типом текста, убирая только недопустимые для XML символы.
        cells = []
        for value in values:
            cell = Cell(sheet)
            if isinstance(value, str):
                cell.value = ILLEGAL_CHARACTERS_RE.sub("", value).replace("\ufffe", "").replace("\uffff", "")
                cell.data_type = "s"
            else:
                cell.value = value
            cell.font = Font(name="Arial", size=11, bold=header, color="FFFFFF" if header else "202527")
            cell.alignment = Alignment(vertical="top", wrap_text=True)
            if header:
                cell.fill = PatternFill("solid", fgColor="31564E")
            cells.append(cell)
        sheet.append(cells)

    def render(self) -> bytes:
        """Формирует новый файл, сохраняя пустые значения показателей и актуальные решения."""
        book = Workbook()
        summary = book.active
        summary.title = "Сменный итог"
        ctx, metrics, accounting = self.report["context"], self.report["metrics"], self.report["accounting"]
        observed = "" if metrics["complete"] else " по учтённой части"
        self._row(summary, "Показатель", "Значение", header=True)
        for title, value in (
            ("Смена", ctx["shift"]),
            ("Станок", ctx["machine"]),
            ("Дата смены", ctx["date"]),
            ("Изделие", ctx["product"]),
            ("Источник", ctx["source_title"]),
            ("Код источника", ctx["source"]),
            ("Сформирован", self.report["as_of"]),
            ("Готовность", _READINESS[accounting.readiness]),
            ("Задание, шт", metrics["target_good"]),
            ("Годные" + observed + ", шт", metrics["good"]),
            ("Брак" + observed + ", шт", metrics["rejected"]),
            ("Выпуск" + observed + ", шт", metrics["produced"]),
            ("OEE", metrics["oee"]),
            ("Покрытие данных", metrics["coverage"]),
            (
                "Причины неполноты",
                "\n".join(_REASONS.get(code, code) for code in metrics["incomplete_reasons"]) or None,
            ),
            ("Без связи, мин", metrics["no_signal_seconds"] / 60),
            ("Незавершённые разборы", accounting.pending_events),
        ):
            self._row(summary, title, value)
            if title in ("OEE", "Покрытие данных"):
                summary.cell(summary.max_row, 2).number_format = "0.0%"
        for key, title in {**CATEGORY_TITLES, "pending": "На проверке", "total": "Всего простоя" + observed}.items():
            self._row(summary, title + ", мин", accounting.downtime_by_category_seconds[key] / 60)

        details = book.create_sheet("Подтверждённые остановки")
        self._row(
            details,
            "Запись",
            "Начало",
            "Конец",
            "Простой в плановое время, мин",
            "Причина",
            "Ревизия",
            "Пояснение мастера",
            header=True,
        )
        for event in self.report["events"]:
            if event["review_status"] == "confirmed":
                decision = event["decision"]
                self._row(
                    details,
                    event["record_id"],
                    event["start"],
                    event["end"],
                    event["planned_stop_seconds"] / 60,
                    decision["category_title"],
                    decision["revision"],
                    decision["comment"],
                )
        for sheet, widths in ((summary, (38, 64)), (details, (22, 30, 30, 25, 24, 12, 72))):
            sheet.freeze_panes = "A2"
            for index, width in enumerate(widths, 1):
                sheet.column_dimensions[get_column_letter(index)].width = width
        details.auto_filter.ref = details.dimensions
        stream = BytesIO()
        book.save(stream)
        return stream.getvalue()
