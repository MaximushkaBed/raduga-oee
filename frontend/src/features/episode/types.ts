/** Ответ `GET /shifts/{id}/episodes/{N}` для экрана 04 «Замедление цикла». */
import type { Evidence } from '../../shared/types'
import type { CycleRow } from '../charts'

/** Запись об интервале: импортированная (станок, журнал мастера) или добавленная сотрудником с версиями. */
export interface EpisodeEvidence extends Evidence {
  origin: 'import' | 'user'
  note_id?: string
  revision?: number
  author?: string | null
  created_at?: string | null
  editable?: boolean
}

/** Эпизод замедления с контекстом смены, циклами, окном графика ±10 мин и записями об интервале. */
export interface EpisodeDetail {
  context: {
    shift_id: string
    shift: string
    machine: string
    product: string
    active_cavities: number
    ideal_cycle_s: number
    date: string
    source: string
    source_title: string
    shift_start: string
    shift_end: string
  }
  episode: {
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
  }
  total: number
  prev: number | null
  next: number | null
  method: string
  cycles: CycleRow[]
  window: { start: string; end: string }
  window_cycles: CycleRow[]
  evidence: EpisodeEvidence[]
  permissions: { notes_create: boolean; raw_read: boolean }
}
