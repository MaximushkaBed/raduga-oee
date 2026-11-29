/**
 * Разбор одной остановки на экране 03: шапка со статусом, лента состояний вокруг остановки,
 * доказательства с исходными записями, анализ ИИ, предложения сотрудников и решение мастера.
 */
import { useState } from 'react'
import { api, errorText, orgUrl } from '../../shared/api'
import { minutes, range } from '../../shared/format'
import type { EventDetail, EventRow } from '../../shared/types'
import { StateBar } from '../charts'
import { AiBlock } from './AiBlock'
import { DecisionBlock } from './DecisionBlock'
import { suggestedCategory } from './decision'
import { EvidenceList } from './EvidenceList'
import { ProposalsBlock } from './ProposalsBlock'
import { reviewTitle, reviewTone } from './labels'
import { RawRecordDialog } from './RawRecordDialog'
import { stopWindow } from './timeWindow'
import { useRawRecord } from './useRawRecord'

/**
 * Монтируется заново на каждое событие (`key` в `EventsPage`), чтобы черновик решения
 * не перетекал между событиями.
 */
export function EventDetailView({
  event,
  org,
  source,
  onChanged,
  queue,
  onNext,
}: {
  event: EventDetail
  org: string
  source: string
  onChanged: () => Promise<void>
  queue: EventRow[]
  onNext: (id: string) => void
}) {
  const { raw, open: openRaw, close: closeRaw } = useRawRecord(org, source, event.shift)
  const [askError, setAskError] = useState<string | null>(null)
  const [asking, setAsking] = useState(false)
  const win = stopWindow(event.start, event.end)

  /** Запускает анализ ИИ; дальше ход анализа подхватывает `EventsPage` (SSE или запасной опрос). */
  async function ask() {
    setAsking(true)
    setAskError(null)
    try {
      await api.post(orgUrl(org, `/events/${event.id}/assessments`))
      await onChanged()
    } catch (err) {
      setAskError(errorText(err, 'Не удалось запустить анализ.'))
    } finally {
      setAsking(false)
    }
  }

  return (
    <>
      <div className="detail-head">
        <h2>Остановка {range(event.start, event.end)}</h2>
        <div className="detail-meta">
          <span className={`status status-${reviewTone(event.review_status)} pill`}>
            <i /> {reviewTitle(event.review_status)}
          </span>
          <span className="muted">Длительность</span> <b>{minutes(event.duration_seconds)}</b>
        </div>
      </div>
      <StateBar states={event.states} start={win.start} end={win.end} highlight={event.record_id} showTimes />

      <EvidenceList evidence={event.evidence} canReadRaw={event.permissions.raw_read} onOpenRaw={openRaw} />
      {raw && <RawRecordDialog raw={raw} onClose={closeRaw} />}

      <AiBlock event={event} asking={asking} askError={askError} onAsk={ask} />

      {/* Предложения — перед решением: мастер читает мнения сотрудников, а затем решает сам. */}
      <ProposalsBlock event={event} org={org} onChanged={onChanged} onOpenRaw={openRaw} />

      <DecisionBlock
        event={event}
        org={org}
        source={source}
        onSaved={onChanged}
        queue={queue}
        onNext={onNext}
        suggested={suggestedCategory(event.assessment)}
      />
    </>
  )
}
