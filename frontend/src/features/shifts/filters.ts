/** Параметры списка смен. Период включает обе даты; итог совпадает с плашкой в строке. */
import type { ShiftSummary } from '../../shared/types'
import { shiftTone } from './tone'

const keys = ['q', 'machine', 'from', 'to', 'result'] as const
export type ShiftFilter = (typeof keys)[number]

export function hasShiftFilters(params: URLSearchParams) {
  return keys.some((key) => Boolean(params.get(key)))
}

/** Сброс оставляет источник, историческую отсечку и отмеченные для сравнения смены. */
export function clearShiftFilters(params: URLSearchParams) {
  const next = new URLSearchParams(params)
  keys.forEach((key) => next.delete(key))
  return next
}

/** Станок и отсечку уже применил сервер. Остальные условия отбирают строки одного ответа. */
export function filterShifts(rows: ShiftSummary[], params: URLSearchParams) {
  const terms = (params.get('q') ?? '').toLowerCase().trim().split(/\s+/).filter(Boolean)
  const from = params.get('from')
  const to = params.get('to')
  const result = params.get('result')
  return rows.filter((row) => {
    if ((from && row.date < from) || (to && row.date > to)) return false
    if (result && shiftTone(row) !== result) return false
    const text = [row.external_id, row.machine, row.product].join(' ').toLowerCase()
    return terms.every((term) => text.includes(term))
  })
}
