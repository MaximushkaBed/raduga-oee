/** Общие правила показа пояснений. Сервер повторно проверяет право на конкретный станок. */
import { ApiError } from './api'
import type { Capabilities } from './types'

export function canExplain(caps: Pick<Capabilities, 'permissions'> | null, machine: string): boolean {
  return caps?.permissions['ai.ask']?.machines.includes(machine) ?? false
}

export function explanationErrorText(e: unknown): string {
  if (!(e instanceof ApiError)) return 'Не удалось получить пояснение.'
  if (e.code === 'not_configured') return 'ИИ на этом стенде не подключён.'
  if (e.code === 'rate_limited') return 'Модель сейчас перегружена. Попробуйте ещё раз через минуту.'
  if (e.code === 'connection_error') return 'Нет связи с моделью. Попробуйте ещё раз.'
  if (e.code === 'invalid_output') return 'Модель ответила не по правилам. Получите новое пояснение или откройте смену.'
  return e.message
}
