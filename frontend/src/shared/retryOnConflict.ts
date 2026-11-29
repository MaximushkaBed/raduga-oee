/**
 * Повтор команды прогона при 409 `version_conflict` (гонка с шагом движка, ADR-0009).
 * Безопасно: при 409 сервер откатывает команду целиком, двойного действия не будет.
 * Сервер уже ждёт шаг под блокировкой строки (ADR-0015), так что 409 редок — повтор остаётся страховкой.
 * Любая другая ошибка отдаётся сразу.
 */
import { ApiError } from './api'

/** Сколько раз повторить после первой попытки и пауза между попытками, мс (меньше одного тика движка). */
const CONFLICT_RETRIES = 3
const CONFLICT_RETRY_DELAY_MS = 150

/** Конфликт версий, который сервер просит просто повторить. */
export function isVersionConflict(e: unknown): boolean {
  return e instanceof ApiError && e.status === 409 && e.code === 'version_conflict'
}

/**
 * Выполняет `fn`; при 409 `version_conflict` повторяет до `retries` раз с паузой `delayMs`.
 * Последняя ошибка (или любая другая) пробрасывается вызывающему без изменений.
 */
export async function retryOnConflict<T>(
  fn: () => Promise<T>,
  retries: number = CONFLICT_RETRIES,
  delayMs: number = CONFLICT_RETRY_DELAY_MS,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn()
    } catch (e) {
      if (!isVersionConflict(e) || attempt >= retries) throw e
      await new Promise((resolve) => setTimeout(resolve, delayMs))
    }
  }
}
