"""Отчёт аналитики в Word (.docx): текст ИИ по разделам, таблицы фактов и графики.

Документ собирается из тех же фактов, по которым модель писала текст (analytics_report.build_facts), и из
ответа дашборда для графиков, поэтому числа в таблицах, на графиках и в тексте одни и те же.
Графики — PNG через matplotlib (без окна, backend Agg); цвета — палитра интерфейса «как 1С»: красный —
простой и «не выполнено», жёлтый — выделение и выполнение, графит — OEE, серый — неизвестно.
"""

from __future__ import annotations

import io

import matplotlib

matplotlib.use("Agg")  # без графической подсистемы: сервер рисует в память

import matplotlib.pyplot as plt  # noqa: E402
from docx import Document  # noqa: E402
from docx.shared import Cm, Pt, RGBColor  # noqa: E402

# Палитра — значения токенов frontend/src/styles/tokens.css (--stopped, --lime-strong, --ink, --ink-faint, --ok).
RED = "#c62828"
YELLOW = "#f2bf00"
INK = "#202321"
GREY = "#9a9d98"
GREEN = "#4f8a3c"
ORIGIN_COLORS = {"подтвердил мастер": RED, "предложил ИИ": "#f2b6b3", "не разобрано": GREY}
DPI = 160
DOCX_MEDIA = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"


def _png(fig) -> io.BytesIO:
    buf = io.BytesIO()
    fig.savefig(buf, format="png", dpi=DPI, bbox_inches="tight")
    plt.close(fig)
    buf.seek(0)
    return buf


def causes_chart(facts: dict) -> io.BytesIO | None:
    """Причины остановок по минутам — горизонтальные полосы по убыванию (Pareto)."""
    causes = facts["causes"]
    if not causes:
        return None
    labels = [f"{c['title']} ({c['origin']})" for c in causes][::-1]
    values = [c["minutes"] for c in causes][::-1]
    colors = [ORIGIN_COLORS.get(c["origin"], GREY) for c in causes][::-1]
    fig, ax = plt.subplots(figsize=(7, 0.5 + 0.45 * len(causes)))
    bars = ax.barh(labels, values, color=colors)
    ax.bar_label(bars, labels=[f"{v} мин" for v in values], padding=4, fontsize=9)
    ax.set_xlabel("минуты простоя")
    ax.spines[["top", "right"]].set_visible(False)
    ax.set_xlim(0, max(values) * 1.18 or 1)
    return _png(fig)


def heatmap_chart(board: dict) -> io.BytesIO | None:
    """Минуты простоя: строка — смена (по станкам), столбец — час смены. Без связи — штриховка."""
    shifts = sorted(board["shifts"], key=lambda s: s["machine"])
    if not shifts:
        return None
    hours = board["hours"]
    data = [[sec / 60 for sec in s["stop_by_hour"]] for s in shifts]
    fig, ax = plt.subplots(figsize=(7, 0.6 + 0.32 * len(shifts)))
    ax.imshow(data, cmap="Reds", aspect="auto", vmin=0)
    peak = max((v for row in data for v in row), default=0) or 1
    for i, s in enumerate(shifts):
        for h in range(hours):
            minutes = data[i][h]
            if minutes >= 1:
                # на тёмной ячейке — белые цифры, иначе их не прочитать
                color = "white" if minutes > 0.6 * peak else INK
                ax.text(h, i, f"{round(minutes)}", ha="center", va="center", fontsize=8, color=color)
            if s["no_signal_by_hour"][h] > 0:
                ax.add_patch(plt.Rectangle((h - 0.5, i - 0.5), 1, 1, fill=False, hatch="///", edgecolor=GREY))
    ax.set_xticks(range(hours), [f"{h + 1} ч" for h in range(hours)])
    ax.set_yticks(range(len(shifts)), [f"{s['shift']} · {s['machine']}" for s in shifts], fontsize=8)
    ax.set_xlabel("час от начала смены (штриховка — без связи)")
    return _png(fig)


def trend_chart(facts: dict) -> io.BytesIO | None:
    """OEE и выполнение по сменам — отдельная панель на каждый станок в общей шкале."""
    machines = sorted({s["machine"] for s in facts["shifts"]})
    if not machines:
        return None
    fig, axes = plt.subplots(len(machines), 1, figsize=(7, 1.9 * len(machines)), sharey=True, squeeze=False)
    for ax, machine in zip(axes[:, 0], machines, strict=True):
        rows = [s for s in facts["shifts"] if s["machine"] == machine]
        x = range(len(rows))
        oee = [s["oee_pct"] for s in rows]
        ful = [s["fulfillment_pct"] for s in rows]
        # None — разрыв линии: у неполной смены итог неизвестен, это не ноль
        ax.plot(x, [v if v is not None else float("nan") for v in ful], color=YELLOW, marker="o", label="выполнение")
        ax.plot(x, [v if v is not None else float("nan") for v in oee], color=INK, marker="o", label="OEE")
        ax.axhline(100, color=GREEN, linestyle="--", linewidth=1)
        ax.set_xticks(list(x), [s["shift"] for s in rows], fontsize=8)
        ax.set_title(machine, loc="left", fontsize=10)
        ax.set_ylim(0, 110)
        ax.spines[["top", "right"]].set_visible(False)
    axes[0, 0].legend(loc="lower right", fontsize=8)
    fig.tight_layout()
    return _png(fig)


def _fmt(v, unit: str = "") -> str:
    if v is None:
        return "—"
    text = f"{v:.1f}".replace(".", ",") if isinstance(v, float) else str(v)
    return f"{text}{unit}"


def _table(doc, header: list[str], rows: list[list[str]]):
    table = doc.add_table(rows=1, cols=len(header))
    table.style = "Light Grid Accent 1"
    for cell, text in zip(table.rows[0].cells, header, strict=True):
        cell.text = text
    for row in rows:
        cells = table.add_row().cells
        for cell, text in zip(cells, row, strict=True):
            cell.text = text
    return table


def _image(doc, png: io.BytesIO | None) -> None:
    if png is not None:
        doc.add_picture(png, width=Cm(16))


def build_docx(report: dict, board: dict) -> bytes:
    """Документ Word: итог, разделы с текстом ИИ, таблицы и графики, пометка о происхождении текста."""
    facts, text = report["facts"], report["narrative"]
    period = facts["period"]
    doc = Document()
    style = doc.styles["Normal"]
    style.font.name = "Calibri"
    style.font.size = Pt(11)

    doc.add_heading("Отчёт аналитики производства", level=0)
    doc.add_paragraph(
        f"{period['source']} · {period['machine']} · {period['from']} — {period['to']} · "
        f"смен: {period['shifts']}, полных: {period['complete_shifts']}"
    )
    note = doc.add_paragraph()
    run = note.add_run(
        f"Текст подготовлен ИИ ({report['model']}) по данным системы; каждое число в тексте сервер сверил "
        "с данными. Таблицы и графики построены системой. Причина остановки, предложенная ИИ, — предположение "
        "до решения мастера."
    )
    run.italic = True
    run.font.size = Pt(9)
    run.font.color.rgb = RGBColor(0x6D, 0x70, 0x6D)

    doc.add_heading("Главное", level=1)
    doc.add_paragraph(text["summary"])

    t = facts["totals"]
    doc.add_heading("Итоги периода", level=1)
    doc.add_paragraph(text["totals"])
    _table(
        doc,
        ["OEE", "Выполнение", "Простой", "без причины", "только ИИ", "Брак", "Без связи"],
        [
            [
                _fmt(t["oee_pct"], "%"),
                _fmt(t["fulfillment_pct"], "%"),
                _fmt(t["stop_min"], " мин"),
                _fmt(t["unreviewed_min"], " мин"),
                _fmt(t["ai_only_min"], " мин"),
                _fmt(t["reject_pct"], "%"),
                _fmt(t["no_signal_min"], " мин"),
            ]
        ],
    )

    doc.add_heading("Причины остановок", level=1)
    doc.add_paragraph(text["causes"])
    _image(doc, causes_chart(facts))
    _table(
        doc,
        ["Причина", "Кто установил", "Минуты", "Доля простоя", "Случаев", "Смен"],
        [
            [c["title"], c["origin"], str(c["minutes"]), _fmt(c["share_pct"], "%"), str(c["events"]), str(c["shifts"])]
            for c in facts["causes"]
        ],
    )

    doc.add_heading("Когда случаются остановки", level=1)
    doc.add_paragraph(text["timing"])
    _image(doc, heatmap_chart(board))

    doc.add_heading("Как менялись смены", level=1)
    doc.add_paragraph(text["trend"])
    _image(doc, trend_chart(facts))

    doc.add_heading("Станки", level=1)
    notes = {m["machine"]: m["text"] for m in text["machines"]}
    for m in facts["machines"]:
        doc.add_heading(m["machine"], level=2)
        if m["machine"] in notes:
            doc.add_paragraph(notes[m["machine"]])
        _table(
            doc,
            ["OEE", "Выполнение", "Простой", "Смен"],
            [[_fmt(m["oee_pct"], "%"), _fmt(m["fulfillment_pct"], "%"), _fmt(m["stop_min"], " мин"), str(m["shifts"])]],
        )
        for f in m["findings"]:
            doc.add_paragraph(
                f"{f['what']} — чаще всего на {f['from_hour']}–{f['to_hour']}-м часу смены: "
                f"{_fmt(f['share_pct'], '%')} всех минут, в {f['shifts_in_window']} из {f['shifts_total']} смен.",
                style="List Bullet",
            )

    doc.add_heading("Что сделать", level=1)
    for action in text["actions"]:
        doc.add_paragraph(action, style="List Number")

    out = io.BytesIO()
    doc.save(out)
    return out.getvalue()
