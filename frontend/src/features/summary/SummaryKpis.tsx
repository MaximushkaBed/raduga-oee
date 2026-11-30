/**
 * Итог дня на экране 16 — четыре числа в одних единицах (станки) и простой: сколько станков работало,
 * сколько не выполнили задание, у скольких нет итога. Под числом — какие именно станки: «2 смены»
 * за день читалось как две смены одного станка, а руководителю нужен ответ «какой станок».
 * Станки без итога — отдельный счётчик: их итог неизвестен, они не «ниже» и не «выше».
 *
 * Происхождение: строки `machines[]` ответа `GET /overview` (`backend/app/reporting/overview.py`), их
 * считает `metrics.py::compute`; «не выполнили» — полные смены с good < shifts.target_good, как
 * `totals.below_target`. `downtime_machine_seconds` — сумма `stop_seconds` (STOP из state_observations):
 * время без связи (NO_SIGNAL) в простой не входит, состояние станка в нём неизвестно.
 */
import { minutes } from '../../shared/format'
import { plural } from '../../shared/plural'
import type { SummaryRow, Totals } from './types'
import { hasNoResult, isBelowTarget, machineTally } from './view'

const machinesText = (n: number) => `${n} ${plural(n, 'станок', 'станка', 'станков')}`

export function SummaryKpis({ totals, rows }: { totals: Totals; rows: SummaryRow[] }) {
  const below = machineTally(rows, isBelowTarget)
  const noResult = machineTally(rows, hasNoResult, true)
  return (
    <section className="kpis summary-kpis" aria-label="Итог дня">
      <div className="kpi">
        <span className="kpi-label">Станки</span>
        <b className="kpi-value">{machinesText(totals.machines)}</b>
        <span className="kpi-sub">{totals.products.join(', ')}</span>
      </div>
      <div className={`kpi${below.count > 0 ? ' kpi-warm' : ''}`}>
        <span className="kpi-label">Не выполнили задание</span>
        <b className="kpi-value">{machinesText(below.count)}</b>
        <span className="kpi-sub">{below.count > 0 ? below.label : 'все станки с итогом выполнили'}</span>
      </div>
      <div className={`kpi${noResult.count > 0 ? ' kpi-neutral' : ''}`}>
        <span className="kpi-label">Без итога</span>
        <b className="kpi-value">{machinesText(noResult.count)}</b>
        <span className="kpi-sub">{noResult.count > 0 ? noResult.label : 'у всех есть итог'}</span>
      </div>
      <div className="kpi">
        <span className="kpi-label">Простой станков</span>
        <b className="kpi-value">{minutes(totals.downtime_machine_seconds)}</b>
        <span className="kpi-sub">сумма по станкам, без времени без связи</span>
      </div>
    </section>
  )
}
