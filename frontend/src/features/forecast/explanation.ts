/**
 * Пояснение ИИ к выпущенному прогнозу (`POST /forecasts/{id}/explanation`, экран 07) — правила без JSX.
 *
 * Модель только объясняет уже посчитанный прогноз по снимку данных на момент его выпуска
 * (backend/app/forecasts/explanation.py): число, диапазон и тренд считает модель тренда (ADR-0011),
 * ИИ их не меняет и не делает нового прогноза. Сервер проверяет ответ модели: ссылки на смены —
 * только из входов прогноза, иначе 502 `invalid_output` (ADR-0005). Пояснение не сохраняется —
 * его просят заново, поэтому интерфейс подписывает, что это текст модели, а не результат расчёта.
 */
import { ApiError } from '../../shared/api'
import type { Capabilities } from '../../shared/types'

/** Ответ сервера: текст, смены-основания (подмножество входов прогноза) и модель. */
export interface ForecastExplanation {
  explanation: string
  source_shifts: string[]
  model: string
}

/** Можно ли просить пояснение: право `ai.ask` на станок прогона (сервер проверит его ещё раз). */
export function canExplain(caps: Pick<Capabilities, 'permissions'> | null, machine: string): boolean {
  const p = caps?.permissions['ai.ask']
  return !!p && p.machines.includes(machine)
}

/**
 * Текст ошибки для человека. «Не настроено» — честное состояние стенда без ключа модели, а не сбой:
 * пояснение просто недоступно, сам прогноз от этого не зависит.
 */
export function explanationErrorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === 'not_configured')
      return 'ИИ на этом стенде не подключён: пояснение недоступно. Сам прогноз посчитан без ИИ.'
    if (e.code === 'rate_limited') return 'Модель сейчас перегружена. Попробуйте ещё раз через минуту.'
    if (e.code === 'connection_error') return 'Нет связи с моделью. Попробуйте ещё раз.'
    if (e.code === 'invalid_output')
      return 'Модель ответила не по правилам (например, сослалась на смену вне расчёта) — такой ответ не показываем.'
    return e.message
  }
  return 'Не удалось получить пояснение.'
}
