/**
 * Панель графиков экрана 01 с вкладками «Циклы», «Ход смены», «Выпуск» и общей лентой состояний внизу.
 * Линия циклов рвётся там, где циклов нет (STOP, BREAK, NO_SIGNAL); «нет связи» — штриховка с подписью (ADR-0012).
 */
import type { Analysis } from '../../shared/types'
import { CyclesChart, OutputChart, shiftChartProps, StateBar, StateLegend } from '../charts'
import { plural } from '../../shared/plural'
import { type Tab, TABS } from './shiftView'
import { CycleModesPanel } from './CycleModesPanel'
import { StatesTab } from './StatesTab'

/** Вкладка хранится в адресе (`onTab`), янтарный участок на графике циклов ведёт на экран 04 (`onSelectEpisode`). */
export function ShiftChartsPanel({
  analysis,
  tab,
  onTab,
  episode,
  onSelectEpisode,
  stopLinks,
  selectedStop,
}: {
  analysis: Analysis
  tab: Tab
  onTab: (tab: Tab) => void
  episode: number | null
  onSelectEpisode: (i: number) => void
  stopLinks: ReadonlyMap<string, string>
  selectedStop?: string
}) {
  const hasUnknown = analysis.states.some((s) => s.state === 'NO_SIGNAL')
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
          <CyclesChart {...shiftChartProps(analysis)} selected={episode} onSelect={onSelectEpisode} />
          <div className="muted small">
            {analysis.episodes.length > 0
              ? `${analysis.episodes.length} ${plural(analysis.episodes.length, 'участок', 'участка', 'участков')} замедления — выберите участок на графике`
              : 'Замедлений не найдено'}
          </div>
        </>
      )}
      {tab === 'output' && (
        <>
          <OutputChart analysis={analysis} />
          <div className="muted small">
            Линия — произведено по сигналам циклов, включая брак. Брак известен только из сводки качества за{' '}
            {analysis.metrics.quality_scope === 'whole_shift' ? 'смену' : 'наблюдаемые циклы'} и по циклам не
            распределяется.
          </div>
        </>
      )}
      <div className="statebar-wrap">
        <StateBar
          states={analysis.states}
          start={analysis.context.start}
          end={analysis.context.end}
          stopLinks={stopLinks}
          highlight={selectedStop}
          showTimes={tab === 'states'}
          height={tab === 'states' ? 34 : 22}
          aligned
        />
        <StateLegend withUnknown={hasUnknown} stopsOpenDetails={stopLinks.size > 0} />
      </div>
      {tab === 'cycles' && <CycleModesPanel modes={analysis.cycle_modes} />}
      {tab === 'states' && <StatesTab analysis={analysis} />}
    </div>
  )
}
