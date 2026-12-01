/**
 * Разбор одной остановки на экране 03: шапка со статусом, ход всей смены,
 * доказательства с исходными записями, анализ ИИ, предложения сотрудников и решение мастера.
 */
import { minutes, range } from '../../shared/format'
import { useLiveUpdates } from '../../shared/useLiveUpdates'
import type { EventDetail, EventRow } from '../../shared/types'
import { RepairOrders } from './RepairOrders'
import { SimilarStops } from './SimilarStops'
import { StateBar, StateLegend } from '../charts'
import { AiBlock } from './AiBlock'
import { DecisionBlock } from './DecisionBlock'
import { suggestedCategory } from './decision'
import { LocalCauseHint } from './LocalCauseHint'
import { EvidenceList } from './EvidenceList'
import { ProposalsBlock } from './ProposalsBlock'
import { reviewTitle, reviewTone } from './labels'
import { RawRecordDialog } from './RawRecordDialog'
import { type PanelAssessmentMode, useEventAssessment } from './useEventAssessment'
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
  refreshAssessment = onChanged,
  panelAssessment,
  queue,
  onNext,
}: {
  event: EventDetail
  org: string
  source: string
  onChanged: () => Promise<void>
  refreshAssessment?: () => unknown
  panelAssessment?: PanelAssessmentMode
  queue: EventRow[]
  onNext: (id: string) => void
}) {
  const { raw, open: openRaw, close: closeRaw } = useRawRecord(org, source, event.shift, event.machine)
  const assessment = useEventAssessment(org, event, panelAssessment, onChanged, refreshAssessment)
  // На полном экране очередь уже перечитывает карточку при переходах ремонта. Панель смены подписана отдельно.
  useLiveUpdates(
    org,
    { repair_event_id: event.id },
    panelAssessment !== undefined && event.repairs !== undefined,
    10000,
    refreshAssessment,
  )

  return (
    <>
      <div className="detail-head">
        <h2>Остановка {range(event.start, event.end)}</h2>
        <div className="detail-meta">
          {/* та же плашка статуса, что у строки очереди слева */}
          <span className={`review-pill review-${reviewTone(event.review_status)}`}>
            {reviewTitle(event.review_status)}
          </span>
          <span className="muted">Длительность</span> <b>{minutes(event.duration_seconds)}</b>
        </div>
      </div>
      <figure className="event-shift-timeline">
        <figcaption>Ход смены {event.shift}</figcaption>
        <StateBar
          states={event.states}
          start={event.shift_start}
          end={event.shift_end}
          highlight={event.record_id}
          shiftScale
        />
        <StateLegend withUnknown={event.states.some((state) => state.state === 'NO_SIGNAL')} />
      </figure>

      <EvidenceList evidence={event.evidence} canReadRaw={event.permissions.raw_read} onOpenRaw={openRaw} />
      <LocalCauseHint hint={event.local_cause_hint} />
      {raw && <RawRecordDialog raw={raw} onClose={closeRaw} />}

      <SimilarStops key={org + event.id} org={org} eventId={event.id} source={event.source} />

      <AiBlock event={event} {...assessment} />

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
      <RepairOrders event={event} org={org} refresh={onChanged} />
    </>
  )
}
