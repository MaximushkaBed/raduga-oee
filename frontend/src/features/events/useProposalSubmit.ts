import { useRef, useState } from 'react'
import { api, orgUrl } from '../../shared/api'
import type { Proposal } from '../../shared/types'
import {
  proposalFailure,
  proposalHeaders,
  proposalSignature,
  type ProposalFailure,
  type ProposalRequest,
} from './proposals'

/**
 * Отправка предложения сотрудника (`POST /events/{id}/proposals`).
 *
 * `Idempotency-Key` создаётся один раз на содержимое и переиспользуется при повторе после обрыва
 * связи: сервер вернёт уже сохранённое предложение (200), а не запишет второе. Если сотрудник
 * изменил категорию, комментарий или отметки, ключ новый — тот же ключ с другим содержимым сервер
 * отклоняет 409 `idempotency_conflict`. После успеха ключ сбрасывается: следующее предложение — новое.
 */
export function useProposalSubmit(org: string, eventId: string, onSaved: () => Promise<void>) {
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<ProposalFailure | null>(null)
  const idem = useRef<{ key: string; signature: string } | null>(null)

  /**
   * Отправляет предложение. `onDone` вызывается сразу после ответа сервера, до перечитывания карточки:
   * форма закрывается, не дожидаясь перезагрузки.
   */
  async function submit(body: ProposalRequest, onDone: (saved: Proposal) => void) {
    setSaving(true)
    setError(null)
    const signature = proposalSignature(body)
    if (idem.current?.signature !== signature) idem.current = { key: crypto.randomUUID(), signature }
    try {
      const saved = await api.post<Proposal>(
        orgUrl(org, `/events/${eventId}/proposals`),
        body,
        proposalHeaders(idem.current.key),
      )
      idem.current = null
      onDone(saved)
      await onSaved()
    } catch (err) {
      const failure = proposalFailure(err)
      setError(failure)
      if (failure.resetKey) idem.current = null
    } finally {
      setSaving(false)
    }
  }

  return { saving, error, submit, clearError: () => setError(null) }
}
