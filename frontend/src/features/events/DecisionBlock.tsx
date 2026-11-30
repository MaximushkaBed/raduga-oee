/**
 * Блок «Решение мастера» на экране 03. ИИ только предлагает категорию; окончательное решение —
 * мастер, и проверяет его право сервер (ADR-0007). Правила версий и идемпотентности — в
 * `useDecisionSave` (ADR-0006).
 */
import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { orgUrl, qs } from '../../shared/api'
import { dateTime } from '../../shared/format'
import type { EventDetail, EventRow } from '../../shared/types'
import { choiceDiffers, nextPendingEvent, type DecisionResult } from './decision'
import { DecisionForm } from './DecisionForm'
import { DecisionHistory } from './DecisionHistory'
import { DecisionReceipt } from './DecisionReceipt'
import { useDecisionSave } from './useDecisionSave'

/**
 * Решение мастера о причине остановки.
 *
 * - Без права `decide` — только просмотр сохранённого решения: неработающее подтверждение
 *   не показывается (ТЗ).
 * - Если ИИ предложил категорию, она предвыбрана: «Подтвердить» сохраняет её, «Изменить причину»
 *   переводит фокус в выбор. Мастер может дополнить категорию результатом осмотра.
 * - `expected_version` и `Idempotency-Key` — см. `useDecisionSave`: при 409 предлагается «Обновить данные».
 */
export function DecisionBlock({
  event,
  org,
  source,
  onSaved,
  queue,
  onNext,
  suggested,
}: {
  event: EventDetail
  org: string
  /** источник из адреса: «К обзору смены» не должен молча переключать его на первый */
  source: string
  onSaved: () => Promise<void>
  queue: EventRow[]
  onNext: (id: string) => void
  suggested: string | null
}) {
  const [saved, setSaved] = useState<DecisionResult | null>(null)
  // PUT уже подтвердил эту версию, пока фоновое перечитывание карточки ещё идёт.
  const current = saved && saved.decision.revision > (event.decision?.revision ?? 0) ? saved.decision : event.decision
  const [editing, setEditing] = useState(!current)
  const [choice, setChoice] = useState<string | null>(current?.category ?? suggested)
  const [comment, setComment] = useState('')
  const { saving, error, save, evidenceChanged, acceptEvidence } = useDecisionSave(
    orgUrl(org, `/events/${event.id}/decision`),
    event.version,
    event.evidence_hash,
    onSaved,
  )

  // предложение ИИ может прийти позже монтирования (анализ закончился) — тогда предвыбираем его
  useEffect(() => {
    if (!current && choice === null && suggested) setChoice(suggested)
  }, [suggested, current, choice])

  const differs = choiceDiffers(choice, current, suggested)
  const nextPending = useMemo(() => nextPendingEvent(queue, event.id), [queue, event.id])

  if (!event.permissions.decide) return <DecisionReadOnly event={event} />

  function submit() {
    if (!choice) return
    void save(choice, comment, (result) => {
      setSaved(result)
      setEditing(false)
      setComment('')
    })
  }

  return (
    <div className="decision">
      <h3>Решение мастера</h3>
      {current && !editing ? (
        <>
          {saved && (
            <DecisionReceipt
              result={saved}
              currentRevision={current.revision}
              assessment={event.assessment_history.find(
                (item) =>
                  item.id === saved.decision.based_on_assessment_id &&
                  saved.applied_revision === saved.decision.revision,
              )}
            />
          )}
          <p className="decision-current">
            <b>{current.category_title}</b> · {current.author}, {dateTime(current.created_at)} · версия{' '}
            {current.revision}
            {current.comment && <> — «{current.comment}»</>}
          </p>
          <div className="actions">
            {nextPending && (
              <button type="button" className="btn btn-primary" onClick={() => onNext(nextPending.id)}>
                Следующая на проверке
              </button>
            )}
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => {
                setChoice(current.category)
                setComment(current.comment ?? '')
                setSaved(null)
                acceptEvidence()
                setEditing(true)
              }}
              disabled={saving}
            >
              Изменить решение
            </button>
            <Link className="btn btn-ghost" to={`/shifts/${event.shift_id}${qs({ source })}`}>
              К обзору смены
            </Link>
          </div>
        </>
      ) : (
        <DecisionForm
          current={current}
          suggested={suggested}
          choice={choice}
          onChoice={setChoice}
          comment={comment}
          onComment={setComment}
          differs={differs}
          saving={saving}
          error={error}
          onSave={submit}
          onRefresh={() => void onSaved()}
          onReviewEvidence={evidenceChanged ? acceptEvidence : undefined}
          onCancel={() => setEditing(false)}
        />
      )}
      <DecisionHistory decisions={event.decision_history} assessments={event.assessment_history} />
    </div>
  )
}

/** Решение без права `decide`: только сохранённая причина или пояснение, кто может её подтвердить. */
function DecisionReadOnly({ event }: { event: EventDetail }) {
  const current = event.decision
  return (
    <div className="decision">
      <h3>Решение мастера</h3>
      {current ? (
        <p>
          <b>{current.category_title}</b> · {current.author}, {dateTime(current.created_at)}
          {current.comment && <> — «{current.comment}»</>}
        </p>
      ) : (
        <p className="muted">Решение не сохранено. Подтверждать причину может мастер этого участка.</p>
      )}
      <DecisionHistory decisions={event.decision_history} assessments={event.assessment_history} />
    </div>
  )
}
