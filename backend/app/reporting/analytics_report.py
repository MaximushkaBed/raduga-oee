"""Отчёт ИИ по вкладке «Аналитика»: подробный разбор дашборда словами и с цифрами — в окне и в Word.

Граница ответственности (AGENTS.md: числа считает только backend, модель интерпретирует):
- факты отчёта (`facts`) собирает сервер из того же `analytics_dashboard`, что рисует экран, уже в единицах
  экрана — проценты с одним знаком, минуты целыми; модель получает только их;
- модель пишет связный текст по разделам и может цитировать числа, но не считать новые: сервер находит
  каждое число в тексте и сверяет его с фактами. Число не из фактов — ответ отклоняется (одна повторная
  попытка с перечнем отклонённых чисел), а не исправляется молча;
- права — как у пояснения аналитики: в снимок входят только станки с production.read и ai.ask (ai_scope).
"""

from __future__ import annotations

import re
from datetime import UTC, datetime

from pydantic import BaseModel, Field, ValidationError
from sqlalchemy.orm import Session

from app.accounts.auth import OrgContext
from app.db.models.sources import DataSource
from app.llm import provider
from app.llm.port import ModelError
from app.reporting.dashboard import analytics_dashboard
from app.reporting.explanations import ai_scope, no_history
from app.reporting.machine_history import visible_machine

TEXT_LIMIT = 1600
MAX_ACTIONS = 5
MAX_TOKENS = 6000
# Числа до 31 разрешены всегда: номера часов смены («2-й час»), дней и смен (S01) — это подписи, а не расчёты.
FREE_INTEGERS = 31
NUMBER = re.compile(r"\d+(?:[.,]\d+)?")
STATE_TITLES = {"STOP": "Остановки", "NO_SIGNAL": "Потери связи"}
ORIGIN_TITLES = {"master": "подтвердил мастер", "ai": "предложил ИИ", "unreviewed": "не разобрано"}

INSTRUCTIONS = """Ты аналитик производства. Напиши по-русски понятный отчёт для начальника участка литья пластмасс
по данным вкладки «Аналитика». Данные — в JSON facts: итоги периода, причины остановок (минуты и доля
простоя, кто установил причину), часы смены с наибольшим простоем, смены по порядку, станки и их
повторяющиеся закономерности.

Правила:
- Пиши числа по-русски: десятичная запятая (79,6%, а не 79.6%), даты словами («1–5 ноября 2026»).
- Используй только числа из facts и в том же виде (79,6%, 431 мин). Не складывай, не дели, не округляй
  заново и не придумывай новых чисел — сервер проверит каждое число.
- Пиши связно и конкретно: что хорошо, что плохо, где и когда теряем, на каком станке. Без общих советов
  вроде «внедрите TPM».
- «не разобрано» — причина неизвестна: так и скажи и предложи разобрать остановки. Причину от ИИ называй
  предположением, которое ждёт мастера. Неполные смены (без связи) — данные неизвестны, а не плохая работа.
- Совпадение по времени не доказывает причину: формулируй как закономерность, которую стоит проверить.
- actions — от одного до пяти конкретных шагов: что проверить, на каком станке, в каком часу смены.
"""


class MachineNote(BaseModel, extra="forbid"):
    machine: str
    text: str = Field(min_length=1, max_length=TEXT_LIMIT)


class ReportNarrative(BaseModel, extra="forbid"):
    """Текст отчёта по разделам. Формулировки — модели, числа — только из фактов (проверка сервера)."""

    summary: str = Field(min_length=1, max_length=TEXT_LIMIT, description="Главное за период в 3–5 предложениях.")
    totals: str = Field(min_length=1, max_length=TEXT_LIMIT, description="Итоги: OEE, выполнение, простой, брак.")
    causes: str = Field(min_length=1, max_length=TEXT_LIMIT, description="Причины остановок по минутам.")
    timing: str = Field(min_length=1, max_length=TEXT_LIMIT, description="Когда случаются остановки.")
    trend: str = Field(min_length=1, max_length=TEXT_LIMIT, description="Как менялись смены.")
    machines: list[MachineNote]
    actions: list[str] = Field(min_length=1, max_length=MAX_ACTIONS)


def _r1(x: float | None) -> float | None:
    return None if x is None else round(100 * x, 1)


def _min(seconds: float) -> int:
    return round(seconds / 60)


def build_facts(board: dict, source_title: str) -> dict:
    """Факты отчёта в единицах экрана из ответа дашборда. Отсюда — и текст модели, и таблицы Word."""
    t = board["totals"]
    shifts = board["shifts"]
    dates = sorted(s["date"] for s in shifts)
    hours: dict[str, list[float]] = {}
    for s in shifts:
        row = hours.setdefault(s["machine"], [0.0] * board["hours"])
        for h, sec in enumerate(s["stop_by_hour"]):
            row[h] += sec
    peak = [
        {"machine": m, "hour": h + 1, "stop_min": _min(sec)}
        for m, row in sorted(hours.items())
        for h, sec in sorted(enumerate(row), key=lambda x: -x[1])[:3]
        if sec >= 60
    ]
    return {
        "period": {
            "source": source_title,
            "machine": board["machine"] or "все станки",
            "from": dates[0] if dates else None,
            "to": dates[-1] if dates else None,
            "shifts": t["shifts"],
            "complete_shifts": t["complete_shifts"],
            "hours_in_shift": board["hours"],
        },
        "totals": {
            "oee_pct": _r1(t["oee"]),
            "fulfillment_pct": _r1(t["fulfillment"]),
            "reject_pct": _r1(t["reject_share"]),
            "stop_min": _min(t["stop_seconds"]),
            "unreviewed_min": _min(t["unreviewed_stop_seconds"]),
            "ai_only_min": _min(t["ai_stop_seconds"]),
            "no_signal_min": _min(t["no_signal_seconds"]),
        },
        "causes": [
            {
                "title": c["title"],
                "origin": ORIGIN_TITLES[c["origin"]],
                "minutes": _min(c["seconds"]),
                "share_pct": _r1(c["share"]),
                "events": c["events"],
                "shifts": len(c["shift_ids"]),
            }
            for c in board["pareto"]["items"]
        ],
        "peak_hours": peak,
        "shifts": [
            {
                "machine": s["machine"],
                "shift": s["shift"],
                "date": s["date"],
                "complete": s["complete"],
                "oee_pct": _r1(s["oee"]),
                "fulfillment_pct": _r1(s["fulfillment"]),
                "stop_min": _min(s["stop_seconds"]),
            }
            for s in shifts
        ],
        "machines": [
            {
                "machine": c["machine"],
                "shifts": c["shifts"],
                "oee_pct": _r1(c["oee"]),
                "fulfillment_pct": _r1(c["fulfillment"]),
                "stop_min": _min(c["stop_seconds"]),
                "top_causes": [
                    {"title": x["title"], "origin": ORIGIN_TITLES[x["origin"]], "minutes": _min(x["seconds"])}
                    for x in c["top_causes"]
                ],
                "findings": [
                    {
                        "what": STATE_TITLES[f["state"]],
                        "from_hour": f["from_hour"],
                        "to_hour": f["to_hour"],
                        "share_pct": _r1(f["share"]),
                        "shifts_in_window": f["shifts_in_window"],
                        "shifts_total": f["shifts_total"],
                    }
                    for f in c["findings"]
                ],
            }
            for c in board["machine_cards"]
        ],
    }


def _numbers(node, out: set[float]) -> set[float]:
    """Все числа фактов, включая части дат (2026-11-01 → 2026, 11, 1): дату модель может назвать словами."""
    if isinstance(node, bool) or node is None:
        return out
    if isinstance(node, int | float):
        # только то же значение (с одним знаком, как на экране): «80%» вместо 79,6% — уже другое число
        out.update({float(node), round(float(node), 1)})
    elif isinstance(node, str):
        out.update(float(n.replace(",", ".")) for n in NUMBER.findall(node))
    elif isinstance(node, dict):
        for v in node.values():
            _numbers(v, out)
    elif isinstance(node, list):
        for v in node:
            _numbers(v, out)
    return out


def foreign_numbers(narrative: ReportNarrative, facts: dict) -> list[str]:
    """Числа текста, которых нет в фактах (кроме подписей до FREE_INTEGERS). Пусто — текст можно показывать."""
    allowed = _numbers(facts, set())
    texts = [narrative.summary, narrative.totals, narrative.causes, narrative.timing, narrative.trend]
    texts += [m.text for m in narrative.machines] + narrative.actions
    bad = []
    for text in texts:
        for raw in NUMBER.findall(text):
            value = float(raw.replace(",", "."))
            if value.is_integer() and value <= FREE_INTEGERS:
                continue
            if not any(abs(value - a) < 0.051 for a in allowed):
                bad.append(raw)
    return sorted(set(bad))


def _inline(node, defs: dict):
    """Подставить $ref из $defs: провайдеры моделей надёжнее понимают схему без ссылок."""
    if isinstance(node, dict):
        if "$ref" in node:
            return _inline(defs[node["$ref"].rsplit("/", 1)[-1]], defs)
        return {k: _inline(v, defs) for k, v in node.items() if k not in ("$defs", "title")}
    if isinstance(node, list):
        return [_inline(v, defs) for v in node]
    return node


def _schema() -> dict:
    """JSON Schema ответа модели из той же pydantic-модели, что проверяет ответ (без $ref)."""
    raw = ReportNarrative.model_json_schema()
    return _inline(raw, raw.get("$defs", {}))


class ReportSnapshot:
    """Факты одного отчёта; вызов модели — без открытого соединения с БД (answer_offline)."""

    def __init__(self, facts: dict, source: str, machine: str | None, board: dict):
        self.facts = facts
        self.board = board
        self.source = source
        self.machine = machine

    def write(self) -> dict:
        """Текст модели по фактам; число не из фактов — одна повторная попытка, затем отказ (502)."""
        model = provider.get_model()
        payload: dict = {"facts": self.facts}
        for _attempt in range(2):
            reply = model.generate(
                name="analytics_report",
                schema=_schema(),
                instructions=INSTRUCTIONS,
                payload=payload,
                max_tokens=MAX_TOKENS,
            )
            try:
                narrative = ReportNarrative.model_validate(reply.data)
            except ValidationError as exc:
                raise ModelError("invalid_output", "Ответ модели не соответствует формату отчёта.") from exc
            bad = foreign_numbers(narrative, self.facts)
            if not bad:
                return {
                    "source": self.source,
                    "machine": self.machine,
                    "generated_at": datetime.now(UTC).isoformat(),
                    "model": reply.model,
                    "facts": self.facts,
                    "narrative": narrative.model_dump(),
                }
            # модель увидит, какие числа отклонены, и перепишет текст только по фактам
            payload = {"facts": self.facts, "rejected_numbers": bad, "note": "Этих чисел нет в facts — убери их."}
        raise ModelError("invalid_output", "ИИ использовал числа, которых нет в данных. Попробуйте ещё раз.")


def report_snapshot(
    db: Session, ctx: OrgContext, source: DataSource, machine_external_id: str | None
) -> ReportSnapshot:
    """Факты для отчёта по тем же правилам прав, что пояснение аналитики (станок вне области — 404)."""
    if machine_external_id is not None:
        visible_machine(db, ctx, machine_external_id)
        ctx.require("ai.ask", machine_external_id)
    board = analytics_dashboard(db, ai_scope(ctx), source, machine_external_id)
    if not board["shifts"]:
        raise no_history("В источнике ещё нет смен доступных станков.")
    return ReportSnapshot(build_facts(board, source.title), source.slug, machine_external_id, board)
