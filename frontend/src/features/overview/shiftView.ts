/**
 * Чистая логика экрана 01 «Обзор смены»: состояние адреса (вкладка, эпизод), ссылки на соседние экраны
 * и текстовые подписи. Числа считает сервер (`backend/app/shifts/metrics.py`); здесь только форматирование,
 * неизвестное — «—», не 0.
 */
import { qs } from '../../shared/api'
import { CATEGORY_TITLES, int, minutes, pct } from '../../shared/format'
import type { Metrics } from '../../shared/types'
import { plural } from '../../shared/plural'

/** Первая крошка обзора смены и сводки (экраны 01 и 16), в том числе в состоянии загрузки и ошибки. */
export const AREA_CRUMB = 'Пластмассы'

export type Tab = 'cycles' | 'states' | 'output'

/** Вкладки панели графиков в порядке показа. */
export const TABS: [Tab, string][] = [
  ['cycles', 'Циклы'],
  ['states', 'Ход смены'],
  ['output', 'Выпуск'],
]

/** Запасной опрос идущей смены, если SSE недоступен: компромисс между свежестью и нагрузкой (ADR-0014). */
export const LIVE_POLL_MS = 2000

export type Losses = NonNullable<Metrics['losses']>

/** Вкладка из `?tab=`; по умолчанию — циклы. Значение не проверяется: неизвестная вкладка ничего не рисует. */
export const parseTab = (search: URLSearchParams): Tab => (search.get('tab') as Tab) || 'cycles'

/** Выбранный эпизод из `?episode=N`; нет параметра — `null`. */
export const parseEpisode = (search: URLSearchParams): number | null =>
  search.get('episode') ? Number(search.get('episode')) : null

/** Адрес с другой вкладкой. Исходный объект не меняется. */
export function withTab(search: URLSearchParams, tab: Tab): URLSearchParams {
  const next = new URLSearchParams(search)
  next.set('tab', tab)
  return next
}

/** Экран 04 «Циклы» с выбранным эпизодом; источник передаём дальше, чтобы он не сменился молча. */
export const episodeUrl = (shiftId: string, source: string, episode: number): string =>
  `/shifts/${shiftId}/cycles${qs({ source, episode: String(episode) })}`

/** Экран 03 «Остановка» с источником и сменой — чтобы «назад» вернул в контекст этой смены. */
export const eventUrl = (eventId: string, source: string, shiftId: string): string =>
  `/events/${eventId}${qs({ source, shift: shiftId })}`

/** Подпись состояния в таблице «Ход смены»; NO_SIGNAL — «неизвестно», а не простой. */
export function stateTitle(state: string): string | undefined {
  if (state === 'NO_SIGNAL') return 'Нет связи (неизвестно)'
  return ({ RUN: 'Работа', STOP: 'Остановка', BREAK: 'Перерыв' } as Record<string, string>)[state]
}

/** Длительность интервала в секундах по ISO-границам. */
export const intervalSeconds = (start: string, end: string): number =>
  (new Date(end).getTime() - new Date(start).getTime()) / 1000

/**
 * Подпись под годными: недовыпуск, перевыпуск или «не установлен», если сервер не знает недовыпуска.
 * Ровно по заданию — «Задание выполнено», а не «Перевыпуск 0 шт».
 */
export function shortfallText(shortfall: number | null, overrun: number | null): string {
  if (shortfall == null) return 'Недовыпуск не установлен'
  if (shortfall > 0) return `Недовыпуск ${int(shortfall)} шт`
  return overrun ? `Перевыпуск ${int(overrun)} шт` : 'Задание выполнено'
}

/**
 * Доля брака от выпуска. Неизвестный брак или выпуск — «—»: подставить вместо неизвестного брака 0
 * значило бы показать «0% выпуска», то есть выдать неизвестное за ноль.
 */
export const rejectShareText = (rejected: number | null, produced: number | null): string =>
  rejected != null && produced ? `${pct(rejected / produced)} выпуска` : '—'

/**
 * «на N участках»: как в макете, четыре участка — словом («на четырёх участках»), иначе числом;
 * предложный падеж по последней цифре: «на 1 участке», «на 21 участке», но «на 11 участках».
 */
export const episodeSitesPhrase = (n: number): string => {
  if (n === 4) return 'четырёх участках'
  return `${n} ${plural(n, 'участке', 'участках', 'участках')}`
}

/**
 * Простой по причинам из решений мастера одной строкой; `pending` — остановки ещё без решения.
 * Порядок категорий — как в `CATEGORY_TITLES`.
 */
export function downtimeReasonsText(cats: Record<string, number>): string {
  return Object.entries(CATEGORY_TITLES)
    .filter(([k]) => cats[k] > 0)
    .map(([k, t]) => `${t} ${minutes(cats[k])}`)
    .concat(cats.pending > 0 ? [`на проверке ${minutes(cats.pending)}`] : [])
    .join(', ')
}

/** Ширины сегментов полосы потерь в процентах (CSS). `|| 1` — без потерь полоса пустая, а не NaN%. */
export function lossShares(l: Losses): { stops: string; slowdown: string; scrap: string } {
  const total = l.total_units || 1
  const share = (units: number) => `${(units / total) * 100}%`
  return { stops: share(l.stops_units), slowdown: share(l.slowdown_units), scrap: share(l.scrap_units) }
}
