/**
 * Типы ответов API (ADR-0012: типизированный контракт, strict TypeScript).
 *
 * Описаны только поля, которые читает интерфейс. Правило для всех чисел: `null` — «неизвестно»
 * (нет связи, неполная сводка качества, смена идёт), а не ноль; показывать его как «—».
 * Время — строки ISO 8601 со смещением, форматируются в `shared/format.ts`.
 */

/** `GET /api/v1/me` — пользователь и его назначения (роль + область) по организациям. */
export interface Me {
  user: { username: string; display_name: string }
  organizations: {
    slug: string
    title: string
    assignments: { role: string; role_title: string; scope_type: string; scope_ids: string[] }[]
  }[]
}

/**
 * `GET /organizations/{org}/capabilities` — разрешения текущего пользователя.
 * Только для отображения меню и кнопок: решение всё равно принимает сервер (ADR-0007).
 * `any` — есть ли разрешение хоть на одном станке, `machines` — на каких именно.
 */
export interface Capabilities {
  organization: { slug: string; title: string }
  roles: string[]
  permissions: Record<string, { any: boolean; machines: string[] }>
  sources: { slug: string; title: string; kind: string }[]
  /** Подключена ли модель на стенде (ключ задан). Нет поля — старый сервер: решает ответ POST. */
  ai?: { configured: boolean }
}

/** Строка списка смен (`GET /shifts`). */
export interface ShiftSummary {
  id: string
  external_id: string
  machine: string
  product: string
  source: string
  start: string
  end: string
  date: string
  complete: boolean
  /** смена ещё идёт (поток со станка или прогон) */
  open?: boolean
  incomplete_reasons: string[]
  good: number | null
  target_good: number
  fulfillment: number | null
  oee: number | null
  no_signal_seconds: number
  pending_events: number
}

/** Показатели за прошедшую часть идущей смены; брак и OEE до конца смены неизвестны. */
export interface LiveMetrics {
  as_of: string
  planned_elapsed_seconds: number
  unrecorded_seconds: number
  produced_cycles: number
  availability: number | null
  performance: number | null
  pace_units_per_hour: number | null
  current_state: string | null
  current_state_since: string | null
  progress: number | null
}

/**
 * Показатели смены, рассчитанные сервером (`backend/app/shifts/metrics.py`); интерфейс их не пересчитывает.
 * При `complete = false` итоговые OEE, выполнение и `losses` равны `null`.
 */
export interface Metrics {
  complete: boolean
  open: boolean
  live: LiveMetrics | null
  incomplete_reasons: string[]
  diagnostics: string[]
  planned_seconds: number
  run_seconds: number
  stop_seconds: number
  no_signal_seconds: number
  break_seconds: number
  coverage: number | null
  ideal_cycle_s: number
  active_cavities: number
  ideal_seconds_per_unit: number
  target_good: number
  quality_scope: string | null
  produced: number | null
  rejected: number | null
  good: number | null
  availability: number | null
  performance: number | null
  quality: number | null
  oee: number | null
  fulfillment: number | null
  shortfall: number | null
  overrun: number | null
  losses: {
    max_units: number
    stops_units: number
    slowdown_units: number
    scrap_units: number
    total_units: number
  } | null
}

/**
 * Эпизод замедления: непрерывная серия циклов дольше идеального более чем на 10 % (`backend/app/shifts/metrics.py`).
 * Серия рвётся на любом разрыве между циклами, поэтому потери замедления не дублируют остановки.
 */
export interface Episode {
  index: number
  start: string
  end: string
  first_cycle_no: number
  last_cycle_no: number
  cycles: number
  produced: number
  avg_duration_s: number
  ideal_cycle_s: number
  loss_seconds: number
  loss_units: number
  evidence_ids: string[]
}

/** Интервал состояния станка (RUN / STOP / BREAK / NO_SIGNAL); `open` — интервал ещё не закрыт. */
export interface StateRow {
  record_id: string
  start: string
  end: string
  state: string
  open?: boolean
}

/** Оценка причины остановки моделью ИИ. Это предложение, а не решение; `stale` — свидетельства изменились. */
export interface Assessment {
  id: string
  status: 'running' | 'proposed' | 'needs_clarification' | 'insufficient_evidence' | 'error'
  category: string | null
  category_title: string | null
  explanation: string | null
  evidence_ids: string[]
  conflict: boolean | null
  provider: string
  model: string
  served_model: string | null
  prompt_version: string
  error: { code: string; message: string } | null
  created_at: string
  finished_at: string | null
  stale: boolean
}

/** Решение мастера о причине остановки; каждая правка — новая ревизия. */
export interface Decision {
  id: string
  revision: number
  category: string
  category_title: string
  comment: string | null
  author: string
  created_at: string
  based_on_assessment_id: string | null
}

export interface EventRow {
  id: string
  record_id: string
  shift_id: string
  shift: string
  machine: string
  start: string
  end: string
  duration_seconds: number
  active_proposal_count?: number
  review_status: 'pending' | 'needs_clarification' | 'confirmed' | 'needs_review'
  assessment: Assessment | null
  decision: Decision | null
}

export interface Evidence {
  origin?: 'import' | 'user'
  author?: string | null
  record_id: string
  kind: 'controller_message' | 'master_note'
  schema: string
  time?: string
  start?: string
  end?: string
  text: string
  /** версия заметки (только у `master_note`): на неё ссылается предложение сотрудника */
  revision?: number
}

/**
 * Ссылка предложения на свидетельство карточки. У заметки указывается прочитанная версия: если заметку
 * успели исправить, сервер отклонит ссылку (422 `invalid_evidence`), а не припишет автору новый текст.
 */
export type ProposalReference =
  { kind: 'controller_message'; record_id: string } | { kind: 'master_note'; record_id: string; revision: number }

/** Свидетельство в сохранённом предложении: ссылка и текст записи на момент подачи. */
export type ProposalEvidence = ProposalReference & { text: string }

/**
 * Предложение причины сотрудником (`proposals` в карточке остановки, ответ `POST …/proposals`).
 * Это мнение человека, а не решение: категорию для сводки меняет только мастер. Роли фиксируются при подаче.
 */
export interface Proposal {
  id: string
  category: string
  comment: string | null
  author_roles?: string[] | null
  can_withdraw?: boolean
  withdrawn_at?: string | null
  evidence: ProposalEvidence[]
  author: string
  created_at: string
}

/**
 * Остановка с доказательствами (экран 03). `version` — для оптимистичной блокировки при сохранении
 * решения; `permissions` — что можно этому пользователю на этом станке.
 */
export interface RepairOrder {
  event_id: string
  decision_revision: number
  version: 1 | 2 | 3
  assigned_by: string
  assigned_at: string
  assignee: string | null
  accepted_at: string | null
  closed_at: string | null
  result: string | null
  repair_seconds: number | null
  can_accept: boolean
  can_close: boolean
}

export interface EventDetail extends EventRow {
  local_cause_hint?: {
    status: 'proposed' | 'insufficient_evidence'
    category: string | null
    evidence_ids: string[]
    method: 'naive_bayes_v1'
  } | null
  shift_start: string
  shift_end: string
  evidence_hash?: string
  repairs?: RepairOrder[]
  can_assign_repair?: boolean
  source: string
  product: string
  evidence: Evidence[]
  states: StateRow[]
  /** предложения сотрудников в порядке подачи */
  proposals: Proposal[]
  decision_history: Decision[]
  assessment_history: Assessment[]
  version: number
  /** `propose` — право предложить причину (`decisions.propose`), `decide` — сохранить решение мастера */
  permissions: { propose: boolean; decide: boolean; ask_ai: boolean; raw_read: boolean }
}

/** Готовность данных и статус обмена независимы. Подтверждённые причины и минуты на проверке считает API. */
export type AccountingSummary = {
  readiness: 'open' | 'incomplete' | 'needs_review' | 'ready'
  pending_events: number
  confirmed_counts?: Record<string, number>
  downtime_by_category_seconds: Record<string, number>
} & (
  | { exchange_status: 'not_connected'; receipt?: null }
  | { exchange_status: 'accepted'; receipt: { reference: string; accepted_at: string } }
)

/** Группы длительности завершённых циклов в RUN считает сервер по наблюдениям выбранной смены. */
export type CycleModes = { method: 'kmeans_1d_v1'; sample_size: number } & (
  | { status: 'available'; fast: { mean_s: number; count: number }; slow: { mean_s: number; count: number } }
  | { status: 'unavailable'; reason: 'insufficient_cycles' | 'indistinct_modes' }
)

/** `GET /shifts/{id}/analysis` — всё для обзора смены (экран 01): контекст, показатели, циклы, состояния, события. */
export interface Analysis {
  context: {
    organization: string
    source: string
    source_title: string
    machine: string
    shift: string
    shift_id: string
    product: string
    date: string
    start: string
    end: string
    timezone: string
  }
  as_of: string
  status: 'completed' | 'open'
  metrics: Metrics
  basis: Record<string, Record<string, number | string>> | null
  episodes: Episode[]
  cycle_modes?: CycleModes | null
  states: StateRow[]
  breaks: { start: string; end: string }[]
  cycles: { no: number; end: string; duration_s: number; produced: number }[]
  events: EventRow[]
  downtime_by_category_seconds: Record<string, number>
  observed_period?:
    | { oee: number; observed_seconds: number }
    | {
        oee: null
        reason: 'quality_missing' | 'quality_scope' | 'state_coverage' | 'cycle_coverage' | 'quality_mismatch'
      }
    | null
  accounting?: AccountingSummary
  permissions: { decide: boolean; ask_ai: boolean; raw_read: boolean }
}

/** Оригинал из CSV или потока с временем первой доставки. */
export interface RawRecord {
  schema: string
  record_key: string
  filename: string
  row: number
  payload: Record<string, string>
  batch_id: string | null
  seq?: number | null
  available_at?: string | null
  ingested_at?: string | null
}

/**
 * Прогон эмулятора: `replay` — воспроизведение одной исторической смены, `scenario` — синтетический
 * сценарий на несколько дней. Время `virtual_*` — виртуальные часы прогона.
 */
export interface RunInfo {
  id: string
  status: 'running' | 'paused' | 'completed' | 'failed'
  speed: number
  speeds: number[]
  engine_version: string
  virtual_start: string
  virtual_end: string
  virtual_now: string
  progress: number
  events_delivered: number
  events_total: number
  source: { slug: string; title: string }
  kind: 'replay' | 'scenario'
  machine: string
  template: { shift_id: string; shift: string; machine: string; source: string } | null
  scenario: ScenarioInfo | null
  replay_shift_id: string | null
  owner: string
  can_control: boolean
  created_at: string
  finished_at: string | null
  error: string | null
  counts?: Record<string, number>
  feed?: { seq: number; type: string; title: string; text: string; available_at: string; record_id?: string }[]
  last_cycle?: { no: number; end: string; duration_s: number; produced: number } | null
  comparison?: {
    keys: Record<string, { replay: number | null; template: number | null }>
    stop_events: { replay: number; template: number }
    first_stop_difference?: {
      record_id: string
      replay: { start: string; end: string } | null
      template: { start: string; end: string } | null
    } | null
    identical: boolean
  }
}

export type StopProfile = 'mixed' | 'none' | 'changeover' | 'short_failures'

/** Условия сценария, которые проверяет сервер перед запуском. */
export interface ScenarioSpec {
  name: string
  machine_id: string
  duration_days: number
  timezone: string
  schedule: {
    shifts_per_day: number
    start_local: string
    duration_minutes: number
    break_offset_minutes: number
    break_minutes: number
  }
  baseline: { ideal_cycle_s: number; active_cavities: number; target_good: number }
  effects: {
    cycle_multiplier_end: number
    reject_rate: number
    raw_material_delays: boolean
    signal_gaps: boolean
    /** В ранее опубликованных сценариях отсутствие поля означает смешанные остановки. */
    stop_profile?: StopProfile
  }
}

export interface ScenarioInfo {
  version_id: string
  draft_id: string
  version: number
  name: string
  spec: ScenarioSpec
  description: string
  effects_origin: 'manual' | 'ai'
  seed: number
  start_date: string
  generator_version: string
  days_total: number
  days_done: number
  day_now: number
  next_shift: { shift: string; start: string; end: string } | null
}

/** Черновик сценария (экран 05); `revision` — для оптимистичной блокировки при сохранении. */
export interface Draft {
  id: string
  description: string
  spec: ScenarioSpec
  validation: {
    ok: boolean
    errors: { field: string; message: string }[]
    warnings: { field: string; message: string }[]
  }
  effects_origin: 'manual' | 'ai'
  ai_explanation: string | null
  ai_error: string | null
  ai_model: string | null
  revision: number
  versions: { id: string; version: number; created_at: string }[]
}

/** Проверка прогноза по факту; `deferred` — целевая смена с неполными данными, сравнивать не с чем. */
export type ShortfallOutcome = 'confirmed' | 'false_alarm' | 'missed' | 'correctly_clear'

export interface ForecastEval {
  shortfall_outcome?: ShortfallOutcome | null
  status: 'evaluated' | 'deferred'
  actual_good: number | null
  abs_error: number | null
  in_range: boolean | null
  reason: string | null
  evaluated_at: string
}

/** Выпущенный прогноз годных на одну смену вперёд; после выпуска не меняется. */
export interface ForecastInfo {
  shortfall_warning?: boolean | null
  id: string
  run_id: string
  issued_at: string
  cutoff: string
  target_shift: string
  target_start: string
  target_end: string
  target_good: number
  target_shift_id: string | null
  model_version: string
  predicted_good: number
  range_low: number
  range_high: number
  n_observations: number
  basis: {
    method: string
    inputs: string[]
    slope_per_shift: number
    residual_sd: number
    excluded_incomplete: string[]
  }
  evaluation: ForecastEval | null
}

/** Наблюдения и прогнозы прогона на момент `as_of` (экраны 06, 07). */
export interface ForecastView {
  as_of: string
  observations: {
    shift: string
    shift_id: string
    date: string
    good: number | null
    complete: boolean
    target_good: number
    incomplete_reasons: string[]
  }[]
  forecasts: ForecastInfo[]
  current: ForecastInfo | null
  summary: {
    issued: number
    evaluated: number
    in_range: number
    deferred: number
    pending: number
    in_range_share?: number | null
    shortfall_checks?: Record<ShortfallOutcome, number>
    mean_abs_error: number | null
  }
  history_needed: number
  min_history: number
  model_version: string
  factors: { kind: string; text: string }[]
}

/** Проверка из пояснения ИИ на экране: ссылку и числа `basis` подставил сервер из своего снимка. */
export interface ScreenCheck {
  action: 'timeline' | 'stops' | 'output' | 'signal' | 'episode' | 'cause' | 'finding'
  ref: string
  title: string
  machine: string
  shift: string
  shift_id: string
  /** номер эпизода замедления (с 1) для `action=episode` */
  episode: number | null
  basis: Record<string, number | boolean | null>
}

/** `POST …/overview/explanation`, `…/shifts/{id}/explanation`, `…/analytics/explanation`. */
export interface ScreenExplanation {
  kind: 'day' | 'shift' | 'analytics'
  explanation: string
  checks: ScreenCheck[]
  /** станки, данные которых получила модель */
  machines: string[]
  shifts_considered: number
  model: string
}
