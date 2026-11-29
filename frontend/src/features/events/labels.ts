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

/** Короткий статус анализа ИИ для строки очереди. */
export function aiStatusShort(q: EventRow): string {
  const s = q.assessment?.status
  return s === 'running'
    ? 'Анализ выполняется…'
    : s === 'error'
      ? 'Ошибка анализа'
      : s === 'insufficient_evidence'
        ? 'Недостаточно свидетельств'
        : s === 'needs_clarification'
          ? 'ИИ: нужно уточнить'
          : 'Предложение ИИ'
}

/** Подпись статуса разбора остановки. */
export function reviewTitle(s: string): string {
  return s === 'confirmed'
    ? 'Подтверждено'
    : s === 'needs_clarification'
      ? 'Нужно уточнить'
      : s === 'needs_review'
        ? 'Нужен пересмотр'
        : 'На проверке'
}

/**
 * Тон плашки статуса (суффикс класса `status-…`): «нужно уточнить» и «нужен пересмотр» —
 * предупреждение, потому что событие вернулось в очередь и требует внимания мастера.
 */
export function reviewTone(s: string): 'ok' | 'warn' | 'pending' {
  return s === 'confirmed' ? 'ok' : s === 'needs_clarification' || s === 'needs_review' ? 'warn' : 'pending'
}

/**
 * Категория в строке очереди: решение мастера важнее предложения ИИ, потому что окончательное
 * решение — за мастером. Пустая строка — ни того, ни другого нет.
 */
export function queueCategorySuffix(q: EventRow): string {
  return q.decision
    ? ` · ${q.decision.category_title}`
    : q.assessment?.category_title
      ? ` · ${q.assessment.category_title}`
      : ''
}

/** Вторая строка элемента очереди: кто решил или на какой стадии анализ. */
export function queueSubtitle(q: EventRow): string {
  return q.decision ? `Решение мастера · ${q.decision.author}` : q.assessment ? aiStatusShort(q) : 'Анализ не выполнен'
}

/** Кто автор свидетельства: станок, сотрудник (добавил наблюдение в системе) или журнал мастера. */
export function evidenceAuthor(r: Evidence): string {
  return r.kind === 'controller_message' ? 'Станок' : r.origin === 'user' ? (r.author ?? 'Сотрудник') : 'Мастер'
}

/** Время свидетельства: момент сообщения станка или интервал записи мастера. */
export function evidenceWhen(r: Evidence): string {
  return r.time ? timeSec(r.time) : `${time(r.start!)}–${time(r.end!)}`
}

/** Заголовок готового анализа ИИ (кроме «выполняется» и «ошибка» — у них свой вид). */
export function assessmentTitle(as: Assessment): string {
  return as.status === 'insufficient_evidence'
    ? 'Недостаточно свидетельств'
    : as.status === 'needs_clarification'
      ? `Нужно уточнить${as.category_title ? ` · вероятно ${as.category_title}` : ''}`
      : `Предложение ИИ: ${as.category_title}`
}

/** Строка оценки ИИ в истории решений. */
export function assessmentHistoryStatus(a: Assessment): string {
  return a.status === 'error'
    ? `ошибка: ${a.error?.code}`
    : `${a.status}${a.category_title ? `: ${a.category_title}` : ''}`
}

/** Что модель получит на вход — подсказка до первого анализа. */
export function assessmentInputHint(evidence: Evidence[]): string {
  return evidence.length ? evidence.map((x) => x.record_id).join(' и ') : 'пустой список свидетельств'
}
