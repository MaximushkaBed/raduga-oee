/** Шапка экрана 16: заголовок, выбранный день крупно с источником и выбор дня. */
import { date } from '../../shared/format'
import type { Summary } from './types'

/** `day` — выбранный день (уже известен: без него экран показывает «Нет доступных смен»). */
export function SummaryHead({
  context,
  day,
  onDay,
}: {
  context: Summary['context']
  day: string
  onDay: (day: string) => void
}) {
  return (
    <div className="page-head">
      <div>
        <h1>Обзор производства за день</h1>
        <div className="summary-day">
          {date(day)} <span className="muted">· {context.source_title}</span>
        </div>
      </div>
      <div className="pickers">
        <label className="select">
          <span className="sr-only">Дата</span>
          <select value={day} onChange={(e) => onDay(e.target.value)}>
            {context.dates.map((d) => (
              <option key={d} value={d}>
                {date(d)}
              </option>
            ))}
          </select>
        </label>
      </div>
    </div>
  )
}
