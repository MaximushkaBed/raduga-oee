const TZ = 'Asia/Almaty'

const intFmt = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 })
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

export const int = (n: number | null | undefined) => (n == null ? '—' : intFmt.format(n))

/** Доля 0..1 → «91,2%». Целые проценты без дробной части: «76%». */
export function pct(x: number | null | undefined, digits: 'auto' | 1 = 'auto') {
  if (x == null) return '—'
  const v = x * 100
  if (digits === 'auto' && Math.abs(v - Math.round(v)) < 0.05) return `${Math.round(v)}%`
  return `${pct1.format(v)}%`
}

export const minutes = (sec: number | null | undefined) =>
  sec == null ? '—' : `${intFmt.format(Math.round(sec / 60))} мин`
export const date = (iso: string) => dateFmt.format(new Date(iso.length === 10 ? `${iso}T12:00:00+05:00` : iso))
export const time = (iso: string) => timeFmt.format(new Date(iso))
export const timeSec = (iso: string) => timeSecFmt.format(new Date(iso))
export const dateTime = (iso: string) => dateTimeFmt.format(new Date(iso))
export const range = (a: string, b: string) => `${time(a)}–${time(b)}`
export const ms = (iso: string) => new Date(iso).getTime()

export const CATEGORY_TITLES: Record<string, string> = {
  failure: 'Поломка',
  changeover: 'Переналадка',
  material_wait: 'Ожидание сырья',
  other: 'Иное',
}
export const CATEGORIES = ['failure', 'changeover', 'material_wait', 'other'] as const

export const STATE_TITLES: Record<string, string> = {
  RUN: 'Работа',
  STOP: 'Остановка',
  BREAK: 'Перерыв',
  NO_SIGNAL: 'Нет связи',
}
