/**
 * Таблица выпущенных прогнозов прогона — на списке `/forecasts` и на экране 07.
 * Факт и ошибка неизвестны до проверки — «—», а не 0; неполная целевая смена — «Отложен».
 */
import { Link } from 'react-router-dom'
import { dateTime, int } from '../../shared/format'
import type { ForecastInfo } from '../../shared/types'

/** ISO → «ДД.ММ» прямо из строки: сервер отдаёт время уже в местном смещении +05:00. */
const short = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}`

/** Статус проверки прогноза: ожидается / отложен из-за неполных данных / в диапазоне или вне. */
function statusCell(f: ForecastInfo) {
  if (!f.evaluation)
    return (
      <span className="status status-pending">
        <i /> Ожидается
      </span>
    )
  if (f.evaluation.status === 'deferred')
    return (
      <span className="status status-warn">
        <i /> Отложен: данные неполные
      </span>
    )
  return (
    <span className={`status ${f.evaluation.in_range ? 'status-ok' : 'status-warn'}`}>
      <i /> Проверен{f.evaluation.in_range ? ', в диапазоне' : ', вне диапазона'}
    </span>
  )
}

/** Таблица прогнозов прогона; `selected` подсвечивает открытый прогноз. */
export function ForecastTable({ rows, selected }: { rows: ForecastInfo[]; selected?: string }) {
  return (
    <table className="table clickable">
      <thead>
        <tr>
          <th>Смена</th>
          <th>Выпущен</th>
          <th className="num">Прогноз, шт</th>
          <th className="num">Диапазон</th>
          <th className="num">Факт, шт</th>
          <th className="num">Ошибка, шт</th>
          <th>Статус</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((f) => (
          <tr key={f.id} className={f.id === selected ? 'row-selected' : ''}>
            <td>
              <Link to={`/forecasts/${f.id}`}>
                {f.target_shift} · {short(f.target_start)}
              </Link>
            </td>
            <td>{dateTime(f.issued_at)}</td>
            <td className="num">
              <b>{int(f.predicted_good)}</b>
            </td>
            <td className="num">
              {int(f.range_low)}–{int(f.range_high)}
            </td>
            <td className="num">{f.evaluation?.actual_good != null ? int(f.evaluation.actual_good) : '—'}</td>
            <td className="num">{f.evaluation?.abs_error != null ? int(f.evaluation.abs_error) : '—'}</td>
            <td>{statusCell(f)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}
