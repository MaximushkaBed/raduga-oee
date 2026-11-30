/** Таблица под лентой вкладки «Ход смены» связывает интервал с исходной записью. */
import { minutes, range } from '../../shared/format'
import type { Analysis } from '../../shared/types'
import { intervalSeconds, stateTitle } from './shiftView'

/** Колонка «Запись» — идентификатор строки источника, чтобы интервал можно было найти в исходных данных. */
export function StatesTab({ analysis }: { analysis: Analysis }) {
  return (
    <div className="states-tab">
      <table className="table compact">
        <thead>
          <tr>
            <th>Интервал</th>
            <th>Состояние</th>
            <th>Длительность</th>
            <th>Запись</th>
          </tr>
        </thead>
        <tbody>
          {analysis.states.map((s) => (
            <tr key={s.record_id}>
              <td>{range(s.start, s.end)}</td>
              <td>{stateTitle(s.state)}</td>
              <td>{minutes(intervalSeconds(s.start, s.end))}</td>
              <td className="muted">{s.record_id}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
