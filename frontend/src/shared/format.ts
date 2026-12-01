/**
 * Форматирование чисел и времени для интерфейса (ADR-0012).
 *
 * Сервер отдаёт точные значения в ISO 8601 и `null` для неизвестного; округление и местное время —
 * только здесь. Правило ТЗ: неизвестное показывается «—», никогда не 0.
 * Все даты выводятся в поясе завода (Asia/Almaty, UTC+05:00 без перехода на летнее время),
 * независимо от пояса браузера проверяющего.
 */
const TZ = 'Asia/Almaty'
/** Полдень местного дня: от него день не «уезжает» на соседний при переводе в любой пояс. */
const LOCAL_NOON = 'T12:00:00+05:00'

const intFmt = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 })
const decimalFmt = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 })
const pct1 = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 1, maximumFractionDigits: 1 })
const dateFmt = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', year: 'numeric', timeZone: TZ })
const timeFmt = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit', timeZone: TZ })
const timeSecFmt = new Intl.DateTimeFormat('ru-RU', {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  timeZone: TZ,
})
const dateTimeFmt = new Intl.DateTimeFormat('ru-RU', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: TZ,
})

/** Целое с разделителем тысяч: «1 368»; `null` → «—». */
export const int = (n: number | null | undefined) => (n == null ? '—' : intFmt.format(n))

/** Среднее время цикла в секундах с точностью до сотой. */
export const cycleSeconds = (n: number) => `${decimalFmt.format(n)} с`

/** Доля 0..1 → «91,2%». Целые проценты без дробной части: «76%». */
export function pct(x: number | null | undefined, digits: 'auto' | 1 = 'auto') {
  if (x == null) return '—'
  const v = x * 100
  if (digits === 'auto' && Math.abs(v - Math.round(v)) < 0.05) return `${Math.round(v)}%`
  return `${pct1.format(v)}%`
}

/** До достижения задания подпись ограничена 99,9%; остальные значения округляются до ближайшей десятой. */
export function fulfillmentPercent(value: number | null) {
  return pct(value !== null && value < 1 ? Math.min(value, 0.999) : value, 1)
}

/** Секунды → «50 мин» (округление до минуты); `null` → «—». */
export const minutes = (sec: number | null | undefined) =>
  sec == null ? '—' : `${intFmt.format(Math.round(sec / 60))} мин`
/**
 * «1 ноября 2026». Голая дата `YYYY-MM-DD` трактуется как полдень по Алматы: `new Date('2026-11-01')`
 * дал бы полночь UTC, и в западных поясах вышло бы 31 октября.
 */
export const date = (iso: string) => dateFmt.format(new Date(iso.length === 10 ? `${iso}${LOCAL_NOON}` : iso))
export const time = (iso: string) => timeFmt.format(new Date(iso))
export const timeSec = (iso: string) => timeSecFmt.format(new Date(iso))
export const dateTime = (iso: string) => dateTimeFmt.format(new Date(iso))
/** Интервал «09:40–10:10» по местному времени. */
export const range = (a: string, b: string) => `${time(a)}–${time(b)}`
/** ISO → миллисекунды эпохи; для координат на графиках. */
export const ms = (iso: string) => new Date(iso).getTime()

/** Категории причин остановки (контракт API) и их подписи; порядок кнопок в решении мастера — `CATEGORIES`. */
export const CATEGORY_TITLES: Record<string, string> = {
  failure: 'Поломка',
  changeover: 'Переналадка',
  material_wait: 'Ожидание сырья',
  other: 'Иное',
}
export const CATEGORIES = ['failure', 'changeover', 'material_wait', 'other'] as const

/** Состояния станка. NO_SIGNAL — «неизвестно», а не простой (ТЗ). */
export const STATE_TITLES: Record<string, string> = {
  RUN: 'Работа',
  STOP: 'Остановка',
  BREAK: 'Перерыв',
  NO_SIGNAL: 'Нет связи',
}
