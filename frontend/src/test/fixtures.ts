/**
 * Тестовые данные в форме ответов API (`shared/types.ts`). Значения — по мотивам смены S01 учебного
 * набора (08:00–16:00 по Алматы, идеальный цикл 30 с), но объём урезан до нескольких циклов.
 * Каждая фабрика принимает частичные переопределения.
 */
import type { Analysis, Episode, ForecastInfo, ForecastView, Metrics, StateRow } from '../shared/types'

/** Местное время смены S01 → ISO со смещением Алматы. */
export const at = (hhmmss: string, day = '2026-11-01') => `${day}T${hhmmss}+05:00`

export const SHIFT_START = at('08:00:00')
export const SHIFT_END = at('16:00:00')

/** Цикл в форме `/analysis`: время завершения и длительность. */
export const cycle = (no: number, end: string, duration_s: number, produced = 2) => ({ no, end, duration_s, produced })

/**
 * Серия смежных циклов одинаковой длительности: первый завершается в `firstEnd`, каждый следующий
 * начинается ровно в конце предыдущего.
 */
export function cycleRun(fromNo: number, firstEnd: string, count: number, duration_s: number, produced = 2) {
  const t0 = new Date(firstEnd).getTime()
  return Array.from({ length: count }, (_, i) =>
    cycle(fromNo + i, new Date(t0 + i * duration_s * 1000).toISOString(), duration_s, produced),
  )
}

export const state = (record_id: string, st: string, start: string, end: string): StateRow => ({
  record_id,
  state: st,
  start,
  end,
})

export function makeEpisode(overrides: Partial<Episode> = {}): Episode {
  return {
    index: 1,
    start: at('08:30:00'),
    end: at('09:10:00'),
    first_cycle_no: 61,
    last_cycle_no: 120,
    cycles: 60,
    produced: 120,
    avg_duration_s: 40,
    ideal_cycle_s: 30,
    loss_seconds: 600,
    loss_units: 20,
    evidence_ids: [],
    ...overrides,
  }
}

export function makeMetrics(overrides: Partial<Metrics> = {}): Metrics {
  return {
    complete: true,
    open: false,
    live: null,
    incomplete_reasons: [],
    diagnostics: [],
    planned_seconds: 27000,
    run_seconds: 24000,
    stop_seconds: 3000,
    no_signal_seconds: 0,
    break_seconds: 1800,
    coverage: 1,
    ideal_cycle_s: 30,
    active_cavities: 2,
    ideal_seconds_per_unit: 15,
    target_good: 1500,
    quality_scope: 'whole_shift',
    produced: 1440,
    rejected: 72,
    good: 1368,
    availability: 400 / 450,
    performance: 0.9,
    quality: 0.95,
    oee: 0.76,
    fulfillment: 1368 / 1500,
    shortfall: 132,
    overrun: null,
    losses: null,
    ...overrides,
  }
}

export function makeAnalysis(overrides: Partial<Analysis> = {}): Analysis {
  return {
    context: {
      organization: 'demo',
      source: 'training-01',
      source_title: 'Учебный набор',
      machine: 'TPA-01',
      shift: 'S01',
      shift_id: 'shift-s01',
      product: 'Крышка 38 мм',
      date: '2026-11-01',
      start: SHIFT_START,
      end: SHIFT_END,
      timezone: 'Asia/Almaty',
    },
    as_of: SHIFT_END,
    status: 'completed',
    metrics: makeMetrics(),
    basis: null,
    episodes: [makeEpisode()],
    states: [
      state('st-1', 'RUN', SHIFT_START, at('09:40:00')),
      state('st-2', 'STOP', at('09:40:00'), at('10:10:00')),
      state('st-3', 'RUN', at('10:10:00'), SHIFT_END),
    ],
    breaks: [],
    cycles: [...cycleRun(1, at('08:00:30'), 4, 30), ...cycleRun(5, at('10:10:30'), 4, 30)],
    events: [],
    downtime_by_category_seconds: {},
    permissions: { decide: false, ask_ai: false, raw_read: false },
    ...overrides,
  }
}

export function makeForecast(overrides: Partial<ForecastInfo> = {}): ForecastInfo {
  return {
    id: 'fc-1',
    run_id: 'run-1',
    issued_at: at('16:00:00', '2026-11-07'),
    cutoff: at('16:00:00', '2026-11-07'),
    target_shift: 'D08',
    target_start: at('08:00:00', '2026-11-08'),
    target_end: at('16:00:00', '2026-11-08'),
    target_good: 1500,
    target_shift_id: null,
    model_version: 'trend-v1',
    predicted_good: 1400,
    range_low: 1300,
    range_high: 1500,
    n_observations: 7,
    basis: { method: 'linear_trend', inputs: [], slope_per_shift: 5, residual_sd: 40, excluded_incomplete: [] },
    evaluation: null,
    ...overrides,
  }
}

type Observation = ForecastView['observations'][number]

export function observation(shift: string, date: string, good: number | null, complete = true): Observation {
  return { shift, shift_id: `id-${shift}`, date, good, complete, target_good: 1500, incomplete_reasons: [] }
}

/** Расписание сценария: D01…Dn с 1 ноября 2026. */
export function scheduleDays(n: number) {
  return Array.from({ length: n }, (_, i) => ({
    shift: `D${String(i + 1).padStart(2, '0')}`,
    date: `2026-11-${String(i + 1).padStart(2, '0')}`,
  }))
}

export function makeForecastView(overrides: Partial<ForecastView> = {}): ForecastView {
  return {
    as_of: at('16:00:00', '2026-11-07'),
    observations: [],
    forecasts: [],
    current: null,
    summary: { issued: 0, evaluated: 0, in_range: 0, deferred: 0, pending: 0, mean_abs_error: null },
    history_needed: 0,
    min_history: 5,
    model_version: 'trend-v1',
    factors: [],
    ...overrides,
  }
}
