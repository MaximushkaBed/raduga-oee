/**
 * Мини-график хода смены под карточкой станка: полоса от начала до конца смены, отрезки — работа,
 * остановка, перерыв, нет связи (лента состояний из `GET /overview`, `metrics.state_timeline`).
 * Пропуски ленты остаются пустыми: неизвестное не закрашивается. Подсказка отрезка — состояние и время.
 * `compact` — для строки таблицы: без рамки и тени, только полоса и часы.
 */
import { STATE_TITLES, range, time } from '../../shared/format'
import type { SummaryRow } from './types'
import { timelineSegments } from './view'

export function ShiftStrip({ row, compact = false }: { row: SummaryRow; compact?: boolean }) {
  const segments = timelineSegments(row.timeline, row.start, row.end)
  if (!row.start || !row.end || segments.length === 0) return null
  const mid = new Date((Date.parse(row.start) + Date.parse(row.end)) / 2).toISOString()
  return (
    <div
      className={`floor-strip${compact ? ' compact' : ''}`}
      role="img"
      aria-label={`Ход смены ${row.shift}: ${stripSummary(row)}`}
    >
      <div className="floor-strip-bar">
        {segments.map((s) => (
          <span
            key={s.start}
            className={`seg seg-${s.state}`}
            style={{ left: `${s.from * 100}%`, width: `${(s.to - s.from) * 100}%` }}
            title={`${STATE_TITLES[s.state] ?? s.state} ${range(s.start, s.end)}`}
          />
        ))}
      </div>
      <div className="floor-strip-ticks" aria-hidden="true">
        <span>{time(row.start)}</span>
        <span>{time(mid)}</span>
        <span>{time(row.end)}</span>
      </div>
    </div>
  )
}

/** Текст для экранного чтеца: сколько было остановок и интервалов без связи. */
function stripSummary(row: SummaryRow): string {
  const count = (state: string) => row.timeline?.filter((t) => t.state === state).length ?? 0
  const stops = count('STOP')
  const lost = count('NO_SIGNAL')
  return [`остановок ${stops}`, lost ? `без связи ${lost}` : null].filter(Boolean).join(', ')
}
