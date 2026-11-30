/**
 * Таблица «Смены по станкам» экрана 16: по строке на смену дня. Слева цветная кромка и плашка итога,
 * выпуск — полосой к своему заданию (штуки разных изделий не складываются), ход смены — мини-графиком,
 * остановки — со ссылкой в очередь этой смены. Обозначение смены ведёт в её разбор (экран 01).
 *
 * Неполная смена: выпуск «по учтённой части», OEE — «нет итога», рядом раскрывается причина.
 * Идущая смена — «Идёт», выпуск «на текущий момент».
 */
import { Link } from 'react-router-dom'
import { qs } from '../../shared/api'
import { minutes, pct } from '../../shared/format'
import { OutputBar, StopsCell, TonePill } from '../shifts/cells'
import { hasResult, shiftTone } from '../shifts/tone'
import { ShiftStrip } from './ShiftStrip'
import type { SummaryRow } from './types'
import { incompleteDetail } from './view'

export function MachinesTable({
  rows,
  source,
  shiftUrl,
}: {
  rows: SummaryRow[]
  source: string
  shiftUrl: (shiftId: string) => string
}) {
  return (
    <div className="summary-scroll">
      <table className="table shift-table summary-table">
        <thead>
          <tr>
            <th>Станок и смена</th>
            <th>Выпуск к заданию</th>
            <th className="num">
              OEE{' '}
              <Link className="summary-th-help" to="/help/oee">
                Как считается
              </Link>
            </th>
            <th className="num">Простой</th>
            <th>Ход смены</th>
            <th>Остановки</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const tone = shiftTone(r)
            return (
              <tr key={r.shift_id} className={`tone-row ${tone}`}>
                <td>
                  <Link to={shiftUrl(r.shift_id)}>
                    <b>
                      {r.machine} · {r.shift}
                    </b>
                  </Link>
                  <div className="muted small">
                    {r.product} ·{' '}
                    <Link to={`/machines/${encodeURIComponent(r.machine)}${qs({ source })}`}>история станка</Link>
                  </div>
                  <TonePill tone={tone} />
                  {tone === 'none' && (
                    <details className="summary-why">
                      <summary>Почему нет итога</summary>
                      <p>{incompleteDetail(r)}</p>
                    </details>
                  )}
                </td>
                <td className="output-cell">
                  <OutputBar good={r.good} target={r.target_good} fulfillment={r.fulfillment} tone={tone} />
                </td>
                <td className={`num${hasResult(tone) ? '' : ' muted'}`}>
                  {hasResult(tone) ? pct(r.oee, 1) : 'нет итога'}
                </td>
                <td className="num">{minutes(r.stop_seconds)}</td>
                <td className="strip-cell">
                  <ShiftStrip row={r} compact />
                </td>
                <td>
                  <StopsCell
                    total={r.stops}
                    pending={r.pending_events}
                    to={`/events${qs({ source, shift: r.shift_id, status: 'pending' })}`}
                  />
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
