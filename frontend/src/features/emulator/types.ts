/** Локальные типы раздела «Сценарии». */
import type { ScenarioSpec } from '../../shared/types'

/** Строка списка сценариев (`GET /scenarios`). */
export interface ScenarioRow {
  id: string
  draft_id: string
  version: number
  name: string
  machine_id: string
  duration_days: number
  effects: ScenarioSpec['effects']
  effects_origin: string
  author: string
  created_at: string
  runs: number
  own_draft: boolean
}
