/**
 * Экран 01 «Обзор смены» — `/shifts/:shiftId?source=…&tab=cycles|states|output&episode=N`.
 * Всё считает сервер (`GET /shifts/{id}/analysis`); неизвестное — «—», не 0.
 * Идущую смену перечитываем по `telemetry.changed` из SSE, без потока — опрос раз в 2 с.
 * Вкладка и эпизод хранятся в адресе, чтобы «назад» с экранов 03/04 возвращал то же состояние.
 * Остановка и замедление открываются боковой панелью поверх обзора (`?panel=`, `panel/`), не уводя со смены.
 * Здесь загрузка и раскладка; панели и подписи — в `overview/`.
 */
import { useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { Shell } from '../app/Shell'
import { useSession, useSourceParam } from '../app/session'
import { api, orgUrl, qs } from '../shared/api'
import type { Analysis } from '../shared/types'
import { useAsync } from '../shared/useAsync'
import { useLiveUpdates } from '../shared/useLiveUpdates'
import { ScreenExplain } from './ai/AiExplain'
import { PageState } from './common'
import { AccountingPanel } from './overview/AccountingPanel'
import { DataAlerts } from './overview/DataAlerts'
import { OeeFormula } from './overview/OeeFormula'
import { OverviewAside } from './overview/OverviewAside'
import { OverviewKpis } from './overview/OverviewKpis'
import { ShiftChartsPanel } from './overview/ShiftChartsPanel'
import { AREA_CRUMB, LIVE_POLL_MS, parseEpisode, parseTab, type Tab, withTab } from './overview/shiftView'
import { StopsPanel } from './overview/StopsPanel'
import { parsePanel, withPanel, type PanelRef } from './panel/panelParam'
import { EpisodePanel, EventPanel } from './panel/ShiftPanels'
import { ShiftPicker } from './overview/ShiftPicker'

/** Обзор одной смены: показатели OEE, графики, структура потерь и список остановок. */
export function OverviewPage() {
  const { shiftId } = useParams()
  const { org, caps } = useSession()
  const [search, setSearch] = useSearchParams()
  const source = useSourceParam(search)
  const navigate = useNavigate()
  const tab = parseTab(search)
  // выбранный эпизод берём прямо из адреса: «назад» с экрана 04 и переход на другую смену его сохраняют
  const episode = parseEpisode(search)
  const [showFormula, setShowFormula] = useState(false)
  const {
    data: a,
    error,
    reload,
  } = useAsync(() => api.get<Analysis>(orgUrl(org!, `/shifts/${shiftId}/analysis`)), [org, shiftId])
  const isOpen = a?.status === 'open'
  // идущая смена (эмулятор или поток): перечитываем по `telemetry.changed` из SSE, без потока — опросом (ADR-0014)
  useLiveUpdates(org, { shift_id: shiftId! }, isOpen, LIVE_POLL_MS, () => reload(true))

  // После закрытия смены телеметрия больше не меняется, но причина может появиться после фонового разбора.
  const sourceKind = caps?.sources.find((s) => s.slug === a?.context.source)?.kind
  const waitingForAssessment =
    (sourceKind === 'import' || sourceKind === 'stream') &&
    a?.events.some((e) => e.assessment?.status === 'running' || (!e.assessment && !e.decision))
  useLiveUpdates(
    org,
    { queue_source: a?.context.source ?? source, queue_shift: shiftId },
    Boolean(!error && waitingForAssessment),
    10000,
    () => reload(true),
  )

  // replace: переключение вкладок не засоряет историю браузера
  const setTab = (nextTab: Tab) => setSearch(withTab(search, nextTab), { replace: true })
  // панель — запись в истории: «назад» закрывает её; листание эпизодов внутри панели историю не засоряет
  const panel = parsePanel(search)
  const openPanel = (p: PanelRef | null, replace = false) => setSearch(withPanel(search, p), { replace })
  const selectEpisode = (i: number) => openPanel({ kind: 'episode', index: i })

  if (error || !a)
    return (
      <Shell crumbs={[AREA_CRUMB]}>
        <PageState error={error} />
      </Shell>
    )

  const mt = a.metrics
  // Лента и список событий связываются по записи источника, даже если время интервала уточнилось.
  const stopLinks = new Map(a.events.map((e) => [e.record_id, '?' + withPanel(search, { kind: 'event', id: e.id })]))
  const selectedStop = panel?.kind === 'event' ? a.events.find((e) => e.id === panel.id)?.record_id : undefined

  return (
    <Shell crumbs={[AREA_CRUMB, `Смена ${a.context.shift}`]}>
      <div className="page-head">
        <div>
          {/* экран одной смены: в заголовке — смена и станок, «Обзор производства» — у сводки /overview */}
          <h1>
            Смена {a.context.shift} · {a.context.machine}
          </h1>
          <div className="subtitle">
            Обзор смены · {a.status === 'completed' ? 'завершена' : 'идёт'} · {a.context.product}
          </div>
          <a href="#accounting-heading" className="link">
            К итогу для учёта
          </a>
        </div>
        <ShiftPicker
          org={org!}
          source={source}
          current={a.context}
          onPick={(id) => navigate(`/shifts/${id}${qs({ source })}`)}
        />
      </div>

      <DataAlerts analysis={a} />
      <OverviewKpis metrics={mt} showFormula={showFormula} onToggleFormula={() => setShowFormula((v) => !v)} />
      {/* пояснение смены: снимок того же разбора (`shift_analysis`), кнопка — при ai.ask на станок смены */}
      <ScreenExplain
        url={orgUrl(org!, `/shifts/${encodeURIComponent(a.context.shift_id)}/explanation`)}
        source={source}
        machine={a.context.machine}
        ariaLabel={`Пояснение ИИ по смене ${a.context.shift}`}
      />
      {showFormula && mt.complete && <OeeFormula metrics={mt} />}

      <section className="grid-2">
        <ShiftChartsPanel
          analysis={a}
          tab={tab}
          onTab={setTab}
          episode={episode}
          onSelectEpisode={selectEpisode}
          stopLinks={stopLinks}
          selectedStop={selectedStop}
        />
        <OverviewAside analysis={a} source={source} shiftId={shiftId} onSelectEpisode={selectEpisode} />
      </section>

      <StopsPanel analysis={a} source={source} onOpen={(id) => openPanel({ kind: 'event', id })} />
      <AccountingPanel analysis={a} />
      {panel?.kind === 'event' && (
        <EventPanel
          org={org!}
          source={source}
          shiftId={shiftId!}
          eventId={panel.id}
          onClose={() => openPanel(null)}
          onChanged={() => void reload(true)}
        />
      )}
      {panel?.kind === 'episode' && (
        <EpisodePanel
          org={org!}
          source={source}
          shiftId={shiftId!}
          index={panel.index}
          onGo={(i) => openPanel({ kind: 'episode', index: i }, true)}
          onClose={() => openPanel(null)}
        />
      )}
    </Shell>
  )
}
