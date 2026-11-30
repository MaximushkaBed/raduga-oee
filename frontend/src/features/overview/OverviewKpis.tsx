/**
 * Четыре карточки экрана 01: выполнение задания, годные, OEE (раскрывает формулу) и брак.
 * Числа — `metrics` из `GET /shifts/{id}/analysis`, считает `backend/app/shifts/metrics.py::compute`;
 * интерфейс только форматирует (ADR-0004). Итоговые A/P/Q/OEE и выполнение есть только у полной смены
 * (закрыта, нет NO_SIGNAL, сводка ОТК `whole_shift`), иначе `null` → «—», причины — в `incomplete_reasons`.
 */
import { fulfillmentPercent, int, pct } from '../../shared/format'
import { incompleteTitle } from '../../shared/incomplete'
import type { Metrics } from '../../shared/types'
import { rejectShareText, shortfallText } from './shiftView'

export function OverviewKpis({
  metrics,
  showFormula,
  onToggleFormula,
}: {
  metrics: Metrics
  showFormula: boolean
  onToggleFormula: () => void
}) {
  return (
    <section className="kpis">
      {/* metrics.fulfillment = good / target_good; target_good — shifts.target_good */}
      <div className="kpi">
        <span className="kpi-label">Выполнение задания</span>
        <b className="kpi-value">{fulfillmentPercent(metrics.fulfillment)}</b>
        <span className="kpi-sub">План {int(metrics.target_good)} шт</span>
      </div>
      {/* metrics.good = produced − rejected из quality_summaries (сводка ОТК, не сумма по cycles);
          недовыпуск metrics.shortfall = max(target_good − good, 0) в штуках */}
      <div className="kpi">
        <span className="kpi-label">
          Годные изделия{(metrics.open || metrics.quality_scope === 'observed_cycles_only') && ' (наблюдаемые)'}
        </span>
        <b className="kpi-value">{int(metrics.good)}</b>
        <span className="kpi-sub">{shortfallText(metrics.shortfall, metrics.overrun)}</span>
      </div>
      <div className="kpi">
        {/* metrics.oee = good × ideal_cycle_s / (active_cavities × planned_seconds): good — quality_summaries,
            норматив, гнёзда и плановое время — shifts. A = RUN / план (state_observations),
            P = produced × t_изд / RUN, Q = good / produced; OEE считается напрямую, тождественно A × P × Q.
            Формулу раскрываем только при полных данных: из неизвестного OEE её не собрать */}
        <button
          type="button"
          className="kpi-button"
          onClick={onToggleFormula}
          aria-expanded={showFormula}
          disabled={!metrics.complete}
        >
          <span className="kpi-label">OEE</span>
          <b className="kpi-value">{pct(metrics.oee)}</b>
          <span className="kpi-sub">
            {metrics.complete
              ? `${pct(metrics.availability, 1)} × ${pct(metrics.performance)} × ${pct(metrics.quality)}`
              : metrics.incomplete_reasons.map(incompleteTitle).join(' · ') || 'недостаточно данных'}
          </span>
        </button>
      </div>
      {/* metrics.rejected — quality_summaries.rejected; доля — rejected / produced */}
      <div className="kpi">
        <span className="kpi-label">Брак</span>
        <b className="kpi-value">{int(metrics.rejected)} шт</b>
        <span className="kpi-sub">{rejectShareText(metrics.rejected, metrics.produced)}</span>
      </div>
    </section>
  )
}
