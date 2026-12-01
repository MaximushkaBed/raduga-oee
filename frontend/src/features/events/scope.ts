/**
 * Область очереди остановок на экране 03: одна смена (`?shift=`) или весь день (`?date=`).
 *
 * Из сводки руководителя (экран 16) «События на проверке» ведут в очередь всех доступных смен дня —
 * сервер умеет `GET /events?date=` (день начала смены по местному времени, ночная смена — целиком
 * в дне начала). День важнее смены: с ним в очереди остановки разных станков и смен, а смена события
 * нужна только для его карточки. Область хранится в адресе, переход по очереди её не теряет.
 */
export type QueueScope = { kind: 'shift'; shift: string } | { kind: 'day'; date: string } | { kind: 'none' }

/** Область из адреса; без `date` и `shift` — смена самого события (прямая ссылка на событие). */
export function queueScope(search: URLSearchParams, eventShiftId: string | null): QueueScope {
  const day = search.get('date')
  if (day) return { kind: 'day', date: day }
  const shift = search.get('shift') ?? eventShiftId
  return shift ? { kind: 'shift', shift } : { kind: 'none' }
}

/** Параметры адреса и запроса `GET /events` для области: ровно один из `shift` и `date`. */
export function scopeParams(scope: QueueScope): { shift?: string; date?: string } {
  return scope.kind === 'shift' ? { shift: scope.shift } : scope.kind === 'day' ? { date: scope.date } : {}
}

/** При листании карточек сохраняем адрес исходного списка отдельно от фильтра очереди смены. */
export function listContext(search: URLSearchParams) {
  const from = search.get('from')
  if (from === 'unreviewed') return { from, machine: search.get('machine') }
  if (from === 'period') return { from, list_status: search.get('list_status') }
  return {}
}
