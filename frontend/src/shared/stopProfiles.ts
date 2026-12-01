/** Черновик и опубликованный прогон используют одинаковые названия условий симуляции. */
import type { StopProfile } from './types'

export const STOP_PROFILE_LABELS: Record<StopProfile, string> = {
  mixed: 'Остановки по разным причинам',
  none: 'Без фоновых остановок',
  changeover: 'Длительная переналадка',
  short_failures: 'Короткие отказы оборудования',
}
