/**
 * Экран «Станок» — контракт `GET machines/{machine}/history` и правила показа без JSX.
 * Всё считает сервер (`app/shifts/history.py`): ленты от начала смены, часы смены, находки, профиль
 * цикла. Здесь только формат и текст находки — с числом смен рядом, чтобы закономерность по малой
 * выборке не читалась как правило.
 */
import type { RepairOrder } from '../../shared/types'
import { pct } from '../../shared/format'
import { plural } from '../../shared/plural'

export interface HistoryPart {
  state: string
  from_s: number
  to_s: number
}

export interface HistoryShift {
  shift_id: string
  shift: string
  date: string
  product: string
  start: string
  end: string
  complete: boolean
  open: boolean
  incomplete_reasons: string[]
  good: number | null
  target_good: number
  fulfillment: number | null
  oee: number | null
  stop_seconds: number
  no_signal_seconds: number
  ideal_cycle_s: number
  timeline: HistoryPart[]
  cycle_bins: (number | null)[]
}

export interface HourStats {
  hour: number
  run_seconds: number
  stop_seconds: number
  no_signal_seconds: number
  stop_shifts: number
  no_signal_shifts: number
}

export interface Finding {
  state: 'STOP' | 'NO_SIGNAL'
  from_hour: number
  to_hour: number
  share: number
  shifts_in_window: number
  /** В старом ответе без ссылок остаётся доступна история станка. */
  shift_ids?: string[]
  shifts_with_state: number
  shifts_total: number
}

export interface MachineHistory {
  machine: string
  source: string
  machines: string[]
  hours: number
  cycle_bin_minutes: number
  shifts: HistoryShift[]
  by_hour: HourStats[]
  repairs?: RepairOrder[]
  stop_causes?: {
    by_category: Record<string, { event_count: number; planned_stop_seconds: number; shift_ids: string[] }>
    pending_events: number
  }
  findings: Finding[]
  cycle_profile: (number | null)[]
}

const FINDING_SUBJECT: Record<Finding['state'], string> = {
  STOP: 'Остановки',
  NO_SIGNAL: 'Потери связи',
}

/** Меньше стольких смен — подписываем, что это наблюдение, а не правило. */
export const FEW_SHIFTS = 10

/** «Потери связи — чаще всего на 5–6-м часу смены: 80% всех минут, в 3 из 5 смен». */
export function findingText(f: Finding): string {
  const hours = f.from_hour === f.to_hour ? `${f.from_hour}-м часу` : `${f.from_hour}–${f.to_hour}-м часу`
  const shifts = `${f.shifts_in_window} из ${f.shifts_total} ${plural(f.shifts_total, 'смены', 'смен', 'смен')}`
  return `${FINDING_SUBJECT[f.state]} — чаще всего на ${hours} смены: ${pct(f.share)} всех минут, в ${shifts}.`
}

/** Доля смены 0…1 для положения отрезка на растре. */
export const shiftShare = (seconds: number, hours: number) => Math.min(1, Math.max(0, seconds / (hours * 3600)))

/** Часы смены для подписей оси: «1 ч», «2 ч», … */
export const hourLabels = (hours: number) => Array.from({ length: hours }, (_, i) => `${i + 1} ч`)
