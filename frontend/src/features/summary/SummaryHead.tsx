/** Шапка экрана 16: заголовок, выбранный день крупно с источником, выбор источника и дня. */
import { date } from '../../shared/format'
import type { Summary } from './types'

/**
 * `day` — выбранный день (уже известен: без него экран показывает «Нет доступных смен»).
 * Источник выбирается из `/capabilities`: учебный набор, демо-участок, прогоны — у каждого свои дни.
 */
export function SummaryHead({
  context,
  day,
  onDay,
  sources,
  onSource,
}: {
  context: Summary['context']
  day: string
  onDay: (day: string) => void
  sources: { slug: string; title: string }[]
  onSource: (slug: string) => void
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
        {sources.length > 1 && (
          <label className="select">
            <span className="sr-only">Источник данных</span>
            <select value={context.source} onChange={(e) => onSource(e.target.value)}>
              {sources.map((s) => (
                <option key={s.slug} value={s.slug}>
                  {s.title}
                </option>
              ))}
            </select>
          </label>
        )}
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
