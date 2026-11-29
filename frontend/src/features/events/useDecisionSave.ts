import { useRef, useState } from 'react'
import { api, orgUrl } from '../../shared/api'
import {
  buildDecisionRequest,
  decisionFailure,
  decisionHeaders,
  decisionSignature,
  type DecisionFailure,
} from './decision'

/**
 * Сохранение решения мастера (`PUT /events/{id}/decision`) с защитой от гонок и повторов (ADR-0006).
 *
 * - `expected_version` — оптимистичная блокировка: если событие успели изменить (новое решение,
 *   новые свидетельства), сервер отвечает 409 и интерфейс предлагает «Обновить данные».
 * - `Idempotency-Key` создаётся один раз на решение и переиспользуется при повторе того же решения после
 *   сетевой ошибки, чтобы двойная отправка не создала две ревизии. Если мастер изменил причину или
 *   комментарий, ключ новый: сервер связывает ключ с содержимым и на чужое содержимое отвечает
 *   409 `idempotency_conflict`. После успеха или 409 ключ сбрасывается.
 */
export function useDecisionSave(org: string, eventId: string, version: number, onSaved: () => Promise<void>) {
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<DecisionFailure | null>(null)
  const idem = useRef<{ key: string; signature: string } | null>(null)

  /**
   * Сохраняет выбор. `onDone` вызывается сразу после ответа сервера, до перезагрузки события,
   * очереди и шапки: форма закрывается, не дожидаясь трёх запросов.
   */
  async function save(choice: string, comment: string, onDone: () => void) {
    setSaving(true)
    setError(null)
    const body = buildDecisionRequest(choice, comment, version)
    const signature = decisionSignature(body)
    if (idem.current?.signature !== signature) idem.current = { key: crypto.randomUUID(), signature }
    try {
      await api.put(orgUrl(org, `/events/${eventId}/decision`), body, decisionHeaders(idem.current.key))
      idem.current = null
      onDone()
      await onSaved()
    } catch (err) {
      const failure = decisionFailure(err)
      setError(failure)
      if (failure.resetKey) idem.current = null
    } finally {
      setSaving(false)
    }
  }

  return { saving, error, save }
}
