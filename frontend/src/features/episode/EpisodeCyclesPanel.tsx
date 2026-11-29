/**
 * Панель циклов экрана 04: график длительности цикла в окне «эпизод ±10 минут» и таблица циклов
 * эпизода. Время в таблице — завершение цикла, как его передаёт контроллер.
 */
import { range } from '../../shared/format'
import { CyclesChart } from '../charts'
import { hms, SHOWN, visibleCycles } from './notes'
import type { EpisodeDetail } from './types'

/** График и таблица циклов; `showAll` хранит страница, чтобы листание эпизодов сворачивало таблицу. */
export function EpisodeCyclesPanel({
  d,
  showAll,
  onToggleAll,
}: {
  d: EpisodeDetail
  showAll: boolean
  onToggleAll: () => void
}) {
  const ep = d.episode
  const rows = visibleCycles(d.cycles, showAll)
  return (
    <div className="panel">
      <h2>Длительность цикла в интервале</h2>
      <CyclesChart
        start={d.window.start}
        end={d.window.end}
        cycles={d.window_cycles}
        ideal={d.context.ideal_cycle_s}
        episodes={[{ index: ep.index, start: ep.start, end: ep.end, avg_duration_s: ep.avg_duration_s }]}
        label={`Циклы ${range(d.window.start, d.window.end)}`}
      />
      <div className="muted small">Показан эпизод и по 10 минут до и после него. {d.method}</div>

      <div className="panel-head cycles-head">
        <h2>Циклы</h2>
        <span className="muted small">
          Показаны {rows.length} из {d.cycles.length} циклов
        </span>
      </div>
      <table className="table compact">
        <thead>
          <tr>
            <th>№</th>
            <th>Завершение цикла</th>
            <th>Длительность цикла</th>
            <th>Выпуск</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((c) => (
            <tr key={c.no}>
              <td>{c.no}</td>
              <td>{hms(c.end)}</td>
              <td>{c.duration_s} с</td>
              <td>{c.produced} шт</td>
            </tr>
          ))}
        </tbody>
      </table>
      {d.cycles.length > SHOWN && (
        <button type="button" className="link more" onClick={onToggleAll}>
          {showAll ? 'Свернуть' : `Показать все ${d.cycles.length}`}
        </button>
      )}
      <div className="footnote">Время в таблице — завершение цикла (так его передаёт контроллер).</div>
    </div>
  )
}
