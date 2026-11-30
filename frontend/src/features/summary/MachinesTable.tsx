/**
 * Таблица «Смены по станкам» экрана 16: по строке на смену дня. Обозначение смены ведёт в её разбор
 * (экран 01), «N на проверке» — в очередь этой смены. Годные — в штуках своего изделия рядом со своим
 * заданием: общей суммы деталей разных изделий нет.
 *
 * Неполная смена: годные «по учтённой части» (запись «2 757 из 3 650» выглядела бы итогом за смену),
 * в выполнении и OEE — «Нет итога», рядом раскрывается причина. Идущая смена — «Смена ещё идёт».
 */
import { Link } from 'react-router-dom'
import { qs } from '../../shared/api'
import { int, minutes, pct } from '../../shared/format'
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
      <table className="table summary-table">
        <thead>
          <tr>
            <th>Станок и смена</th>
            <th>Выпуск и задание</th>
            <th className="num">Выполнение</th>
            <th className="num">
              OEE{' '}
              <Link className="summary-th-help" to="/help/oee">
                Как считается
              </Link>
            </th>
            <th className="num">Простой</th>
            <th>Остановки</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            // нет итога: смена идёт или данные неполные — неизвестное не выдаём за 0
            const noResult = r.open ? 'Смена ещё идёт' : r.complete ? null : 'Нет итога'
            return (
              <tr key={r.shift_id}>
                <td>
                  <Link to={shiftUrl(r.shift_id)}>
                    <b>
                      {r.machine} · {r.shift}
                    </b>
                  </Link>
                  <div className="muted small">{r.product}</div>
                  {r.open ? (
                    <span className="summary-tag">Смена идёт</span>
                  ) : (
                    !r.complete && (
                      <>
                        <span className="summary-tag">Неполные данные</span>
                        <details className="summary-why">
                          <summary>Почему нет итога</summary>
                          <p>{incompleteDetail(r)}</p>
                        </details>
                      </>
                    )
                  )}
                </td>
                <td>
                  <b>{int(r.good)}</b> годных
                  {r.open ? ' на текущий момент' : !r.complete && ' по учтённой части'}
                  <div className="muted small">Задание {int(r.target_good)} шт.</div>
                </td>
                <td className={`num${noResult ? ' muted' : ''}`}>{noResult ?? pct(r.fulfillment, 1)}</td>
                <td className={`num${noResult ? ' muted' : ''}`}>{noResult ?? pct(r.oee, 1)}</td>
                <td className="num">{minutes(r.stop_seconds)}</td>
                <td>
                  {r.stops} всего
                  {r.pending_events > 0 && (
                    <>
                      {' · '}
                      <Link
                        className="summary-pending"
                        to={`/events${qs({ source, shift: r.shift_id, status: 'pending' })}`}
                      >
                        {r.pending_events} на проверке
                      </Link>
                    </>
                  )}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
