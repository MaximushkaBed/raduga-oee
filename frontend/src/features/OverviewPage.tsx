/**
 * Экран 01 «Обзор смены» — `/shifts/:shiftId?source=…&tab=cycles|states|output&episode=N`.
 * Данные: `GET /shifts/{id}/analysis` (показатели, циклы, состояния, эпизоды, остановки — всё считает сервер).
 *
 * Правила экрана:
 * - неизвестное показывается «—», не 0: при неполных данных OEE, выполнение и структура потерь не выводятся;
 * - линия циклов рвётся там, где циклов нет (STOP, BREAK, NO_SIGNAL), «нет связи» — штриховка с подписью;
 * - идущая смена (эмулятор) опрашивается каждые 2 с, закрытая — загружается один раз;
 * - вкладка и выбранный эпизод хранятся в адресе, чтобы «назад» с экранов 03/04 возвращал то же состояние;
 * - янтарный участок ведёт на 04, строка остановки — на 03, «Что, если…» — на 11.
 *
 * Здесь только загрузка данных, состояние адреса и раскладка; панели и подписи — в `overview/`.
 */
import { useEffect, useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { Shell } from '../app/Shell'
import { useSession, useSourceParam } from '../app/session'
import { api, orgUrl, qs } from '../shared/api'
import type { Analysis } from '../shared/types'
import { useAsync } from '../shared/useAsync'
import { useLiveUpdates } from '../shared/useLiveUpdates'
import { ErrorBox, Loading } from './common'
import { DataAlerts } from './overview/DataAlerts'
import { OeeFormula } from './overview/OeeFormula'
import { OverviewAside } from './overview/OverviewAside'
import { OverviewKpis } from './overview/OverviewKpis'
import { ShiftChartsPanel } from './overview/ShiftChartsPanel'
import { episodeUrl, LIVE_POLL_MS, parseEpisode, parseTab, type Tab, withTab } from './overview/shiftView'
import { StopsPanel } from './overview/StopsPanel'
import { ShiftPicker } from './ShiftPicker'

// ячейки остановки раньше жили в этом модуле; реэкспорт сохраняет его прежний публичный набор
export { AiCell, DecisionCell } from './overview/EventCells'

/** Обзор одной смены: показатели OEE, графики, структура потерь и список остановок. */
export function OverviewPage() {
  const { shiftId } = useParams()
  const { org } = useSession()
  const [search, setSearch] = useSearchParams()
  const source = useSourceParam(search)
  const navigate = useNavigate()
  const tab = parseTab(search)
  const [episode, setEpisode] = useState<number | null>(parseEpisode(search))
  const [showFormula, setShowFormula] = useState(false)
  const {
    data: a,
    error,
    reload,
  } = useAsync(() => api.get<Analysis>(orgUrl(org!, `/shifts/${shiftId}/analysis`)), [org, shiftId])
  const isOpen = a?.status === 'open'
  // идущая смена (эмулятор или поток): перечитываем по `telemetry.changed` из SSE, без потока — опросом (ADR-0014)
  useLiveUpdates(org, { shift_id: shiftId! }, isOpen, LIVE_POLL_MS, () => reload(true))

  // выбранный эпизод следует за адресом (возврат с экрана 04, переход на другую смену)
  useEffect(() => setEpisode(parseEpisode(search)), [shiftId, search])

  // replace: переключение вкладок не засоряет историю браузера
  const setTab = (nextTab: Tab) => setSearch(withTab(search, nextTab), { replace: true })
  // выбор янтарного участка открывает экран 04; источник передаём дальше, чтобы он не сменился молча
  const selectEpisode = (i: number) => navigate(episodeUrl(shiftId!, source, i))

  if (error)
    return (
      <Shell crumbs={['Обзор']}>
        <ErrorBox error={error} />
      </Shell>
    )
  if (!a)
    return (
      <Shell crumbs={['Обзор']}>
        <Loading />
      </Shell>
    )

  const mt = a.metrics

  return (
    <Shell crumbs={['Пластмассы', `Смена ${a.context.shift}`]}>
      <div className="page-head">
        <div>
          <h1>Обзор производства</h1>
          <div className="subtitle">
            Смена {a.context.shift} · {a.status === 'completed' ? 'завершена' : 'идёт'} · {a.context.product}
          </div>
        </div>
        <ShiftPicker
          org={org!}
          source={source}
          current={a.context}
          onPick={(id) => navigate(`/shifts/${id}${qs({ source })}`)}
        />
      </div>

      <DataAlerts a={a} />
      <OverviewKpis mt={mt} showFormula={showFormula} onToggleFormula={() => setShowFormula((v) => !v)} />
      {showFormula && mt.complete && <OeeFormula mt={mt} />}

      <section className="grid-2">
        <ShiftChartsPanel a={a} tab={tab} onTab={setTab} episode={episode} onSelectEpisode={selectEpisode} />
        <OverviewAside a={a} source={source} shiftId={shiftId} onSelectEpisode={selectEpisode} />
      </section>

      <StopsPanel a={a} source={source} />
    </Shell>
  )
}
