/**
 * Экран 02 «Смены» по дням — правила без JSX.
 *
 * Строка списка — смена одного станка, а на заводе «смена» звучит как рабочий период всего участка.
 * Поэтому строки собраны под датой: «1 ноября — TPA-01 и TPA-02», и «10 смен» не читаются как 10 дней.
 * Порядок дней и строк внутри дня — как в ответе сервера (по началу смены), здесь ничего не сортируется.
 */
import { plural } from '../../shared/plural'
import { shiftTone } from './tone'

interface DayShift {
  date: string
  machine: string
  complete: boolean
  open?: boolean
  fulfillment: number | null
}

export interface ShiftDay<T extends DayShift> {
  date: string
  shifts: T[]
}

/** Смены, сгруппированные по дате в порядке первого появления даты в ответе. */
export function groupByDay<T extends DayShift>(rows: T[]): ShiftDay<T>[] {
  const days = new Map<string, T[]>()
  for (const r of rows) {
    const list = days.get(r.date)
    if (list) list.push(r)
    else days.set(r.date, [r])
  }
  return Array.from(days, ([date, shifts]) => ({ date, shifts }))
}

/**
 * Итог дня в заголовке группы: «2 станка · 1 не выполнено · 1 без итога».
 * «Все выполнены» — только если итог известен у каждой смены дня: неполная смена не считается выполненной.
 */
export function dayNote(shifts: DayShift[]): string {
  const machines = new Set(shifts.map((s) => s.machine)).size
  const tones = shifts.map(shiftTone)
  const below = tones.filter((t) => t === 'below').length
  const none = tones.filter((t) => t === 'none').length
  const open = tones.filter((t) => t === 'open').length
  const parts = [`${machines} ${plural(machines, 'станок', 'станка', 'станков')}`]
  if (below) parts.push(`${below} не ${plural(below, 'выполнена', 'выполнены', 'выполнены')}`)
  if (none) parts.push(`${none} без итога`)
  if (open) parts.push(`${open} ${plural(open, 'идёт', 'идут', 'идут')}`)
  if (!below && !none && !open) parts.push(shifts.length === 1 ? 'задание выполнено' : 'все выполнены')
  return parts.join(' · ')
}
