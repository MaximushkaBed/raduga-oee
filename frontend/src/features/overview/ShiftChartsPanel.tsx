/**
 * Панель графиков экрана 01 с вкладками «Циклы», «Ход смены», «Выпуск» и общей лентой состояний внизу.
 * Линия циклов рвётся там, где циклов нет (STOP, BREAK, NO_SIGNAL); «нет связи» — штриховка с подписью (ADR-0012).
 */
import type { Analysis } from '../../shared/types'
import { CyclesChart, OutputChart, StateBar, StateLegend } from '../charts'
import { shiftChartProps } from '../chartProps'
import { plural } from '../summary/plural'
import { type Tab, TABS } from './shiftView'
import { StatesTab } from './StatesTab'

/** Вкладка хранится в адресе (`onTab`), янтарный участок на графике циклов ведёт на экран 04 (`onSelectEpisode`). */
export function ShiftChartsPanel({
  a,
  tab,
  onTab,
  episode,
  onSelectEpisode,
}: {
  a: Analysis
  tab: Tab
  onTab: (tab: Tab) => void
  episode: number | null
  onSelectEpisode: (i: number) => void
}) {
  const hasUnknown = a.states.some((s) => s.state === 'NO_SIGNAL')
  return (
    <div className="panel">
      <h2>Длительность цикла</h2>
      <div className="tabs" role="tablist">
        {TABS.map(([k, label]) => (
          <button
            type="button"
            key={k}
            role="tab"
            aria-selected={tab === k}
            className={tab === k ? 'tab active' : 'tab'}
            onClick={() => onTab(k)}
          >
            {label}
          </button>
        ))}
      </div>
      {tab === 'cycles' && (
        <>
          <CyclesChart {...shiftChartProps(a)} selected={episode} onSelect={onSelectEpisode} />
          <div className="muted small">
            {a.episodes.length > 0
              ? `${a.episodes.length} ${plural(a.episodes.length, 'участок', 'участка', 'участков')} замедления — выберите участок на графике`
              : 'Замедлений не найдено'}
          </div>
        </>
      )}
      {tab === 'states' && <StatesTab a={a} />}
      {tab === 'output' && (
        <>
          <OutputChart a={a} />
          <div className="muted small">
            Линия — произведено по сигналам циклов, включая брак. Брак известен только из сводки качества за{' '}
            {a.metrics.quality_scope === 'whole_shift' ? 'смену' : 'наблюдаемые циклы'} и по циклам не распределяется.
          </div>
        </>
      )}
      <div className="statebar-wrap">
        <StateBar states={a.states} start={a.context.start} end={a.context.end} />
        <StateLegend withUnknown={hasUnknown} />
      </div>
    </div>
  )
}
