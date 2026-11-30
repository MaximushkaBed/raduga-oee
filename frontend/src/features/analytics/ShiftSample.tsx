/** Смены для проверки плана или выбранной пары показателей. Числа приходят из той же выборки, что и матрица. */
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { qs } from '../../shared/api'
import { date, fulfillmentPercent, pct } from '../../shared/format'
import { incompleteTitle } from '../../shared/incomplete'
import { shiftTone } from '../shifts/tone'
import { cellTitle, type CorrelationMetric, type CorrelationReport, type CorrelationShift } from './correlations'

const quantity = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 })
const PAGE_SIZE = 15

function valueText(metric: CorrelationMetric, value: number | null | undefined) {
  if (value == null) return '—'
  if (metric.key === 'fulfillment') return fulfillmentPercent(value)
  return metric.unit === 'доля' ? pct(value, 1) : `${quantity.format(value)} ${metric.unit}`
}

export function ShiftSample({
  report,
  shifts,
  pair,
  onReset,
}: {
  report: CorrelationReport
  shifts: CorrelationShift[]
  pair: [number, number] | null
  onReset: () => void
}) {
  const [limit, setLimit] = useState(PAGE_SIZE)
  const metrics = pair
    ? pair.map((i) => report.metrics[i])
    : report.metrics.filter((m) => ['fulfillment', 'stop_minutes'].includes(m.key))
  const rows = shifts.filter((s) => s.values && (!pair || metrics.every((m) => s.values?.[m.key] != null)))
  if (!pair) rows.sort((a, b) => (a.values?.fulfillment ?? Infinity) - (b.values?.fulfillment ?? Infinity))
  const excluded = shifts.filter((s) => !s.values)
  const shiftLink = (s: CorrelationShift) => (
    <Link to={`/shifts/${encodeURIComponent(s.shift_id)}${qs({ source: report.source })}`}>{s.shift}</Link>
  )
  return (
    <>
      {pair ? (
        <div className="panel-head">
          <p>{cellTitle(metrics[0], metrics[1], report.cells[pair[0]][pair[1]], report.min_shifts)}</p>
          <button className="link" type="button" onClick={onReset}>
            К выполнению плана
          </button>
        </div>
      ) : (
        rows.length > 0 && <p className="muted">Сначала смены с наименьшим выполнением плана.</p>
      )}
      {rows.length > 0 ? (
        <div className="corr-scroll">
          {/* оформление списка смен (components/shift-cells.css): кромка строки — выполнено задание или нет */}
          <table className="table shift-table">
            <caption className="sr-only">Исходные показатели смен</caption>
            <thead>
              <tr>
                <th>Смена</th>
                <th>Дата</th>
                <th>Станок</th>
                {metrics.map((m) => (
                  <th key={m.key} className="num">
                    {m.title}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, limit).map((s) => (
                <tr
                  key={s.shift_id}
                  className={`tone-row ${shiftTone({ complete: true, fulfillment: s.values?.fulfillment ?? null })}`}
                >
                  <td>{shiftLink(s)}</td>
                  <td>{date(s.date)}</td>
                  <td>{s.machine}</td>
                  {/* values — план из shifts и выпуск из quality_summaries; простой учитывает STOP в плановое время. */}
                  {metrics.map((m) => (
                    <td key={m.key} className="num">
                      {valueText(m, s.values?.[m.key])}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="muted">
          {shifts.length === 0
            ? 'В выбранной области смен нет.'
            : pair
              ? 'Нет смен с обоими показателями.'
              : 'Полных смен в выборке нет.'}
        </p>
      )}
      {rows.length > limit && (
        <button className="link" type="button" onClick={() => setLimit(limit + PAGE_SIZE)}>
          Показать ещё ({rows.length - limit})
        </button>
      )}
      {excluded.length > 0 && (
        <details className="history">
          <summary>Исключённые смены ({excluded.length})</summary>
          <ul>
            {excluded.map((s) => (
              <li key={s.shift_id}>
                {shiftLink(s)} · {s.machine} · {s.excluded_reasons.map(incompleteTitle).join(', ')}
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  )
}
