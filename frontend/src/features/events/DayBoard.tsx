/**
 * Шапка разбора остановок за день: выбор дня и ряд итогов, как на «Обзоре производства за день».
 * Источник — тот же `GET /overview?source&date` (features/summary/types.ts): число станков, простой и
 * остановки на проверке посчитаны сервером по всем доступным сменам дня, а не по строкам очереди, которая
 * отфильтрована по статусу и показала бы только часть.
 */
import { useNavigate } from 'react-router-dom'
import { qs } from '../../shared/api'
import { date, minutes } from '../../shared/format'
import { plural } from '../../shared/plural'
import type { Summary } from '../summary/types'

/** Выбор дня: очередь переключается на все смены другого дня того же источника. */
export function DaySwitcher({ summary, source, day }: { summary: Summary; source: string; day: string }) {
  const navigate = useNavigate()
  const dates = summary.context.dates
  if (dates.length < 2) return null
  return (
    <label className="select">
      <span className="sr-only">День для разбора</span>
      <select
        value={day}
        onChange={(e) => navigate(`/events${qs({ source, date: e.target.value, status: 'pending' })}`)}
      >
        {dates.map((d) => (
          <option key={d} value={d}>
            {date(d)}
          </option>
        ))}
      </select>
    </label>
  )
}

/** Итоги дня тем же рядом карточек, что на разборе смены. */
export function DayKpis({ summary }: { summary: Summary }) {
  const t = summary.totals
  const pending = summary.pending_events.count
  return (
    <section className="kpis kpis-3 events-kpis" aria-label="Итоги дня">
      {/* totals.machines — станки с доступными сменами за день (GET /overview) */}
      <div className="kpi">
        <span className="kpi-label">Станки</span>
        <b className="kpi-value">
          {t.machines} {plural(t.machines, 'станок', 'станка', 'станков')}
        </b>
        <span className="kpi-sub">
          {t.shifts} {plural(t.shifts, 'смена', 'смены', 'смен')} за день
        </span>
      </div>
      {/* totals.downtime_machine_seconds — сумма STOP по станкам в плановое время, без NO_SIGNAL */}
      <div className="kpi">
        <span className="kpi-label">Простой станков</span>
        <b className="kpi-value">{minutes(t.downtime_machine_seconds)}</b>
        <span className="kpi-sub">Решение меняет причину, а не минуты</span>
      </div>
      {/* pending_events.count — остановки дня без подтверждённого решения мастера */}
      <div className={`kpi${pending ? ' kpi-warm' : ''}`}>
        <span className="kpi-label">На проверке</span>
        <b className="kpi-value">
          {pending} {plural(pending, 'остановка', 'остановки', 'остановок')}
        </b>
        <span className="kpi-sub">{pending ? 'ждут решения мастера' : 'все остановки дня разобраны'}</span>
      </div>
    </section>
  )
}
