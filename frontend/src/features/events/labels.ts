/**
 * Подписи и статусы экрана 03 «События и остановка» без JSX: что показать в строке очереди,
 * в шапке разбора и в блоке анализа ИИ. Только отображение — статусы вычисляет сервер.
 */
import { time, timeSec } from '../../shared/format'
import type { Assessment, Evidence, EventRow } from '../../shared/types'

/** Фильтры очереди: ключ живёт в адресе (`?status=`), чтобы переход между строками его сохранял. */
export const FILTERS = [
  ['pending', 'На проверке'],
  ['needs_clarification', 'Нужно уточнить'],
  ['confirmed', 'Подтверждены'],
  ['all', 'Все'],
] as const

/** Фильтр по умолчанию: мастер открывает очередь, чтобы разобрать непроверенное. */
export const DEFAULT_FILTER = 'pending'

/** Короткие статусы анализа ИИ для строки очереди; остальное — готовое предложение. */
const AI_STATUS_SHORT: Record<string, string> = {
  running: 'Анализ выполняется…',
  error: 'Ошибка анализа',
  insufficient_evidence: 'Недостаточно свидетельств',
  needs_clarification: 'ИИ: нужно уточнить',
}

/** Короткий статус анализа ИИ для строки очереди. */
export function aiStatusShort(q: EventRow): string {
  return AI_STATUS_SHORT[q.assessment?.status ?? ''] ?? 'Предложение ИИ'
}

const REVIEW_TITLES: Record<string, string> = {
  confirmed: 'Подтверждено',
  needs_clarification: 'Нужно уточнить',
  needs_review: 'Нужен пересмотр',
}

/** Подпись статуса разбора остановки; без решения — «На проверке». */
export function reviewTitle(s: string): string {
  return REVIEW_TITLES[s] ?? 'На проверке'
}

const REVIEW_TONES: Record<string, 'ok' | 'warn'> = {
  confirmed: 'ok',
  needs_clarification: 'warn',
  needs_review: 'warn',
}

/**
 * Тон плашки статуса (суффикс класса `status-…`): «нужно уточнить» и «нужен пересмотр» —
 * предупреждение, потому что событие вернулось в очередь и требует внимания мастера.
 */
export function reviewTone(s: string): 'ok' | 'warn' | 'pending' {
  return REVIEW_TONES[s] ?? 'pending'
}

/**
 * Категория в строке очереди: решение мастера важнее предложения ИИ, потому что окончательное
 * решение — за мастером. Пустая строка — ни того, ни другого нет.
 */
export function queueCategorySuffix(q: EventRow): string {
  if (q.decision) return ` · ${q.decision.category_title}`
  if (q.assessment?.category_title) return ` · ${q.assessment.category_title}`
  return ''
}

/** Вторая строка элемента очереди: кто решил или на какой стадии анализ. */
export function queueSubtitle(q: EventRow): string {
  if (q.decision) return `Решение мастера · ${q.decision.author}`
  return q.assessment ? aiStatusShort(q) : 'Анализ не выполнен'
}

/** Кто автор свидетельства: станок, сотрудник (добавил наблюдение в системе) или журнал мастера. */
export function evidenceAuthor(r: Evidence): string {
  if (r.kind === 'controller_message') return 'Станок'
  return r.origin === 'user' ? (r.author ?? 'Сотрудник') : 'Мастер'
}

/** Время свидетельства: момент сообщения станка или интервал записи мастера. */
export function evidenceWhen(r: Evidence): string {
  return r.time ? timeSec(r.time) : `${time(r.start!)}–${time(r.end!)}`
}

/** Заголовок готового анализа ИИ (кроме «выполняется» и «ошибка» — у них свой вид). */
export function assessmentTitle(as: Assessment): string {
  if (as.status === 'insufficient_evidence') return 'Недостаточно свидетельств'
  if (as.status === 'needs_clarification')
    return `Нужно уточнить${as.category_title ? ` · вероятно ${as.category_title}` : ''}`
  return `Предложение ИИ: ${as.category_title}`
}

/** Статусы оценки ИИ в истории решений; код статуса остаётся в подсказке строки. */
const HISTORY_STATUS: Record<string, string> = {
  running: 'выполняется',
  proposed: 'предложение',
  needs_clarification: 'нужно уточнить',
  insufficient_evidence: 'недостаточно свидетельств',
}

/** Строка оценки ИИ в истории решений; незнакомый статус — нейтральный текст, а не сырой код. */
export function assessmentHistoryStatus(a: Assessment): string {
  if (a.status === 'error') return `ошибка: ${a.error?.code}`
  const title = HISTORY_STATUS[a.status] ?? 'Статус: неизвестен'
  return `${title}${a.category_title ? `: ${a.category_title}` : ''}`
}

/** Что модель получит на вход — подсказка до первого анализа. */
export function assessmentInputHint(evidence: Evidence[]): string {
  return evidence.length ? evidence.map((x) => x.record_id).join(' и ') : 'пустой список свидетельств'
}
