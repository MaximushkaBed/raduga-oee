/**
 * Итог смены для таблиц и схемы участка — одно правило на экраны 02 и 16 (ячейки — `shifts/cells.tsx`).
 * «Не выполнено» — только смена с итогом и долей выполнения меньше 1 (то же правило, что
 * `totals.below_target` на сервере); неполная — «нет итога», а не «плохо»; идущая — «идёт».
 */
export type ShiftTone = 'ok' | 'below' | 'none' | 'open'

export function shiftTone(s: { complete: boolean; open?: boolean; fulfillment: number | null }): ShiftTone {
  if (s.open) return 'open'
  if (!s.complete) return 'none'
  return s.fulfillment !== null && s.fulfillment < 1 ? 'below' : 'ok'
}

/** Итог известен — показываем выполнение и OEE числом; иначе словами. */
export const hasResult = (tone: ShiftTone) => tone === 'ok' || tone === 'below'
