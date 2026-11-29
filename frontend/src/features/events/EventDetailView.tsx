/**
 * Разбор одной остановки на экране 03: шапка со статусом, лента состояний вокруг остановки,
 * доказательства с исходными записями, анализ ИИ, предложения сотрудников и решение мастера.
 */
import { useState } from 'react'
import { api, ApiError, orgUrl } from '../../shared/api'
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
  e,
  org,
  source,
  onChanged,
  queue,
  onNext,
}: {
  e: EventDetail
  org: string
  source: string
  onChanged: () => Promise<void>
  queue: EventRow[]
  onNext: (id: string) => void
}) {
  const { raw, open: openRaw, close: closeRaw } = useRawRecord(org, source, e.shift)
  const [askError, setAskError] = useState<string | null>(null)
  const [asking, setAsking] = useState(false)
  const win = stopWindow(e.start, e.end)

  /** Запускает анализ ИИ; дальше ход анализа подхватывает опрос в `EventsPage`. */
  async function ask() {
    setAsking(true)
    setAskError(null)
    try {
      await api.post(orgUrl(org, `/events/${e.id}/assessments`))
      await onChanged()
    } catch (err) {
      setAskError(err instanceof ApiError ? err.message : 'Не удалось запустить анализ.')
    } finally {
      setAsking(false)
    }
  }

  return (
    <>
      <div className="detail-head">
        <h2>Остановка {range(e.start, e.end)}</h2>
        <div className="detail-meta">
          <span className={`status status-${reviewTone(e.review_status)} pill`}>
            <i /> {reviewTitle(e.review_status)}
          </span>
          <span className="muted">Длительность</span> <b>{minutes(e.duration_seconds)}</b>
        </div>
      </div>
      <StateBar states={e.states} start={win.start} end={win.end} highlight={e.record_id} showTimes />

      <EvidenceList evidence={e.evidence} canReadRaw={e.permissions.raw_read} onOpenRaw={openRaw} />
      {raw && <RawRecordDialog raw={raw} onClose={closeRaw} />}

      <AiBlock e={e} asking={asking} askError={askError} onAsk={ask} />

      {/* Предложения — перед решением: мастер читает мнения сотрудников, а затем решает сам. */}
      <ProposalsBlock e={e} org={org} onChanged={onChanged} onOpenRaw={openRaw} />

      <DecisionBlock
        e={e}
        org={org}
        source={source}
        onSaved={onChanged}
        queue={queue}
        onNext={onNext}
        suggested={suggestedCategory(e.assessment)}
      />
    </>
  )
}
