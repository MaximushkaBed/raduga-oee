/**
 * Правила решения мастера без JSX: тело `PUT /events/{id}/decision`, разбор ошибки сохранения,
 * предвыбор категории и «следующая на проверке».
 *
 * Версии и конкуренция — ADR-0006: решение сохраняется новой ревизией, `expected_version` —
 * оптимистичная блокировка (устаревшая версия → 409 `version_conflict`), повтор с тем же
 * `Idempotency-Key` не создаёт вторую ревизию.
 */
import { ApiError } from '../../shared/api'
import type { Assessment, Decision, EventRow } from '../../shared/types'

/** Тело запроса решения мастера. */
export interface DecisionRequest {
  category: string
  /** пустой комментарий — `null`, а не пустая строка: в истории не появляется «— «»» */
  comment: string | null
  /** версия события, которую видел мастер; если событие успели изменить, сервер ответит 409 */
  expected_version: number
}

/** Собирает тело `PUT /events/{id}/decision`. */
export function buildDecisionRequest(category: string, comment: string, expectedVersion: number): DecisionRequest {
  return { category, comment: comment || null, expected_version: expectedVersion }
}

/** Заголовки запроса решения: ключ идемпотентности одной попытки сохранения. */
export function decisionHeaders(idempotencyKey: string): Record<string, string> {
  return { 'Idempotency-Key': idempotencyKey }
}

/** Ошибка сохранения для показа; `conflict` — 409: событие изменилось, нужно «Обновить данные». */
export interface DecisionFailure {
  msg: string
  conflict: boolean
}

/**
 * Разбирает ошибку сохранения. При 409 ключ идемпотентности нужно сбросить: после обновления данных
 * следующее сохранение — уже другое намерение; при сетевой ошибке ключ сохраняется для повтора.
 */
export function decisionFailure(err: unknown): DecisionFailure {
  const conflict = err instanceof ApiError && err.status === 409
  return { msg: err instanceof ApiError ? err.message : 'Не удалось сохранить решение.', conflict }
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
 * предложения ИИ. От этого зависит, нужен ли комментарий и какая кнопка показывается.
 */
export function choiceDiffers(choice: string | null, current: Decision | null, suggested: string | null): boolean {
  return choice !== null && choice !== (current?.category ?? suggested)
}

/** Следующая неподтверждённая остановка очереди (кроме текущей) для кнопки «Следующая на проверке». */
export function nextPendingEvent(queue: EventRow[], currentId: string): EventRow | undefined {
  return queue.find((q) => q.id !== currentId && q.review_status !== 'confirmed')
}
