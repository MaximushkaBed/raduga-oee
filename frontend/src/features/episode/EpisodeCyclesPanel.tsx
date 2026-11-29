/**
 * Панель циклов экрана 04: график длительности цикла в выбранном окне (эпизод ±10 мин по умолчанию,
 * ±30 мин, ±1 ч или вся смена) и таблица циклов эпизода. Время в таблице — завершение цикла,
 * как его передаёт контроллер. Соседние замедления на графике — полосы-кнопки, открывают свой эпизод.
 */
import { int, range } from '../../shared/format'
import { CyclesChart } from '../charts'
import { ErrorBox } from '../common'
import { chartEpisodes, WINDOWS, windowCaption, type WindowKey } from './cycleWindow'
import { hms, SHOWN, visibleCycles } from './notes'
import type { EpisodeDetail } from './types'
import { useCycleWindow } from './useCycleWindow'

/** График и таблица циклов; `showAll` хранит страница, чтобы листание эпизодов сворачивало таблицу. */
export function EpisodeCyclesPanel({
  detail,
  org,
  shiftId,
  win,
  onWindow,
  onGo,
  showAll,
  onToggleAll,
}: {
  detail: EpisodeDetail
  org: string
  shiftId: string
  win: WindowKey
  onWindow: (key: WindowKey) => void
  onGo: (index: number) => void
  showAll: boolean
  onToggleAll: () => void
}) {
  const ep = detail.episode
  const rows = visibleCycles(detail.cycles, showAll)
  const view = useCycleWindow(org, shiftId, detail, win)
  const shown = view.shown
  const bands = chartEpisodes(ep, view.episodes, shown)
  const others = bands.length - 1
  return (
    <div className="panel">
      <div className="panel-head ep-window-head">
        <h2>Длительность цикла в интервале</h2>
        <div className="segmented segmented-sm" role="group" aria-label="Окно графика">
          {WINDOWS.map((w) => (
            <button
              type="button"
              key={w.key}
              className={win === w.key ? 'active' : undefined}
              aria-pressed={win === w.key}
              onClick={() => win !== w.key && onWindow(w.key)}
            >
              {w.label}
            </button>
          ))}
        </div>
      </div>
      {view.error && <ErrorBox error={view.error} onRetry={view.retry} />}
      <div className={view.loading ? 'chart-wrap is-loading' : 'chart-wrap'} aria-busy={view.loading}>
        <CyclesChart
          start={shown.start}
          end={shown.end}
          cycles={shown.cycles}
          ideal={detail.context.ideal_cycle_s}
          episodes={bands}
          selected={ep.index}
          onSelect={others > 0 ? (i) => i !== ep.index && onGo(i) : undefined}
          label={`Циклы ${range(shown.start, shown.end)}`}
        />
      </div>
      <div className="muted small">
        {view.loading
          ? 'Загружаем циклы окна…'
          : windowCaption(shown.key, others, shown.truncated, shown.cycles.length)}{' '}
        {detail.method}
      </div>

      <div className="panel-head cycles-head">
        <h2>Циклы</h2>
        <span className="muted small">
          Показаны {rows.length} из {int(detail.cycles.length)} циклов эпизода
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
      {detail.cycles.length > SHOWN && (
        <button type="button" className="link more" onClick={onToggleAll}>
          {showAll ? 'Свернуть' : `Показать все ${detail.cycles.length}`}
        </button>
      )}
      <div className="footnote">Время в таблице — завершение цикла (так его передаёт контроллер).</div>
    </div>
  )
}
