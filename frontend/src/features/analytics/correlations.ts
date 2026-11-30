/**
 * Раздел «Аналитика» — контракт `GET analytics/correlations` и правила показа матрицы без JSX.
 * Коэффициенты считает сервер (`app/shifts/correlation.py`); здесь только формат, цвет и выбор
 * сильных связей для короткого списка над матрицей.
 */

export interface CorrelationMetric {
  key: string
  title: string
  unit: string
}

export interface CorrelationCell {
  /** коэффициент Пирсона −1…1; `null` — не определён, причина в `reason` */
  r: number | null
  n: number
  reason: 'too_few_shifts' | 'constant' | null
  /** пара связана формулой (OEE = A × P × Q, доступность ↔ простой): сильная связь ожидаема */
  definitional: boolean
}

export interface CorrelationShift {
  shift_id: string
  shift: string
  machine: string
  date: string
  values: Record<string, number | null> | null
  excluded_reasons: string[]
}

export interface CorrelationReport {
  shifts?: CorrelationShift[] | null
  source: string
  machine: string | null
  machines: string[]
  method: 'pearson'
  min_shifts: number
  shifts_used: number
  shifts_excluded: number
  excluded_reasons: Record<string, number>
  metrics: CorrelationMetric[]
  cells: CorrelationCell[][]
}

/** С этого |r| связь называем сильной — та же граница, что в подписи шкалы. */
export const STRONG = 0.7

const rFmt = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

/** «0,82», «−0,41» (настоящий минус, а не дефис); `null` → «—». */
export function formatR(r: number | null): string {
  if (r === null) return '—'
  const s = rFmt.format(Math.abs(r))
  return r < 0 && s !== '0,00' ? `−${s}` : s
}

/** Почему ячейка пуста — для подсказки. */
export function emptyReason(cell: CorrelationCell, minShifts: number): string {
  if (cell.reason === 'constant') return 'Показатель не менялся — связь не определена'
  return `Мало смен: ${cell.n} из нужных ${minShifts}`
}

/** Подсказка ячейки: пара, коэффициент, число смен и пометка о связи по формуле. */
export function cellTitle(a: CorrelationMetric, b: CorrelationMetric, cell: CorrelationCell, minShifts: number) {
  const head = `${a.title} × ${b.title}`
  if (cell.r === null) return `${head}: ${emptyReason(cell, minShifts)}`
  const formula = cell.definitional ? ' Связаны формулой расчёта — сильная связь ожидаема.' : ''
  return `${head}: r = ${formatR(cell.r)} по ${cell.n} сменам.${formula}`
}

/**
 * Сильные связи вне диагонали и вне пар «по формуле», каждая пара один раз, по убыванию |r|.
 * Именно их стоит проверить на сменах — остальное видно в матрице.
 */
export function strongPairs(report: CorrelationReport) {
  const out: { a: CorrelationMetric; b: CorrelationMetric; cell: CorrelationCell & { r: number } }[] = []
  report.cells.forEach((row, i) =>
    row.forEach((cell, j) => {
      if (j <= i || cell.r === null || cell.definitional || Math.abs(cell.r) < STRONG) return
      out.push({ a: report.metrics[i], b: report.metrics[j], cell: { ...cell, r: cell.r } })
    }),
  )
  return out.sort((x, y) => Math.abs(y.cell.r) - Math.abs(x.cell.r))
}
