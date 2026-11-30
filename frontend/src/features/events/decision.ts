/**
 * Правила решения мастера без JSX: тело `PUT /events/{id}/decision`, разбор ошибки сохранения,
 * предвыбор категории и «следующая на проверке». Решение — новая ревизия (ADR-0006): устаревшая
 * `expected_version` → 409 `version_conflict`; ключ идемпотентности живёт, пока не изменилось
 * содержимое (`decisionSignature`), иначе 409 `idempotency_conflict`.
 */
import { ApiError, errorText } from '../../shared/api'
import type { Assessment, Decision, EventRow } from '../../shared/types'

/** Результат PUT. Распределение относится к принятой версии, общие показатели — к смене при ответе. */
export interface DecisionResult {
  decision: Decision
  applied_revision: number
  allocation: { from_category: string; to_category: string; seconds: number }
  invariants: { stop_seconds: number; oee: number | null }
}

/** Тело запроса решения мастера. */
export interface DecisionRequest {
  category: string
  /** пустой комментарий — `null`, а не пустая строка: в истории не появляется «— «»» */
  comment: string | null
  /** версия события, которую видел мастер; если событие успели изменить, сервер ответит 409 */
  expected_version: number
  expected_evidence_hash?: string
}

/**
 * Собирает тело `PUT /events/{id}/decision`. Комментарий обрезается по краям так же, как на сервере:
 * «Меняли форму » и «Меняли форму» — одно и то же решение и при повторе дают один ключ.
 */
export function buildDecisionRequest(
  category: string,
  comment: string,
  expectedVersion: number,
  evidenceHash?: string,
): DecisionRequest {
  return {
    category,
    comment: comment.trim() || null,
    expected_version: expectedVersion,
    expected_evidence_hash: evidenceHash,
  }
}

/** Отпечаток содержимого решения: при его смене повтор — уже другое намерение и нужен новый ключ. */
export function decisionSignature(r: DecisionRequest): string {
  return JSON.stringify([r.category, r.comment, r.expected_version, r.expected_evidence_hash])
}

/** Заголовки запроса решения: ключ идемпотентности одной попытки сохранения. */
export function decisionHeaders(idempotencyKey: string): Record<string, string> {
  return { 'Idempotency-Key': idempotencyKey }
}

/**
 * Ошибка сохранения для показа. `conflict` — событие изменилось (409 `version_conflict`), нужно
 * «Обновить данные»; `resetKey` — прежний ключ больше не годится и следующая отправка берёт новый.
 */
export interface DecisionFailure {
  msg: string
  conflict: boolean
  resetKey: boolean
}

/**
 * Разбирает ошибку сохранения:
 * - 409 `idempotency_conflict` — с этим ключом сервер уже принял другое содержимое (например, мастер
 *   сменил причину после обрыва связи и сервер успел принять первую отправку). Данные не устарели,
 *   поэтому это не «конфликт версий»: берём новый ключ и просим обновить и проверить решение;
 * - прочий 409 — событие изменилось, нужно «Обновить данные»; ключ сбрасывается;
 * - сетевая ошибка и прочее — ключ сохраняется для повтора того же решения.
 */
export function decisionFailure(err: unknown): DecisionFailure {
  if (err instanceof ApiError && err.status === 409 && err.code === 'idempotency_conflict')
    return {
      msg: 'Первая отправка этого решения уже дошла до сервера с другим содержимым. Обновите данные и проверьте решение.',
      conflict: true,
      resetKey: true,
    }
  const conflict = err instanceof ApiError && err.status === 409
  return {
    msg: errorText(err, 'Не удалось сохранить решение.'),
    conflict,
    resetKey: conflict,
  }
}

/**
 * Категория, предложенная ИИ, которую можно предвыбрать. Только «предложение» и «нужно уточнить»:
 * при ошибке, нехватке свидетельств или идущем анализе предлагать нечего.
 */
export function suggestedCategory(as: Assessment | null): string | null {
  return as && (as.status === 'proposed' || as.status === 'needs_clarification') ? as.category : null
}

/**
 * Отличается ли выбор мастера от «опорной» категории — сохранённого решения, а если его нет,
 * предложения ИИ. От этого зависит подпись основной кнопки.
 */
export function choiceDiffers(choice: string | null, current: Decision | null, suggested: string | null): boolean {
  return choice !== null && choice !== (current?.category ?? suggested)
}

/** Следующая неподтверждённая остановка очереди (кроме текущей) для кнопки «Следующая на проверке». */
export function nextPendingEvent(queue: EventRow[], currentId: string): EventRow | undefined {
  return queue.find((q) => q.id !== currentId && q.review_status !== 'confirmed')
}
