/**
 * Данные раздела «Сценарии» в форме ответов API (`shared/types.ts`): норматив станка, черновик сценария
 * (экран 05), прогоны эмулятора и сценария (эмулятор, экран 06), строки списков, сравнение «что, если»
 * (экран 11). Значения — по мотивам смены S01 и примеров из `spec/docs/screens_and_copy.md`.
 * Каждая фабрика принимает частичные переопределения.
 */
import type { Draft, RunInfo, ScenarioInfo, ScenarioSpec, ShiftSummary } from '../../shared/types'
import type { ScenarioRow } from '../../features/emulator/types'
import type { Baseline } from '../../features/scenario-new/types'
import { at } from '../fixtures'

type Effects = ScenarioSpec['effects']

/** Норматив TPA-01 по смене S01: 30 с, 2 гнезда, задание 1500. */
export function makeBaseline(overrides: Partial<Baseline> = {}): Baseline {
  return {
    machine_id: 'TPA-01',
    ideal_cycle_s: 30,
    active_cavities: 2,
    target_good: 1500,
    product: 'Крышка 38 мм',
    from_shift: 'S01',
    from_date: '2026-11-01',
    ...overrides,
  }
}

export function makeEffects(overrides: Partial<Effects> = {}): Effects {
  return { cycle_multiplier_end: 1.3, reject_rate: 0.05, raw_material_delays: true, signal_gaps: true, ...overrides }
}

export function makeSpec(overrides: Partial<ScenarioSpec> = {}): ScenarioSpec {
  return {
    name: 'Постепенное замедление',
    machine_id: 'TPA-01',
    duration_days: 21,
    timezone: 'Asia/Almaty',
    schedule: {
      shifts_per_day: 1,
      start_local: '08:00',
      duration_minutes: 480,
      break_offset_minutes: 230,
      break_minutes: 30,
    },
    baseline: { ideal_cycle_s: 30, active_cavities: 2, target_good: 1500 },
    effects: makeEffects(),
    ...overrides,
  }
}

/** Черновик, сформированный ИИ и прошедший проверку сервера. */
export function makeDraft(overrides: Partial<Draft> = {}): Draft {
  return {
    id: 'dr-1',
    description: 'Постепенное увеличение времени цикла. Периодические задержки сырья и пропуски связи.',
    spec: makeSpec(),
    validation: { ok: true, errors: [], warnings: [] },
    effects_origin: 'ai',
    ai_explanation: 'цикл растёт к концу периода, сырьё и связь периодически пропадают',
    ai_error: null,
    ai_model: 'demo-model',
    revision: 3,
    versions: [],
    ...overrides,
  }
}

/** Черновик с новыми условиями эффекта — то, что сервер вернёт после сохранения правок. */
export function withEffects(d: Draft, effects: Partial<Effects>, rest: Partial<Draft> = {}): Draft {
  return { ...d, spec: { ...d.spec, effects: { ...d.spec.effects, ...effects } }, ...rest }
}

/** Прогон воспроизведения смены S01 (эмулятор ТПА), идёт, четверть смены позади. */
export function makeRun(overrides: Partial<RunInfo> = {}): RunInfo {
  return {
    id: 'run-1',
    status: 'running',
    speed: 600,
    speeds: [1, 60, 600, 5000],
    engine_version: 'emu-1',
    virtual_start: at('08:00:00'),
    virtual_end: at('16:00:00'),
    virtual_now: at('10:00:00'),
    progress: 0.25,
    events_delivered: 120,
    events_total: 480,
    source: { slug: 'emu-run-1', title: 'Эмулятор · прогон 1' },
    kind: 'replay',
    machine: 'TPA-01',
    template: { shift_id: 'shift-s01', shift: 'S01', machine: 'TPA-01', source: 'training-01' },
    scenario: null,
    replay_shift_id: 'shift-r1',
    owner: 'manager',
    can_control: true,
    created_at: at('09:00:00', '2026-11-29'),
    finished_at: null,
    error: null,
    counts: { cycles: 240, state_changes: 6, messages: 3, notes: 1 },
    feed: [],
    last_cycle: { no: 240, end: at('09:59:30'), duration_s: 30, produced: 2 },
    ...overrides,
  }
}

export function makeScenarioInfo(overrides: Partial<ScenarioInfo> = {}): ScenarioInfo {
  return {
    version_id: 'ver-1',
    draft_id: 'dr-1',
    version: 2,
    name: 'Постепенное замедление',
    spec: makeSpec(),
    description: 'Постепенное увеличение времени цикла.',
    effects_origin: 'ai',
    seed: 42,
    start_date: '2026-11-01',
    generator_version: 'gen-1',
    days_total: 21,
    days_done: 13,
    day_now: 14,
    next_shift: null,
    ...overrides,
  }
}

/** Прогон по сценарию на 21 день: день 14, идёт, ×600 (пример экрана 06). */
export function makeScenarioRun(overrides: Partial<RunInfo> = {}, scenario: Partial<ScenarioInfo> = {}): RunInfo {
  return makeRun({
    id: 'run-s',
    kind: 'scenario',
    template: null,
    replay_shift_id: null,
    source: { slug: 'scn-run-s', title: 'Сценарий · прогон s' },
    virtual_start: at('08:00:00', '2026-11-01'),
    virtual_end: at('16:00:00', '2026-11-21'),
    virtual_now: at('16:00:00', '2026-11-14'),
    progress: 13 / 21,
    events_delivered: 9000,
    events_total: 15000,
    scenario: makeScenarioInfo(scenario),
    counts: undefined,
    last_cycle: null,
    ...overrides,
  })
}

/** Строка `GET /scenarios`. */
export function makeScenarioRow(overrides: Partial<ScenarioRow> = {}): ScenarioRow {
  return {
    id: 'ver-1',
    draft_id: 'dr-1',
    version: 2,
    name: 'Постепенное замедление',
    machine_id: 'TPA-01',
    duration_days: 21,
    effects: makeEffects(),
    effects_origin: 'ai',
    author: 'Руководитель Демо',
    created_at: at('09:00:00', '2026-11-28'),
    runs: 3,
    own_draft: true,
    ...overrides,
  }
}

/** Смена-шаблон эмулятора (`GET /shifts?source=training-01`). */
export function makeShiftSummary(overrides: Partial<ShiftSummary> = {}): ShiftSummary {
  return {
    id: 'shift-s01',
    external_id: 'S01',
    machine: 'TPA-01',
    product: 'Крышка 38 мм',
    source: 'training-01',
    start: at('08:00:00'),
    end: at('16:00:00'),
    date: '2026-11-01',
    complete: true,
    incomplete_reasons: [],
    good: 1368,
    target_good: 1500,
    fulfillment: 0.912,
    oee: 0.76,
    no_signal_seconds: 0,
    pending_events: 0,
    ...overrides,
  }
}

/** Ответ `POST /scenario-comparisons` (форма — `backend/app/simulation/scenarios.py::comparison`). */
export interface Comparison {
  shift: { id: string; external_id: string; machine: string; product: string; source: string; target_good: number }
  condition: { slow_cycle_s: number; target_cycle_s: number; ideal_cycle_s: number; episodes: number }
  kept: {
    planned_seconds: number
    run_seconds: number
    ideal_cycle_s: number
    active_cavities: number
    reject_rate: number
  }
  original: Record<string, number | null>
  scenario: Record<string, number | null>
  delta_good: number
  note: string
}

/**
 * Сравнение S01 «без замедлений» по приёмке D12: 1600 произведённых, 80 брака, 1520 годных, прирост 152,
 * OEE 84,444…%. Количества с сервера дробные — округление только в интерфейсе.
 */
export function makeComparison(overrides: Partial<Comparison> = {}): Comparison {
  return {
    shift: {
      id: 'shift-s01',
      external_id: 'S01',
      machine: 'TPA-01',
      product: 'Крышка 38 мм',
      source: 'training-01',
      target_good: 1500,
    },
    condition: { slow_cycle_s: 40.3, target_cycle_s: 30, ideal_cycle_s: 30, episodes: 3 },
    kept: { planned_seconds: 27000, run_seconds: 24000, ideal_cycle_s: 30, active_cavities: 2, reject_rate: 0.05 },
    original: {
      produced: 1440,
      rejected: 72,
      good: 1368,
      fulfillment: 0.912,
      oee: 0.76,
      stop_seconds: 3000,
      reject_rate: 0.05,
    },
    scenario: {
      produced: 1600,
      rejected: 80,
      good: 1520,
      fulfillment: 1520 / 1500,
      oee: 0.8444444,
      stop_seconds: 3000,
      reject_rate: 0.05,
    },
    delta_good: 152,
    note: 'Расчёт при заданных условиях, а не прогноз и не проведённый эксперимент. Фактический результат может отличаться.',
    ...overrides,
  }
}
