/**
 * Правила показа сводки дня (экран 16) без JSX: состояние станка на схеме участка, итог дня в станках
 * и порядок смен для сравнения. Числа приходят с сервера (`GET /overview`); здесь только
 * подписи. Неполная смена — «нет итога», а не «плохо»: её не считают ни выполнившей, ни нет.
 * Итог дня считается в станках: смен у станка за день может быть несколько, но вопрос руководителя — «какой станок».
 */
import { int, minutes } from '../../shared/format'
import { incompleteTitle } from '../../shared/incomplete'
import { plural } from '../../shared/plural'
import type { AttentionItem, ShiftOption, SummaryRow, TimelinePart } from './types'

/** Смена с итогом и недовыпуском — то же правило, что у сервера для `totals.below_target`. */
export const isBelowTarget = (r: SummaryRow) => r.complete && (r.shortfall ?? 0) > 0

/** Пояснение к неполной смене: «Без связи 100 мин. Сводка ОТК охватывает часть смены.» */
export function incompleteDetail(row: SummaryRow): string {
  const parts = row.incomplete_reasons.map((code) => {
    if (code === 'no_signal') return `Без связи ${minutes(row.no_signal_seconds)}`
    if (code === 'quality_partial_scope') return 'Сводка ОТК охватывает часть смены'
    const text = incompleteTitle(code)
    return text.charAt(0).toUpperCase() + text.slice(1)
  })
  return parts.length ? `${parts.join('. ')}.` : 'Итог смены неизвестен.'
}

/**
 * Состояние станка на схеме участка — цвет карточки, статус и одна строка причины. Правило то же, что
 * у сервера: «не выполнил» — только смена с итогом и недовыпуском (`totals.below_target`); неполная
 * смена — «нет итога», а не «плохо»; идущая — отдельный цвет, её итог ещё не сложился.
 */
export type MachineTone = 'ok' | 'below' | 'none' | 'open'

export interface MachineState {
  tone: MachineTone
  status: string
  reason: string
}

export function machineState(row: SummaryRow): MachineState {
  if (row.open) return { tone: 'open', status: 'Смена идёт', reason: `Выпуск на текущий момент: ${int(row.good)} шт.` }
  if (!row.complete) return { tone: 'none', status: 'Нет итога', reason: incompleteDetail(row) }
  if (isBelowTarget(row))
    return { tone: 'below', status: 'Не выполнил задание', reason: `Не хватило ${int(row.shortfall)} шт.` }
  return { tone: 'ok', status: 'Задание выполнено', reason: `Годных ${int(row.good)} из ${int(row.target_good)}` }
}

/** Виды отметок `attention[]`, которые схема показывает цветом карточки. */
const SHOWN_ON_PLAN = new Set(['below_target', 'incomplete'])

/** Отметки сервера незнакомого вида: на схеме для них нет цвета — показываем текстом, чтобы не потерять. */
export const extraAttention = (items: AttentionItem[]) => items.filter((i) => !SHOWN_ON_PLAN.has(i.kind))

/**
 * Отрезки мини-графика хода смены: доли от длины смены 0…1, по времени. Пропуски ленты остаются
 * пустыми — неизвестное не закрашивается работой или простоем. Без ленты или границ — пусто.
 */
export function timelineSegments(
  timeline: TimelinePart[] | undefined,
  start: string | undefined,
  end: string | undefined,
): { state: string; from: number; to: number; start: string; end: string }[] {
  if (!timeline || !start || !end) return []
  const t0 = Date.parse(start)
  const span = Date.parse(end) - t0
  if (!(span > 0)) return []
  const at = (iso: string) => Math.min(1, Math.max(0, (Date.parse(iso) - t0) / span))
  return timeline
    .map((p) => ({ state: p.state, from: at(p.start), to: at(p.end), start: p.start, end: p.end }))
    .filter((s) => s.to > s.from)
}

/** Смены для сравнения по дате и станку: в ответе сервера они идут в порядке загрузки. */
export function sortedOptions(options: ShiftOption[]): ShiftOption[] {
  return [...options].sort((a, b) => a.date.localeCompare(b.date) || a.machine.localeCompare(b.machine))
}

/** Смена без итога: данные неполные или смена ещё идёт. */
export const hasNoResult = (r: SummaryRow) => !r.complete

/** Короткая причина для подписи: «нет связи 100 мин», «смена идёт». */
function shortReason(r: SummaryRow): string {
  if (r.open) return 'смена идёт'
  const code = r.incomplete_reasons[0]
  if (code === 'no_signal') return `нет связи ${minutes(r.no_signal_seconds)}`
  return code ? incompleteTitle(code) : 'итог неизвестен'
}

/**
 * Станки, чьи смены подходят под условие, — для итога дня в станках, а не в сменах: «2 смены» за день
 * читалось как две смены одного станка. Подпись называет станки; если у станка несколько смен
 * (многосменный прогон) — «TPA-01 — 2 смены»; у единственного станка без итога — короткая причина.
 */
export function machineTally(rows: SummaryRow[], match: (r: SummaryRow) => boolean, withReason = false) {
  const byMachine = new Map<string, SummaryRow[]>()
  for (const r of rows.filter(match)) byMachine.set(r.machine, [...(byMachine.get(r.machine) ?? []), r])
  const names = [...byMachine.entries()].map(([machine, list]) =>
    list.length > 1 ? `${machine} — ${list.length} ${plural(list.length, 'смена', 'смены', 'смен')}` : machine,
  )
  const only = byMachine.size === 1 ? [...byMachine.values()][0] : null
  const label = withReason && only?.length === 1 ? `${names[0]} — ${shortReason(only[0])}` : names.join(', ')
  return { count: byMachine.size, label }
}
