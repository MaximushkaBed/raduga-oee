/**
 * Правила показа сводки дня (экран 16) без JSX: тексты карточек «Требует внимания», итог дня без
 * замечаний и порядок смен для сравнения. Числа приходят с сервера (`GET /overview`); здесь только
 * подписи. Неполная смена — «нет итога», а не «плохо»: её не считают ни выполнившей, ни нет.
 * Итог дня считается в станках: смен у станка за день может быть несколько, но вопрос руководителя — «какой станок».
 */
import { int, minutes } from '../../shared/format'
import { incompleteTitle } from '../../shared/incomplete'
import { plural } from '../../shared/plural'
import type { AttentionItem, ShiftOption, SummaryRow, Totals } from './types'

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

export interface AttentionCard {
  key: string
  /** надпись над карточкой и её тон: недовыпуск — тёплый, неполные данные — нейтральный */
  label: string
  tone: 'below' | 'incomplete' | 'other'
  who: string
  detail: string
  shiftId: string
}

/**
 * Карточка из отметки сервера. Какие смены требуют внимания, решает сервер (`attention[]`); конкретику —
 * сколько не хватило, сколько не было связи — берём из строки той же смены, чтобы числа совпадали с таблицей.
 */
export function attentionCard(item: AttentionItem, rows: SummaryRow[]): AttentionCard {
  const row = rows.find((r) => r.shift_id === item.shift_id)
  const who = row ? `${row.machine} · ${row.shift} · ${row.product}` : `${item.machine} · ${item.shift}`
  const base = { key: item.shift_id + item.kind, who, shiftId: item.shift_id }
  if (item.kind === 'below_target' && row?.shortfall != null)
    return { ...base, label: 'Ниже задания', tone: 'below', detail: `Не хватило ${int(row.shortfall)} шт.` }
  if (item.kind === 'incomplete' && row)
    return { ...base, label: 'Неполные данные', tone: 'incomplete', detail: incompleteDetail(row) }
  // незнакомый вид отметки — показываем текст сервера как есть
  return { ...base, label: 'Требует внимания', tone: 'other', who: item.title, detail: item.text }
}

/** Итог дня, когда отмечать нечего: честно различаем «все выполнили» и «итога ни у кого нет». */
export function noAttentionText(totals: Totals): string {
  const complete = totals.shifts - totals.incomplete
  if (complete === 0) return 'Нет смен с итогом по заданию'
  return totals.incomplete > 0 ? 'Все смены с итогом выполнили задание' : 'Все смены выполнили задание'
}

/** Смены для сравнения по дате и станку: в ответе сервера они идут в порядке загрузки. */
export function sortedOptions(options: ShiftOption[]): ShiftOption[] {
  return [...options].sort((a, b) => a.date.localeCompare(b.date) || a.machine.localeCompare(b.machine))
}

/** Смена с итогом и недовыпуском — то же правило, что у сервера для `totals.below_target`. */
export const isBelowTarget = (r: SummaryRow) => r.complete && (r.shortfall ?? 0) > 0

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
