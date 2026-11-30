import { useRef, useState } from 'react'
import { api } from '../../shared/api'
import {
  buildDecisionRequest,
  decisionFailure,
  decisionHeaders,
  decisionSignature,
  type DecisionFailure,
  type DecisionResult,
} from './decision'

/**
 * Сохранение решения мастера (`PUT …/events/{id}/decision`) с защитой от гонок и повторов (ADR-0006).
 * `url` — адрес команды: рабочая организация (экран 03) или личная копия учебного тура (экран 15).
 * `expected_version`: если событие успели изменить, сервер отвечает 409 и экран предлагает «Обновить данные».
 * `Idempotency-Key` переиспользуется при повторе того же решения после сетевой ошибки (двух ревизий
 * не будет); новая причина или комментарий — новый ключ. После успеха или 409 ключ сбрасывается.
 */
export function useDecisionSave(
  url: string,
  version: number,
  evidenceHash: string | undefined,
  onSaved: () => Promise<void>,
) {
  const [reviewedHash, setReviewedHash] = useState(evidenceHash)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<DecisionFailure | null>(null)
  const idem = useRef<{ key: string; signature: string } | null>(null)

  /**
   * Сохраняет выбор. `onDone` вызывается сразу после ответа сервера, до перезагрузки события,
   * очереди и шапки: форма закрывается, не дожидаясь трёх запросов.
   */
  async function save(choice: string, comment: string, onDone: (result: DecisionResult) => void) {
    setSaving(true)
    setError(null)
    const body = buildDecisionRequest(choice, comment, version, reviewedHash)
    const signature = decisionSignature(body)
    if (idem.current?.signature !== signature) idem.current = { key: crypto.randomUUID(), signature }
    try {
      const result = await api.put<DecisionResult>(url, body, decisionHeaders(idem.current.key))
      idem.current = null
      onDone(result)
      await onSaved()
    } catch (err) {
      const failure = decisionFailure(err)
      setError(failure)
      if (failure.resetKey) idem.current = null
    } finally {
      setSaving(false)
    }
  }

  function acceptEvidence() {
    setReviewedHash(evidenceHash)
    setError(null)
  }

  return { saving, error, save, acceptEvidence, evidenceChanged: reviewedHash !== evidenceHash }
}
