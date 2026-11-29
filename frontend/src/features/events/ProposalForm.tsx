/**
 * Форма «Предложить причину»: категория, комментарий и отметки свидетельств карточки. Отправка
 * и ключ идемпотентности — в `useProposalSubmit`, тело запроса — в `proposals.ts`.
 */
import { useState, type FormEvent } from 'react'
import { CATEGORIES, CATEGORY_TITLES } from '../../shared/format'
import type { Evidence, Proposal } from '../../shared/types'
import { evidenceAuthor, evidenceWhen } from './labels'
import { buildProposalRequest, evidenceKey, referableEvidence } from './proposals'
import { useProposalSubmit } from './useProposalSubmit'

/**
 * Категория не предвыбрана ни решением мастера, ни предложением ИИ: это собственное мнение
 * сотрудника, и подставленный за него вариант исказил бы, что он на самом деле предложил.
 */
export function ProposalForm({
  org,
  eventId,
  evidence,
  onSaved,
  onDone,
  onCancel,
}: {
  org: string
  eventId: string
  evidence: Evidence[]
  /** перечитать карточку после отправки и по «Обновить карточку» */
  onSaved: () => Promise<void>
  onDone: (saved: Proposal) => void
  onCancel: () => void
}) {
  const [category, setCategory] = useState<string | null>(null)
  const [comment, setComment] = useState('')
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const { saving, error, submit } = useProposalSubmit(org, eventId, onSaved)
  const referable = referableEvidence(evidence)

  function toggle(key: string) {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  function send(ev: FormEvent) {
    ev.preventDefault()
    if (!category) return
    void submit(buildProposalRequest(category, comment, evidence, selected), onDone)
  }

  return (
    <form className="proposal-form" onSubmit={send} aria-label="Предложить причину">
      <div className="muted small">
        Предложение увидит мастер. Причину в сводке меняет только его решение — отправка её не подтверждает.
      </div>
      <div className="radios" role="radiogroup" aria-label="Предлагаемая причина">
        {CATEGORIES.map((c) => (
          <label key={c} className={`radio${category === c ? ' checked' : ''}`}>
            <input
              type="radio"
              name="proposal-category"
              value={c}
              checked={category === c}
              onChange={() => setCategory(c)}
            />
            {CATEGORY_TITLES[c]}
          </label>
        ))}
      </div>
      <label className="comment">
        Комментарий (необязательно)
        <textarea
          value={comment}
          onChange={(ev) => setComment(ev.target.value)}
          maxLength={1000}
          rows={2}
          placeholder="Что вы видели у станка"
        />
      </label>
      {referable.length > 0 && (
        <fieldset className="proposal-evidence">
          <legend className="muted">На какие свидетельства опираетесь</legend>
          {referable.map((r) => {
            const key = evidenceKey(r)
            return (
              <label key={key} className="proposal-check">
                <input type="checkbox" checked={selected.has(key)} onChange={() => toggle(key)} />
                <span>
                  <b>
                    {evidenceAuthor(r)} · {evidenceWhen(r)}
                  </b>{' '}
                  — {r.text}
                </span>
              </label>
            )
          })}
        </fieldset>
      )}
      {error && (
        <div className="alert alert-error" role="alert">
          {error.msg}
          {error.refresh && (
            <button type="button" className="btn btn-ghost" onClick={() => void onSaved()}>
              Обновить карточку
            </button>
          )}
        </div>
      )}
      <div className="actions">
        <button type="submit" className="btn btn-primary" disabled={saving || !category}>
          {saving ? 'Отправка…' : 'Отправить предложение'}
        </button>
        <button type="button" className="btn btn-ghost" onClick={onCancel} disabled={saving}>
          Отмена
        </button>
      </div>
    </form>
  )
}
