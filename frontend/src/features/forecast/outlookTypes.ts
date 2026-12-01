/** Контракт чтения прогноза выпуска на следующую смену по конкретному станку. */
interface OutlookShift {
  shift: string
  shift_id: string
  date: string
  complete: boolean
  good: number | null
  target_good: number
}

export interface MachineOutlookData {
  machine: string
  product: string
  history: OutlookShift[]
  next: { date: string; start: string; end: string; target_good: number; assumed: boolean } | null
  forecast: {
    plan_delta_good: number | null
    predicted_good: number
    range_low: number
    range_high: number
    n_observations: number
    fulfillment: number | null
    fulfillment_low: number | null
    fulfillment_high: number | null
    slope_per_shift: number
    inputs: string[]
    excluded_incomplete: string[]
    model: string
  } | null
  reason: string | null
}
