/**
 * Содержимое боковых панелей обзора смены — те же части, что на полных экранах, без копий логики:
 * - остановка: `EventDetailView` (доказательства, анализ ИИ, предложения, решение мастера) — решение
 *   можно сохранить прямо в панели, проверку прав и версий делает сервер, как на экране 03;
 * - замедление: шапка с листанием эпизодов, сводка и график циклов (`EpisodeHeader`, `EpisodeStats`,
 *   `EpisodeCyclesPanel`). Заметки мастера к эпизоду — на полном экране 04.
 * После решения панель сообщает обзору (`onChanged`), чтобы таблица остановок обновилась.
 */
import { useState } from 'react'
import { useSession } from '../../app/session'
import { api, orgUrl } from '../../shared/api'
import type { EventDetail } from '../../shared/types'
import { useAsync } from '../../shared/useAsync'
import { PageState } from '../common'
import type { WindowKey } from '../episode/cycleWindow'
import { DEFAULT_WINDOW } from '../episode/cycleWindow'
import { EpisodeCyclesPanel } from '../episode/EpisodeCyclesPanel'
import { EpisodeHeader } from '../episode/EpisodeHeader'
import { EpisodeStats } from '../episode/EpisodeStats'
import type { EpisodeDetail } from '../episode/types'
import { EventDetailView } from '../events/EventDetailView'
import { episodeUrl, eventUrl } from '../overview/shiftView'
import { SidePanel } from './SidePanel'

// В воспроизведениях и учебных сценариях разбор начинается при первом открытии панели.
const ON_OPEN_SOURCES = new Set(['replay', 'simulation', 'demo', 'showcase'])

export function EventPanel({
  org,
  source,
  shiftId,
  eventId,
  onClose,
  onChanged,
}: {
  org: string
  source: string
  shiftId: string
  eventId: string
  onClose: () => void
  onChanged: () => void
}) {
  const { caps } = useSession()
  const ev = useAsync(() => api.get<EventDetail>(orgUrl(org, `/events/${eventId}`)), [org, eventId])
  const e = ev.data?.id === eventId ? ev.data : null
  const sourceKind = caps?.sources.find((s) => s.slug === e?.source)?.kind
  return (
    <SidePanel title="Разбор остановки" fullUrl={eventUrl(eventId, source, shiftId)} onClose={onClose}>
      {e ? (
        <EventDetailView
          key={e.id}
          event={e}
          org={org}
          source={source}
          queue={[]}
          onNext={() => undefined}
          panelAssessment={sourceKind && ON_OPEN_SOURCES.has(sourceKind) ? 'request' : 'observe'}
          refreshAssessment={() => ev.reload(true)}
          onChanged={async () => {
            await ev.reload(true)
            onChanged()
          }}
        />
      ) : (
        <PageState error={ev.error} onRetry={() => void ev.reload()} />
      )}
    </SidePanel>
  )
}

export function EpisodePanel({
  org,
  source,
  shiftId,
  index,
  onGo,
  onClose,
}: {
  org: string
  source: string
  shiftId: string
  index: number
  onGo: (index: number) => void
  onClose: () => void
}) {
  const d = useAsync(
    () => api.get<EpisodeDetail>(orgUrl(org, `/shifts/${shiftId}/episodes/${index}`)),
    [org, shiftId, index],
  )
  const [win, setWin] = useState<WindowKey>(DEFAULT_WINDOW)
  const [showAll, setShowAll] = useState(false)
  return (
    <SidePanel
      title={`Замедление цикла · эпизод ${index}`}
      fullUrl={episodeUrl(shiftId, source, index)}
      onClose={onClose}
    >
      {d.data ? (
        <>
          <EpisodeHeader detail={d.data} onGo={onGo} />
          <EpisodeStats episode={d.data.episode} />
          <EpisodeCyclesPanel
            detail={d.data}
            org={org}
            shiftId={shiftId}
            win={win}
            onWindow={setWin}
            onGo={onGo}
            showAll={showAll}
            onToggleAll={() => setShowAll((v) => !v)}
          />
        </>
      ) : (
        <PageState error={d.error} onRetry={() => void d.reload()} />
      )}
    </SidePanel>
  )
}
