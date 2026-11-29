/** Локальные типы экрана 05 «Новый сценарий». */

/** Действующий норматив станка (по последней его смене); `null` — смен станка ещё нет. */
export interface Baseline {
  machine_id: string
  ideal_cycle_s: number | null
  active_cavities: number | null
  target_good: number | null
  product: string | null
  from_shift: string | null
  from_date?: string
}
