export interface Me {
  user: { username: string; display_name: string }
  organizations: {
    slug: string
    title: string
    assignments: { role: string; role_title: string; scope_type: string; scope_ids: string[] }[]
  }[]
}

export interface Capabilities {
  organization: { slug: string; title: string }
  roles: string[]
  permissions: Record<string, { any: boolean; machines: string[] }>
  sources: { slug: string; title: string; kind: string }[]
}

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
  incomplete_reasons: string[]
  good: number | null
  target_good: number
  fulfillment: number | null
  oee: number | null
  no_signal_seconds: number
  pending_events: number
}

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

export interface StateRow {
  record_id: string
  start: string
  end: string
  state: string
  open?: boolean
}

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
}

export interface EventDetail extends EventRow {
  source: string
  product: string
  evidence: Evidence[]
  states: StateRow[]
  decision_history: Decision[]
  assessment_history: Assessment[]
  version: number
  permissions: { decide: boolean; ask_ai: boolean; raw_read: boolean }
}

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
  states: StateRow[]
  breaks: { start: string; end: string }[]
  cycles: { no: number; end: string; duration_s: number; produced: number }[]
  events: EventRow[]
  downtime_by_category_seconds: Record<string, number>
  permissions: { decide: boolean; ask_ai: boolean; raw_read: boolean }
}

export interface RawRecord {
  schema: string
  record_key: string
  filename: string
  row: number
  payload: Record<string, string>
  batch_id: string
}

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
    identical: boolean
  }
}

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
  effects: { cycle_multiplier_end: number; reject_rate: number; raw_material_delays: boolean; signal_gaps: boolean }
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

export interface ForecastEval {
  status: 'evaluated' | 'deferred'
  actual_good: number | null
  abs_error: number | null
  in_range: boolean | null
  reason: string | null
  evaluated_at: string
}

export interface ForecastInfo {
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
    mean_abs_error: number | null
  }
  history_needed: number
  min_history: number
  model_version: string
  factors: { kind: string; text: string }[]
}
