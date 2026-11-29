/**
 * Чистая логика сравнения двух смен на экране 16: выбор по умолчанию, подпись смены в списке и
 * обновление адреса (строки таблицы — `compare/rows.ts`). Все числа — с сервера (`GET /shifts/{id}/analysis`), здесь только
 * форматирование; неизвестное — «—», не 0.
 */
import { date } from '../../shared/format'
import type { ShiftOption, Summary } from './types'

/**
 * Начальная пара: из `?a=&b=` (чтобы «назад» со смены вернул сравнение), иначе первые две смены дня,
 * иначе первые две доступные смены; пустая строка — выбирать не из чего.
 */
export function defaultComparePair(o: Summary, a: string | null, b: string | null): [string, string] {
  const options = o.all_shifts
  return [
    a ?? o.machines[0]?.shift_id ?? options[0]?.shift_id ?? '',
    b ?? o.machines[1]?.shift_id ?? options[1]?.shift_id ?? '',
  ]
}

/** Подпись смены в выпадающем списке: «станок · смена · дата». */
export const shiftOptionLabel = (s: ShiftOption): string => `${s.machine} · ${s.shift} · ${date(s.date)}`

/** Можно ли сравнивать: обе смены выбраны и они разные. */
export const canCompare = (a: string, b: string): boolean => Boolean(a && b && a !== b)

/** Адрес после успешного сравнения: пара сохраняется в `?a=&b=`. Исходный объект не меняется. */
export function withComparePair(search: URLSearchParams, a: string, b: string): URLSearchParams {
  const next = new URLSearchParams(search)
  next.set('a', a)
  next.set('b', b)
  return next
}

/** Новый день — новые смены, поэтому выбор для сравнения сбрасывается. Исходный объект не меняется. */
export function withDay(search: URLSearchParams, day: string): URLSearchParams {
  const next = new URLSearchParams(search)
  next.set('date', day)
  next.delete('a')
  next.delete('b')
  return next
}
