/**
 * Раскрытый расчёт OEE на экране 01: A, P, Q и итог с подставленными числами сервера.
 * Показывается только при полных данных — из неизвестного OEE формулу не собрать.
 */
import { int, minutes, pct } from '../../shared/format'
import type { Metrics } from '../../shared/types'

export function OeeFormula({ metrics }: { metrics: Metrics }) {
  return (
    <section className="formula" aria-label="Расчёт OEE">
      <div>
        <b>Доступность A</b> = время работы / плановое время = {minutes(metrics.run_seconds)} /{' '}
        {minutes(metrics.planned_seconds)} = {pct(metrics.availability, 1)}
      </div>
      <div>
        <b>Производительность P</b> = произведено × идеальное время на изделие / время работы = {int(metrics.produced)}{' '}
        шт × {metrics.ideal_seconds_per_unit} с / {int(metrics.run_seconds)} с = {pct(metrics.performance, 1)}
        <span className="muted">
          {' '}
          (цикл {metrics.ideal_cycle_s} с, гнёзд {metrics.active_cavities})
        </span>
      </div>
      <div>
        <b>Качество Q</b> = годные / произведено = {int(metrics.good)} / {int(metrics.produced)} ={' '}
        {pct(metrics.quality, 1)}
      </div>
      <div>
        <b>OEE</b> = A × P × Q = годные × {metrics.ideal_seconds_per_unit} с / {int(metrics.planned_seconds)} с ={' '}
        {pct(metrics.oee, 1)}
      </div>
    </section>
  )
}
