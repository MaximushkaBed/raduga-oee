/**
 * Повтор запроса при конфликте версий с фоновым движком эмулятора.
 *
 * Зачем: команда прогону (`POST /runs/{id}/commands`: скорость, пауза, «до конца смены», «следующая
 * смена») и фоновый движок, который каждые 0,25 с продвигает часы прогона, меняют одну строку
 * `simulation_runs` под оптимистической блокировкой (ADR-0006, ADR-0009). Пока прогон идёт, команда
 * часто проигрывает гонку тику и получает 409 `version_conflict` «Прогон изменился. Повторите команду.»,
 * и кнопка срабатывала только со второго-третьего нажатия.
 *
 * Почему повтор безопасен: при 409 сервер откатывает транзакцию команды целиком — её эффект не
 * применён, поэтому повтор той же команды не даёт двойного действия (в том числе для «следующей
 * смены»). Повторяется только `version_conflict`; любая другая ошибка (нет прав, прогон завершён,
 * неверная скорость, сеть) отдаётся сразу.
 *
 * Это обход гонки на клиенте. Правильный фикс — на сервере: команда должна брать блокировку строки
 * прогона или сама повторять транзакцию при конфликте с движком.
 */
import { ApiError } from './api'

/** Сколько раз повторить после первой попытки и пауза между попытками, мс (меньше одного тика движка). */
export const CONFLICT_RETRIES = 3
export const CONFLICT_RETRY_DELAY_MS = 150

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
