/**
 * Три карточки итогов дня на экране 16: станки, смены ниже задания, суммарный простой.
 * Смены с неполными данными в «ниже задания» не попадают — об этом сказано в подписи.
 */
import { minutes } from '../../shared/format'
import { plural } from './plural'
import type { Totals } from './types'

export function SummaryKpis({ t }: { t: Totals }) {
  return (
    <section className="kpis kpis-3">
      <div className="kpi">
        <span className="kpi-label">Станки</span>
        <b className="kpi-value">
          {t.machines} {plural(t.machines, 'станок', 'станка', 'станков')}
        </b>
        <span className="kpi-sub">{t.products.join(', ')}</span>
      </div>
      <div className="kpi">
        <span className="kpi-label">Смены ниже задания</span>
        <b className="kpi-value">
          {t.below_target} {plural(t.below_target, 'смена', 'смены', 'смен')}
        </b>
        <span className="kpi-sub">
          из {t.shifts} {plural(t.shifts, 'смены', 'смен', 'смен')}
          {t.incomplete > 0 && ` · ${t.incomplete} с неполными данными не учтены`}
        </span>
      </div>
      <div className="kpi">
        <span className="kpi-label">Суммарный простой станков</span>
        <b className="kpi-value">{minutes(t.downtime_machine_seconds)}</b>
        <span className="kpi-sub">машинные минуты остановок</span>
      </div>
    </section>
  )
}
