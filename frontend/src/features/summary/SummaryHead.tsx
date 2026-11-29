/** Шапка экрана 16: заголовок, представление «По станкам», выбор дня и источник данных. */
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
        <h1>Обзор производства</h1>
        <div className="subtitle">Сводка по станкам за {date(day)}</div>
      </div>
      <div className="pickers">
        <span className="chip-ro" title="Представление">
          По станкам
        </span>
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
        <span className="source-chip">
          <i /> {context.source_title}
        </span>
      </div>
    </div>
  )
}
