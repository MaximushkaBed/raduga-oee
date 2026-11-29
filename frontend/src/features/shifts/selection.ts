/**
 * Выбор двух смен для сравнения на экране 02 — правила без JSX.
 *
 * ТЗ экрана 02: «Выделение строки не равно её выбору для сравнения» — переход по строке и отметка
 * для сравнения разные действия; «Сравнить» доступно ровно при двух выбранных сменах. Выбор хранится
 * в адресе (`?cmp=id1,id2`), чтобы «назад» со смены вернул ту же пару.
 */

/** Сколько смен сравниваем. */
export const COMPARE_MAX = 2

/** Выбранные смены из `?cmp=`: не больше двух, без пустых и повторов. */
export function parseSelection(search: URLSearchParams): string[] {
  const raw = (search.get('cmp') ?? '').split(',').filter(Boolean)
  return Array.from(new Set(raw)).slice(0, COMPARE_MAX)
}

/** Адрес с новым выбором; пустой выбор убирает параметр. Исходный объект не меняется. */
export function withSelection(search: URLSearchParams, ids: string[]): URLSearchParams {
  const next = new URLSearchParams(search)
  if (ids.length) next.set('cmp', ids.join(','))
  else next.delete('cmp')
  return next
}

/**
 * Отметить или снять смену. Третью отметить нельзя — сначала снимите одну из двух:
 * молча заменить старую выбранную значило бы сравнить не то, что человек выбирал.
 */
export function toggleSelection(ids: string[], id: string): string[] {
  if (ids.includes(id)) return ids.filter((x) => x !== id)
  return ids.length >= COMPARE_MAX ? ids : [...ids, id]
}
