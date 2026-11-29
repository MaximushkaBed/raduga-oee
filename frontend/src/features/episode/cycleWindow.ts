/**
 * Окно графика экрана 04 — правила без JSX.
 *
 * По умолчанию график показывает эпизод ±10 минут: эти циклы уже есть в карточке эпизода
 * (`GET /shifts/{id}/episodes/{N}` → `window_cycles`), лишних запросов нет. Окно пошире
 * (±30 мин, ±1 ч, вся смена) читается из ленты циклов `GET /shifts/{id}/cycles?start&end&limit&cursor`
 * страницами по номеру цикла, а соседние замедления — из `GET /shifts/{id}/episodes?start&end`
 * (specs/backend/modules/production.md). Окно не выходит за границы смены.
 */
import type { Episode } from '../../shared/types'
import { int, ms } from '../../shared/format'
import type { CycleRow } from '../charts'
import type { EpisodeDetail } from './types'

export type WindowKey = '10' | '30' | '60' | 'shift'

/** Варианты окна; `pad` — минут до и после эпизода, `null` — вся смена. */
export const WINDOWS: { key: WindowKey; label: string; pad: number | null }[] = [
  { key: '10', label: '±10 мин', pad: 10 },
  { key: '30', label: '±30 мин', pad: 30 },
  { key: '60', label: '±1 ч', pad: 60 },
  { key: 'shift', label: 'Вся смена', pad: null },
]

/** Окно карточки эпизода: его циклы приходят вместе с карточкой. */
export const DEFAULT_WINDOW: WindowKey = '10'

/** Циклов на странице ленты (максимум, который принимает сервер). */
export const CYCLE_PAGE = 500
/** Предел страниц на одно окно: 40 × 500 = 20 000 циклов — больше, чем бывает в смене. */
export const MAX_PAGES = 40

/** Эпизод из списка `GET /shifts/{id}/episodes` (без ссылок на свидетельства). */
export type WindowEpisode = Omit<Episode, 'evidence_ids'>

export interface CyclePage {
  data: CycleRow[]
  next_cursor: number | null
}

export interface EpisodeList {
  data: WindowEpisode[]
  method: string
}

/** Окно из адреса (`?win=`); незнакомое значение — окно по умолчанию. */
export function parseWindow(v: string | null): WindowKey {
  return WINDOWS.some((w) => w.key === v) ? (v as WindowKey) : DEFAULT_WINDOW
}

/** Значение для адреса: окно по умолчанию в адрес не пишем. */
export const windowParam = (key: WindowKey) => (key === DEFAULT_WINDOW ? null : key)

const iso = (t: number) => new Date(t).toISOString()

/**
 * Границы окна. Для окна по умолчанию — ровно то, что прислал сервер в карточке; для остальных —
 * эпизод ± `pad` минут, обрезанные границами смены (у идущей смены — текущим моментом).
 */
export function windowBounds(d: EpisodeDetail, key: WindowKey, now = Date.now()): { start: string; end: string } {
  if (key === DEFAULT_WINDOW) return d.window
  const lo = ms(d.context.shift_start)
  const hi = Math.max(lo, Math.min(ms(d.context.shift_end), now))
  const pad = WINDOWS.find((w) => w.key === key)!.pad
  if (pad === null) return { start: iso(lo), end: iso(hi) }
  const p = pad * 60_000
  return {
    start: iso(Math.max(lo, ms(d.episode.start) - p)),
    end: iso(Math.min(hi, ms(d.episode.end) + p)),
  }
}

/**
 * Все циклы окна по страницам: курсор — последний выданный номер цикла, `null` — конец выборки.
 * `truncated` — сработал предел страниц, показана только начальная часть окна.
 */
export async function loadWindowCycles(
  fetchPage: (cursor: number | null) => Promise<CyclePage>,
  maxPages = MAX_PAGES,
): Promise<{ cycles: CycleRow[]; truncated: boolean }> {
  const cycles: CycleRow[] = []
  let cursor: number | null = null
  for (let page = 0; page < maxPages; page++) {
    const r: CyclePage = await fetchPage(cursor)
    cycles.push(...r.data)
    if (r.next_cursor === null) return { cycles, truncated: false }
    cursor = r.next_cursor
  }
  return { cycles, truncated: true }
}

/**
 * Эпизоды для графика: из списка, пересекающие показанное окно (список мог прийти для нового окна
 * раньше циклов), текущий — всегда, даже если список не пришёл.
 */
export function chartEpisodes(
  current: EpisodeDetail['episode'],
  list: WindowEpisode[] | null,
  bounds: { start: string; end: string },
): Pick<Episode, 'index' | 'start' | 'end' | 'avg_duration_s'>[] {
  const lo = ms(bounds.start)
  const hi = ms(bounds.end)
  const others = (list ?? []).filter((e) => e.index !== current.index && ms(e.end) > lo && ms(e.start) < hi)
  return [...others, current].sort((a, b) => ms(a.start) - ms(b.start))
}

/** Подпись под графиком: какое окно показано и сколько в нём других замедлений. */
export function windowCaption(key: WindowKey, others: number, truncated: boolean, shown: number): string {
  const pad = WINDOWS.find((w) => w.key === key)!.pad
  const what =
    pad === null
      ? 'Показана вся смена.'
      : pad === 60
        ? 'Показан эпизод и по часу до и после него.'
        : `Показан эпизод и по ${pad} минут до и после него.`
  const more = others > 0 ? ` Других замедлений в окне: ${others} — нажмите полосу на графике, чтобы открыть.` : ''
  const cut = truncated ? ` Показаны первые ${int(shown)} циклов окна.` : ''
  return what + more + cut
}
