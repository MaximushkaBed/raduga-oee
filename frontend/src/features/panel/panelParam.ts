/**
 * Боковая панель поверх экрана хранится в адресе (`?panel=event:<id>` или `?panel=episode:<N>`):
 * ссылкой можно поделиться, «назад» закрывает панель, обновление страницы её не теряет.
 */

export type PanelRef = { kind: 'event'; id: string } | { kind: 'episode'; index: number }

/** Разбор `?panel=`; незнакомое значение — панели нет. */
export function parsePanel(search: URLSearchParams): PanelRef | null {
  const raw = search.get('panel') ?? ''
  const [kind, value] = [raw.slice(0, raw.indexOf(':')), raw.slice(raw.indexOf(':') + 1)]
  if (kind === 'event' && value) return { kind: 'event', id: value }
  const index = Number(value)
  if (kind === 'episode' && Number.isInteger(index) && index > 0) return { kind: 'episode', index }
  return null
}

/** Адрес с открытой панелью (или без неё — `null`); остальные параметры не трогаются. */
export function withPanel(search: URLSearchParams, panel: PanelRef | null): URLSearchParams {
  const next = new URLSearchParams(search)
  if (panel === null) next.delete('panel')
  else next.set('panel', panel.kind === 'event' ? `event:${panel.id}` : `episode:${panel.index}`)
  return next
}
