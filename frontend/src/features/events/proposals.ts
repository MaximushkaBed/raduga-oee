/**
 * Правила предложений сотрудников без JSX: тело `POST /events/{id}/proposals`, выбор свидетельств
 * карточки, подписи и разбор ошибок отправки.
 *
 * Предложение — мнение сотрудника (оператора, наладчика, технолога, ОТК или мастера) о причине
 * остановки. Оно не меняет решение мастера, версию события и категорию в сводке
 * (spec/docs/roles_and_permissions.md: «Другие производственные роли могут предложить причину»).
 *
 * Повтор с тем же `Idempotency-Key` возвращает сохранённое предложение (200 вместо 201), тот же ключ
 * с другим содержимым — 409 `idempotency_conflict`. Поэтому ключ, как и у решения мастера
 * (`decision.ts`), живёт, только пока не изменилось содержимое (`proposalSignature`).
 */
import { ApiError } from '../../shared/api'
import { CATEGORY_TITLES } from '../../shared/format'
import type { Decision, Evidence, Proposal, ProposalReference } from '../../shared/types'
import { evidenceAuthor } from './labels'

/** Тело запроса предложения. */
export interface ProposalRequest {
  category: string
  /** пустой комментарий — `null`: сервер не принимает пустую строку (1–1000 символов после обрезки) */
  comment: string | null
  evidence: ProposalReference[]
}

/**
 * Ключ свидетельства в выборе формы. Номер записи уникален только внутри вида (сервер различает
 * сообщение и заметку с одинаковым `record_id`), поэтому вид входит в ключ. Версия заметки — нет:
 * если заметку исправили, пока форма открыта, отметка остаётся, а в запрос уходит версия,
 * которую сейчас показывает карточка.
 */
export function evidenceKey(r: { kind: string; record_id: string }): string {
  return `${r.kind}:${r.record_id}`
}

/** Ссылка на свидетельство карточки. Заметка без версии сослаться не может — серверу нужна версия. */
export function evidenceReference(r: Evidence): ProposalReference | null {
  if (r.kind === 'controller_message') return { kind: 'controller_message', record_id: r.record_id }
  return r.revision == null ? null : { kind: 'master_note', record_id: r.record_id, revision: r.revision }
}

/** Свидетельства, на которые можно сослаться, — в порядке карточки. */
export function referableEvidence(evidence: Evidence[]): Evidence[] {
  return evidence.filter((r) => evidenceReference(r) !== null)
}

/**
 * Собирает тело запроса. Комментарий обрезается так же, как на сервере, чтобы «Течь » и «Течь» были
 * одним предложением с одним ключом. В ссылки попадают только отмеченные свидетельства, которые
 * ещё есть в карточке: отметка исчезнувшей записи не должна уйти на сервер.
 */
export function buildProposalRequest(
  category: string,
  comment: string,
  evidence: Evidence[],
  selected: ReadonlySet<string>,
): ProposalRequest {
  const refs = evidence
    .filter((r) => selected.has(evidenceKey(r)))
    .map(evidenceReference)
    .filter((r): r is ProposalReference => r !== null)
  return { category, comment: comment.trim() || null, evidence: refs }
}

/**
 * Отпечаток содержимого предложения. Ссылки сортируются: сервер не считает порядок отметок
 * частью команды, и смена порядка не должна порождать новый ключ.
 */
export function proposalSignature(r: ProposalRequest): string {
  const refs = r.evidence
    .map((x) => JSON.stringify([x.kind, x.record_id, x.kind === 'master_note' ? x.revision : 0]))
    .sort()
  return JSON.stringify([r.category, r.comment, refs])
}

/** Заголовки запроса: ключ идемпотентности одной попытки отправки. */
export function proposalHeaders(idempotencyKey: string): Record<string, string> {
  return { 'Idempotency-Key': idempotencyKey }
}

/**
 * Ошибка отправки для показа. `refresh` — карточка на экране, вероятно, устарела (изменились
 * свидетельства или права), её стоит перечитать; `resetKey` — прежний ключ больше не нужен.
 */
export interface ProposalFailure {
  msg: string
  refresh: boolean
  resetKey: boolean
}

/**
 * Разбирает ошибку отправки:
 * - нет связи или ошибка сервера (5xx) — неизвестно, дошло ли предложение; ключ сохраняется, и повтор
 *   того же предложения не создаст второе;
 * - 409 `idempotency_conflict` — первая отправка с этим ключом дошла с другим содержимым: просим
 *   обновить карточку и проверить список, следующая отправка берёт новый ключ;
 * - 422 `invalid_evidence` — выбранной записи больше нет в карточке или заметку исправили:
 *   нужно перечитать свидетельства;
 * - прочие ответы (403, 404, проверка полей) — текст сервера; запрос не сохранён, ключ не нужен.
 */
export function proposalFailure(err: unknown): ProposalFailure {
  if (!(err instanceof ApiError)) return { msg: 'Не удалось отправить предложение.', refresh: false, resetKey: false }
  if (err.status === 0 || err.status >= 500)
    return {
      msg: `${err.message} Повторная отправка не создаст второе предложение.`,
      refresh: false,
      resetKey: false,
    }
  if (err.status === 409 && err.code === 'idempotency_conflict')
    return {
      msg: 'Первая отправка уже дошла до сервера с другим содержимым. Обновите карточку и проверьте список предложений.',
      refresh: true,
      resetKey: true,
    }
  if (err.status === 422 && err.code === 'invalid_evidence')
    return {
      msg: `${err.message} Свидетельства могли измениться — обновите карточку и отметьте их заново.`,
      refresh: true,
      resetKey: true,
    }
  return { msg: err.message, refresh: err.status === 403 || err.status === 409, resetKey: true }
}

/** Название категории; неизвестный код показываем как есть, а не пустую строку. */
export function proposalCategoryTitle(category: string): string {
  return CATEGORY_TITLES[category] ?? category
}

/** Автор предложения. Сервер отдаёт только имя; пустое имя не должно оставлять «· 10:20». */
export function proposalAuthor(p: Proposal): string {
  return p.author || 'Сотрудник'
}

/**
 * Как предложение соотносится с текущим решением мастера. Это подпись к текущему состоянию, а не
 * статус самого предложения: сервер не хранит «принято / отклонено», решение сохраняется отдельно.
 */
export function proposalStatus(p: Proposal, decision: Decision | null): { title: string; tone: 'ok' | 'pending' } {
  if (!decision) return { title: 'Ждёт решения мастера', tone: 'pending' }
  return decision.category === p.category
    ? { title: 'Совпадает с решением мастера', tone: 'ok' }
    : { title: 'В решении мастера — другая причина', tone: 'pending' }
}

/** Действующая запись карточки, на которую ссылается предложение (по виду и номеру, без версии). */
export function currentEvidence(ref: ProposalReference, evidence: Evidence[]): Evidence | undefined {
  return evidence.find((r) => evidenceKey(r) === evidenceKey(ref))
}

/** Откуда запись в предложении: станок, автор наблюдения или журнал мастера. */
export function referenceSource(ref: ProposalReference, current: Evidence | undefined): string {
  if (ref.kind === 'controller_message') return 'Станок'
  return current ? evidenceAuthor(current) : 'Заметка'
}

/**
 * Заметку исправили после подачи: в предложении — текст той версии, которую видел автор, а в
 * доказательствах карточки уже другой. Без пометки мастер принял бы старый текст за действующий.
 */
export function noteRevisedSince(ref: ProposalReference, current: Evidence | undefined): boolean {
  return ref.kind === 'master_note' && current?.revision != null && current.revision !== ref.revision
}
