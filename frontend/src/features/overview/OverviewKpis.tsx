/**
 * Четыре карточки показателей экрана 01: выполнение задания, годные, OEE (раскрывает формулу) и брак.
 * Неизвестное — «—», не 0.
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
      <div className="kpi">
        <span className="kpi-label">Выполнение задания</span>
        <b className="kpi-value">{pct(mt.fulfillment, 1)}</b>
        <span className="kpi-sub">План {int(mt.target_good)} шт</span>
      </div>
      <div className="kpi">
        <span className="kpi-label">Годные изделия{!mt.complete && ' (наблюдаемые)'}</span>
        <b className="kpi-value">{int(mt.good)}</b>
        <span className="kpi-sub">{shortfallText(mt.shortfall, mt.overrun)}</span>
      </div>
      <div className="kpi">
        {/* формулу раскрываем только при полных данных: из неизвестного OEE её не собрать */}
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
      <div className="kpi">
        <span className="kpi-label">Брак</span>
        <b className="kpi-value">{int(mt.rejected)} шт</b>
        <span className="kpi-sub">{rejectShareText(mt.rejected, mt.produced)}</span>
      </div>
    </section>
  )
}
