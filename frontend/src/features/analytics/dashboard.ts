/**
 * Дашборд «Аналитика» — контракт `GET analytics/dashboard` и правила показа без JSX.
 * Все итоги считает сервер (`app/shifts/analytics.py`, docs/architecture/README.md «Дашборд аналитики»):
 * взвешенный OEE, минуты причин, секунды по часам смены. Здесь только формулировки и масштаб графиков.
 */
import { pct } from '../../shared/format'
import type { Finding } from '../machine/history'

export type CauseOrigin = 'master' | 'ai' | 'unreviewed'

export interface DashboardTotals {
  shifts: number
  complete_shifts: number
  oee: number | null
  fulfillment: number | null
  reject_share: number | null
  stop_seconds: number
  unreviewed_stop_seconds: number
  ai_stop_seconds: number
  no_signal_seconds: number
}

export interface DashboardCause {
  category: string
  title: string
  origin: CauseOrigin
  seconds: number
  events: number
  shift_ids: string[]
  share: number | null
  cumulative_share: number | null
}

export interface DashboardShift {
  shift_id: string
  shift: string
  machine: string
  date: string
  complete: boolean
  open: boolean
  incomplete_reasons: string[]
  oee: number | null
  fulfillment: number | null
  stop_seconds: number
  no_signal_seconds: number
  stop_by_hour: number[]
  no_signal_by_hour: number[]
}

export interface DashboardMachine extends DashboardTotals {
  machine: string
  top_causes: DashboardCause[]
  findings: Finding[]
}

export interface AnalyticsDashboard {
  source: string
  machine: string | null
  machines: string[]
  hours: number
  totals: DashboardTotals
  pareto: { total_seconds: number; items: DashboardCause[] }
  shifts: DashboardShift[]
  machine_cards: DashboardMachine[]
}

/** Подпись происхождения причины: предложение ИИ не должно читаться как решение мастера. */
export const ORIGIN_LABEL: Record<CauseOrigin, string> = {
  master: 'подтвердил мастер',
  ai: 'предложил ИИ, ждёт мастера',
  unreviewed: 'причина не установлена',
}

/**
 * Заголовок блока причин — вывод, а не название графика («Переналадка — 41% простоя»).
 * Если впереди неразобранное, вывод другой: сначала надо разобрать остановки.
 */
export function paretoHeadline(items: DashboardCause[]): string {
  const top = items[0]
  if (!top || top.share === null) return 'Остановок нет'
  if (top.origin === 'unreviewed') return `У ${pct(top.share)} простоя причина ещё не установлена`
  const who = top.origin === 'ai' ? ' (по предложению ИИ)' : ''
  return `Больше всего простоя — ${top.title.toLowerCase()}${who}: ${pct(top.share)}`
}

/** Насыщенность ячейки тепловой карты 0…1: доля от самой «тяжёлой» ячейки на карте. */
export function heatStrength(seconds: number, max: number): number {
  if (max <= 0 || seconds <= 0) return 0
  // нижний порог: даже минута простоя должна отличаться от пустой ячейки
  return Math.max(0.12, Math.min(1, seconds / max))
}

/** Самая большая ячейка карты — общий масштаб для всех строк, чтобы смены сравнивались честно. */
export const heatMax = (rows: { stop_by_hour: number[] }[]) => rows.reduce((m, r) => Math.max(m, ...r.stop_by_hour), 0)

/**
 * Строки тепловой карты по станкам, внутри — по времени: повторяющийся час простоя одного станка складывается
 * в тёмную колонку, а не теряется между сменами соседнего станка. Порядок смен сервера сохраняется.
 */
export const byMachine = <T extends { machine: string }>(rows: T[]): T[] =>
  [...rows].sort((a, b) => a.machine.localeCompare(b.machine))

/** Подпись под «Простоем»: сначала то, что требует мастера, — без причины, затем только гипотеза ИИ. */
export function downtimeNote(
  t: { unreviewed_stop_seconds: number; ai_stop_seconds: number },
  fmt: (s: number) => string,
) {
  if (t.unreviewed_stop_seconds > 0) return `${fmt(t.unreviewed_stop_seconds)} без установленной причины`
  if (t.ai_stop_seconds > 0) return `${fmt(t.ai_stop_seconds)} — только предложение ИИ, ждёт мастера`
  return 'причины всех остановок подтвердил мастер'
}

/** Смены по станкам с сохранением порядка внутри станка — для тренда: у каждого станка своя линия. */
export function machineGroups<T extends { machine: string }>(rows: T[]): [string, T[]][] {
  const out = new Map<string, T[]>()
  for (const r of rows) out.set(r.machine, [...(out.get(r.machine) ?? []), r])
  return [...out].sort(([a], [b]) => a.localeCompare(b))
}

/** Минуты в ячейке тепловой карты: меньше минуты — «<1», а не «0» на закрашенной ячейке. */
export const cellMinutes = (seconds: number) =>
  seconds <= 0 ? '' : seconds < 60 ? '<1' : String(Math.round(seconds / 60))

/** Подпись строки карты и точки тренда: «S01 · TPA-01». */
export const shiftLabel = (s: { shift: string; machine: string }) => `${s.shift} · ${s.machine}`
