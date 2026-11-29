/**
 * Раскрытый расчёт OEE на экране 01: A, P, Q и итог с подставленными числами сервера.
 * Показывается только при полных данных — из неизвестного OEE формулу не собрать.
 */
import { int, minutes, pct } from '../../shared/format'
import type { Metrics } from '../../shared/types'

export function OeeFormula({ mt }: { mt: Metrics }) {
  return (
    <section className="formula" aria-label="Расчёт OEE">
      <div>
        <b>Доступность A</b> = время работы / плановое время = {minutes(mt.run_seconds)} / {minutes(mt.planned_seconds)}{' '}
        = {pct(mt.availability, 1)}
      </div>
      <div>
        <b>Производительность P</b> = произведено × идеальное время на изделие / время работы = {int(mt.produced)} шт ×{' '}
        {mt.ideal_seconds_per_unit} с / {int(mt.run_seconds)} с = {pct(mt.performance, 1)}
        <span className="muted">
          {' '}
          (цикл {mt.ideal_cycle_s} с, гнёзд {mt.active_cavities})
        </span>
      </div>
      <div>
        <b>Качество Q</b> = годные / произведено = {int(mt.good)} / {int(mt.produced)} = {pct(mt.quality, 1)}
      </div>
      <div>
        <b>OEE</b> = A × P × Q = годные × {mt.ideal_seconds_per_unit} с / {int(mt.planned_seconds)} с = {pct(mt.oee, 1)}
      </div>
    </section>
  )
}
