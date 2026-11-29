/**
 * Четыре карточки показателей экрана 01: выполнение задания, годные, OEE (раскрывает формулу) и брак.
 * Неизвестное — «—», не 0.
 *
 * Происхождение чисел: всё из `metrics` ответа `GET /shifts/{id}/analysis`, считает одна функция
 * `backend/app/shifts/metrics.py::compute`. Интерфейс только форматирует (ADR-0004).
 * Итоговые A/P/Q/OEE, выполнение и недовыпуск есть только у полной смены (закрыта, нет NO_SIGNAL,
 * сводка ОТК `whole_shift`); иначе `null`, причины — в `metrics.incomplete_reasons` (S10: 100 минут
 * без связи — годные видны как наблюдаемые, а итоговый OEE неизвестен).
 */
import { int, pct } from '../../shared/format'
import type { Metrics } from '../../shared/types'
import { rejectShareText, shortfallText } from './shiftView'

export function OverviewKpis({
  mt,
  showFormula,
  onToggleFormula,
}: {
  mt: Metrics
  showFormula: boolean
  onToggleFormula: () => void
}) {
  return (
    <section className="kpis">
      {/* metrics.fulfillment = good / target_good; target_good — shifts.target_good */}
      <div className="kpi">
        <span className="kpi-label">Выполнение задания</span>
        <b className="kpi-value">{pct(mt.fulfillment, 1)}</b>
        <span className="kpi-sub">План {int(mt.target_good)} шт</span>
      </div>
      {/* metrics.good = produced − rejected из quality_summaries (сводка ОТК, не сумма по cycles);
          недовыпуск metrics.shortfall = max(target_good − good, 0) в штуках */}
      <div className="kpi">
        <span className="kpi-label">Годные изделия{!mt.complete && ' (наблюдаемые)'}</span>
        <b className="kpi-value">{int(mt.good)}</b>
        <span className="kpi-sub">{shortfallText(mt.shortfall, mt.overrun)}</span>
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
          disabled={!mt.complete}
        >
          <span className="kpi-label">OEE</span>
          <b className="kpi-value">{pct(mt.oee)}</b>
          <span className="kpi-sub">
            {mt.complete
              ? `${pct(mt.availability, 1)} × ${pct(mt.performance)} × ${pct(mt.quality)}`
              : 'нет полного покрытия'}
          </span>
        </button>
      </div>
      {/* metrics.rejected — quality_summaries.rejected; доля — rejected / produced */}
      <div className="kpi">
        <span className="kpi-label">Брак</span>
        <b className="kpi-value">{int(mt.rejected)} шт</b>
        <span className="kpi-sub">{rejectShareText(mt.rejected, mt.produced)}</span>
      </div>
    </section>
  )
}
