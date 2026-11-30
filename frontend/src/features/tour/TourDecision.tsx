/**
 * Шаг 3 тура: решение мастера в личной копии. Форма и защита от повторов — те же, что на экране 03
 * (`DecisionForm`, `useDecisionSave`, ADR-0006), меняется только адрес команды. Форма открыта, пока
 * сервер разрешает решение (`permissions.decide` — только до завершения шага 3).
 */
import { useState } from 'react'
import type { EventDetail } from '../../shared/types'
import { choiceDiffers } from '../events/decision'
import { DecisionForm } from '../events/DecisionForm'
import { useDecisionSave } from '../events/useDecisionSave'
import { TourDecisionSummary } from './TourParts'
import { tourUrl } from './tour'

export function TourDecision({
  sessionId,
  event,
  onSaved,
}: {
  sessionId: string
  event: EventDetail
  onSaved: () => Promise<void>
}) {
  const current = event.decision
  // ИИ в учебной копии может и не оценивать остановку — тогда предвыбора нет
  const suggested = event.assessment?.status === 'proposed' ? event.assessment.category : null
  const [editing, setEditing] = useState(!current)
  const [choice, setChoice] = useState<string | null>(current?.category ?? suggested)
  const [comment, setComment] = useState('')
  const { saving, error, save, evidenceChanged, acceptEvidence } = useDecisionSave(
    tourUrl(sessionId, `/workspace/events/${encodeURIComponent(event.id)}/decision`),
    event.version,
    event.evidence_hash,
    onSaved,
  )

  if (!event.permissions.decide || (current && !editing))
    return (
      <div className="decision">
        <h3>Решение мастера</h3>
        <TourDecisionSummary event={event} />
        {event.permissions.decide && (
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => {
              setChoice(current?.category ?? suggested)
              setComment(current?.comment ?? '')
              acceptEvidence()
              setEditing(true)
            }}
          >
            Изменить решение
          </button>
        )}
      </div>
    )

  return (
    <div className="decision">
      <h3>Категория по решению мастера</h3>
      <DecisionForm
        current={current}
        suggested={suggested}
        choice={choice}
        onChoice={setChoice}
        comment={comment}
        onComment={setComment}
        differs={choiceDiffers(choice, current, suggested)}
        saving={saving}
        error={error}
        onSave={() => {
          if (!choice) return
          void save(choice, comment, () => {
            setEditing(false)
            setComment('')
          })
        }}
        onRefresh={() => void onSaved()}
        onReviewEvidence={evidenceChanged ? acceptEvidence : undefined}
        onCancel={() => setEditing(false)}
      />
    </div>
  )
}
