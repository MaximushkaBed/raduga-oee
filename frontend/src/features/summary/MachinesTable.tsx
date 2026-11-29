/**
 * Панель «Станки» экрана 16: по строке на смену дня со ссылкой на обзор смены (экран 01).
 * Годные считаются в штуках своего изделия: у разных изделий общей суммы деталей нет, сравниваются доли.
 */
import { Link } from 'react-router-dom'
import { int, pct } from '../../shared/format'
import { IconArrow } from '../../shared/icons'
import type { SummaryRow, Totals } from './types'

/** Смена с неполными данными помечена «*»: её годные — только по зарегистрированной части. */
export function MachinesTable({
  rows,
  totals,
  shiftUrl,
}: {
  rows: SummaryRow[]
  totals: Totals
  shiftUrl: (shiftId: string) => string
}) {
  return (
    <div className="panel">
      <h2>Станки</h2>
      <table className="table">
        <thead>
          <tr>
            <th>Станок</th>
            <th>Изделие</th>
            <th>Смена</th>
            <th className="num">Годные</th>
            <th className="num">Задание</th>
            <th className="num">Выполнение</th>
            <th className="num">OEE</th>
            <th aria-label="Открыть" />
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.shift_id}>
              <td className="nowrap">
                <b>{r.machine}</b>
              </td>
              <td>{r.product}</td>
              <td>{r.shift}</td>
              <td className="num">
                <b>{int(r.good)}</b>
                {!r.complete && '*'}
              </td>
              <td className="num">{int(r.target_good)}</td>
              <td className={`num${r.shortfall ? ' text-stop' : ''}`}>{pct(r.fulfillment, 1)}</td>
              <td className="num">{pct(r.oee, 1)}</td>
              <td className="nowrap">
                <Link className="link" to={shiftUrl(r.shift_id)}>
                  Открыть смену <IconArrow />
                </Link>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="footnote">
        Годные считаются в штуках своего изделия:{' '}
        {totals.products.length > 1 ? 'изделия разные, поэтому общей суммы деталей нет; ' : ''}
        выполнение — доля от задания своей смены.
        {totals.incomplete > 0 && ' * Только по зарегистрированной части смены: полный OEE и выполнение неизвестны.'}
      </div>
    </div>
  )
}
