/**
 * Панель «Остановки» экрана 01: таблица остановок смены, итоги времени и простой по причинам из решений
 * мастера. Строка открывает остановку боковой панелью поверх обзора (`onOpen`); ссылка в строке остаётся
 * настоящей — с Ctrl/колёсиком она открывает полный экран 03 в новой вкладке.
 */
import { Link } from 'react-router-dom'
import { qs } from '../../shared/api'
import { date, minutes, range } from '../../shared/format'
import { IconArrow, IconChevron } from '../../shared/icons'
import type { Analysis } from '../../shared/types'
import { AiCell, DecisionCell } from './EventCells'
import { downtimeReasonsText, eventUrl } from './shiftView'

/** Ссылка в первой ячейке дублирует клик по строке — чтобы переход был доступен с клавиатуры. */
export function StopsPanel({
  analysis,
  source,
  onOpen,
}: {
  analysis: Analysis
  source: string
  onOpen: (eventId: string) => void
}) {
  const mt = analysis.metrics
  // секунды простоя по причинам из решений мастера; `total` — сумма, `pending` — остановки ещё без решения
  const cats = analysis.downtime_by_category_seconds
  return (
    <section className="panel">
      <div className="panel-head">
        <h2>
          Остановки <span className="count">{analysis.events.length}</span>
        </h2>
        <Link to={`/events${qs({ source, shift: analysis.context.shift_id, status: 'all' })}`} className="link">
          Все события <IconArrow />
        </Link>
      </div>
      {analysis.events.length === 0 ? (
        <p className="muted">Остановок в смене нет.</p>
      ) : (
        <table className="table clickable">
          <thead>
            <tr>
              <th>Интервал</th>
              <th>Длительность</th>
              <th>Вероятная причина</th>
              <th>Решение</th>
              <th aria-label="Открыть" />
            </tr>
          </thead>
          <tbody>
            {analysis.events.map((e) => (
              <tr key={e.id} onClick={() => onOpen(e.id)}>
                <td>
                  <Link
                    to={eventUrl(e.id, source, analysis.context.shift_id)}
                    onClick={(ev) => {
                      // обычный клик — панель; с модификатором — браузер откроет полный экран в новой вкладке
                      if (ev.ctrlKey || ev.metaKey || ev.shiftKey) return
                      ev.preventDefault()
                    }}
                  >
                    {range(e.start, e.end)}
                  </Link>
                </td>
                <td>{minutes(e.duration_seconds)}</td>
                <td>
                  <AiCell event={e} />
                </td>
                <td>
                  <DecisionCell event={e} />
                </td>
                <td className="chev">
                  <IconChevron />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="footnote">
        {minutes(mt.planned_seconds)} план · {minutes(mt.run_seconds)} работа · {minutes(mt.stop_seconds)} простой
        {mt.no_signal_seconds > 0 && <> · {minutes(mt.no_signal_seconds)} нет связи</>}
        {cats.total > 0 && <> · по причинам: {downtimeReasonsText(cats)}</>}
      </div>
      <div className="footnote">
        {analysis.context.source_title} · {date(analysis.context.date)} · время местное (UTC+05:00)
      </div>
    </section>
  )
}
