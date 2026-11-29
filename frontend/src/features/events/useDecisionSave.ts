import { useRef, useState } from 'react'
import { api, orgUrl } from '../../shared/api'
import { buildDecisionRequest, decisionFailure, decisionHeaders, type DecisionFailure } from './decision'

/**
 * Сохранение решения мастера (`PUT /events/{id}/decision`) с защитой от гонок и повторов (ADR-0006).
 *
 * - `expected_version` — оптимистичная блокировка: если событие успели изменить (новое решение,
 *   новые свидетельства), сервер отвечает 409 и интерфейс предлагает «Обновить данные».
 * - `Idempotency-Key` создаётся один раз на попытку сохранения и переиспользуется при повторе после
 *   сетевой ошибки, чтобы двойная отправка не создала две ревизии. После успеха или 409 ключ
 *   сбрасывается: следующее сохранение — уже другое намерение.
 */
export function useDecisionSave(org: string, eventId: string, version: number, onSaved: () => Promise<void>) {
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<DecisionFailure | null>(null)
  const idemKey = useRef<string | null>(null)

  /**
   * Сохраняет выбор. `onDone` вызывается сразу после ответа сервера, до перезагрузки события,
   * очереди и шапки: форма закрывается, не дожидаясь трёх запросов.
   */
  async function save(choice: string, comment: string, onDone: () => void) {
    setSaving(true)
    setError(null)
    idemKey.current ??= crypto.randomUUID()
    try {
      await api.put(
        orgUrl(org, `/events/${eventId}/decision`),
        buildDecisionRequest(choice, comment, version),
        decisionHeaders(idemKey.current),
      )
      idemKey.current = null
      onDone()
      await onSaved()
    } catch (err) {
      const failure = decisionFailure(err)
      setError(failure)
      if (failure.conflict) idemKey.current = null
    } finally {
      setSaving(false)
    }
  }

  return { saving, error, save }
}
