/**
 * Адрес экрана 17: `?tab=org`, `?member=…`, `?invite=1`. Выбранный участник и открытое приглашение
 * хранятся в адресе, чтобы боковая панель переживала перезагрузку.
 */

/**
 * Новый набор параметров с `k = v` (`null` — удалить). Участник и приглашение — взаимоисключающие
 * панели: открытие одной закрывает другую. Исходный объект не меняется.
 */
export function withMembersParam(search: URLSearchParams, k: string, v: string | null): URLSearchParams {
  const next = new URLSearchParams(search)
  if (v === null) next.delete(k)
  else next.set(k, v)
  if (k === 'member' && v) next.delete('invite')
  if (k === 'invite' && v) next.delete('member')
  return next
}
