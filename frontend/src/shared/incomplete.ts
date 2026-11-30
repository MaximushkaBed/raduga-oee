/**
 * Причины неполноты смены (`incomplete_reasons` из `app.shifts.metrics.compute`) → понятный текст.
 * Неполная смена — это «неизвестно», а не «плохо»: тексты объясняют, чего не хватает.
 */
const INCOMPLETE_TITLES: Record<string, string> = {
  shift_open: 'смена ещё идёт',
  missing_shift_end: 'нет подтверждения конца смены',
  planned_time_mismatch: 'плановое время не сходится с графиком',
  state_data_missing: 'есть промежутки без записей состояния',
  no_signal: 'есть интервалы без связи',
  quality_missing: 'нет сводки ОТК',
  quality_partial_scope: 'сводка ОТК не за всю смену',
}

/** Текст причины; незнакомый код показывается как есть, чтобы новая причина не потерялась. */
export const incompleteTitle = (code: string) => INCOMPLETE_TITLES[code] ?? code
