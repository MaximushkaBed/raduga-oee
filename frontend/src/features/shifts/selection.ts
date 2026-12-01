/**
 * Выбор смен для сравнения на экране 02 — правила без JSX.
 *
 * ТЗ экрана 02: «Выделение строки не равно её выбору для сравнения» — переход по строке и отметка
 * для сравнения разные действия. Сравнить можно от двух до четырёх смен: больше четырёх столбцов
 * не читаются рядом даже на широком экране. Выбор хранится в адресе (`?cmp=id1,id2,…`) в порядке отметки,
 * чтобы «назад» со смены вернул тот же набор; первая отмеченная — база, к которой считается изменение.
 */

/** Наименьшее число смен, при котором есть что сравнивать. */
export const COMPARE_MIN = 2
/** Наибольшее число смен в одном сравнении. */
export const COMPARE_MAX = 4

/** Выбранные смены из `?cmp=`: не больше `COMPARE_MAX`, без пустых и повторов, в порядке отметки. */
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
 * Отметить или снять смену. Сверх `COMPARE_MAX` отметить нельзя — сначала снимите одну из выбранных:
 * молча заменить старую выбранную значило бы сравнить не то, что человек выбирал.
 */
export function toggleSelection(ids: string[], id: string): string[] {
  if (ids.includes(id)) return ids.filter((x) => x !== id)
  return ids.length >= COMPARE_MAX ? ids : [...ids, id]
}
