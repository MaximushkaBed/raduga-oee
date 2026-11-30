/**
 * Типы экрана 16 «Сводка руководителя»: ответ `GET /overview?source&date`. Числа (годные, выполнение, OEE,
 * простой) посчитаны сервером; `null` — неизвестно, а не 0.
 */

export interface SummaryRow {
  shift_id: string
  shift: string
  machine: string
  product: string
  complete: boolean
  open: boolean
  incomplete_reasons: string[]
  good: number | null
  target_good: number
  fulfillment: number | null
  shortfall: number | null
  oee: number | null
  stop_seconds: number
  no_signal_seconds: number
  stops: number
  pending_events: number
  slowdown_episodes: number
  slowdown_units: number | null
  /** границы смены и лента состояний — для мини-графика хода смены на схеме участка */
  start?: string
  end?: string
  timeline?: TimelinePart[]
}

/** Отрезок ленты состояний смены (`metrics.state_timeline`), до границы известного. */
export interface TimelinePart {
  state: 'RUN' | 'STOP' | 'BREAK' | 'NO_SIGNAL' | string
  start: string
  end: string
}

export interface Summary {
  context: { source: string; source_title: string; date: string | null; dates: string[] }
  totals: {
    machines: number
    shifts: number
    below_target: number
    incomplete: number
    downtime_machine_seconds: number
    products: string[]
  }
  machines: SummaryRow[]
  attention: { kind: string; machine: string; shift: string; shift_id: string; title: string; text: string }[]
  /** `filters` — область очереди всех доступных смен дня; без даты (старый ответ) — `null` */
  pending_events: {
    count: number
    first_shift_id: string | null
    filters?: { source: string; date: string; status: string } | null
  }
  all_shifts: ShiftOption[]
  /** может ли пользователь подтверждать причины остановок; старый ответ без поля — считаем, что может */
  permissions?: { decide: boolean }
}

export type Totals = Summary['totals']
export type AttentionItem = Summary['attention'][number]

/** Смена, доступная для сравнения (любой день из области доступа). */
export interface ShiftOption {
  shift_id: string
  shift: string
  machine: string
  date: string
  product: string
}
