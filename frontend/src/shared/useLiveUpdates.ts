/**
 * Живые обновления экрана (ADR-0014): SSE-поток `GET /organizations/{org}/stream`, а если он недоступен —
 * запасной опрос `usePolling`. Контракт потока — docs/architecture/data-ingestion.md.
 */
import { useEffect, useRef, useState } from 'react'
import { orgUrl, qs } from './api'
import { usePolling } from './usePolling'

/** Цель подписки — ровно одна: смена, анализ остановки или прогон. */
export type LiveTarget =
  | { shift_id: string }
  | { event_id: string }
  | { repair_event_id: string }
  | { run_id: string }
  | { queue_source: string; queue_shift?: string; queue_date?: string }

const EVENT_OF: Record<string, string> = {
  queue_source: 'proposals.changed',
  shift_id: 'telemetry.changed',
  event_id: 'assessment.finished',
  repair_event_id: 'repairs.changed',
  run_id: 'run.changed',
}

/** Адрес подписки на одну цель. */
export function streamUrl(org: string, target: LiveTarget): string {
  return orgUrl(org, `/stream${qs(target as Record<string, string>)}`)
}

/** Имя SSE-события, которое означает «цель изменилась». */
export function changeEvent(target: LiveTarget): string {
  if ('queue_source' in target) return EVENT_OF.queue_source
  return EVENT_OF[Object.keys(target)[0]]
}

/**
 * Подписка экрана на изменения цели. Экран говорит только «на что подписаться» и «что перечитать».
 * - при подключении и после обрыва приходит `snapshot` — перечитываем карточку, ничего не пропустив;
 * - уведомление не несёт данных: данные берём обычным GET (`refresh`) с теми же проверками прав;
 * - сервер сливает частые изменения в один сигнал раз в 2 с — экран не дёргается.
 * Запасной опрос включается, если нет `EventSource` или поток закрыт окончательно (сервер без SSE,
 * 404/422, отзыв доступа — `CLOSED`). Временный обрыв браузер переподключает сам (`CONNECTING`).
 *
 * @param org       организация; без неё подписки нет
 * @param target    на что подписаться
 * @param live      есть ли что обновлять (смена идёт, анализ выполняется, прогон запущен); иначе ни потока, ни опроса
 * @param fallbackMs интервал опроса, если поток недоступен
 * @param refresh   перечитать данные экрана («тихо», без индикатора загрузки)
 */
export function useLiveUpdates(
  org: string | null,
  target: LiveTarget,
  live: boolean,
  fallbackMs: number,
  refresh: () => unknown,
): void {
  const refreshRef = useRef(refresh)
  useEffect(() => {
    refreshRef.current = refresh
  })
  const [sseFailed, setSseFailed] = useState(typeof EventSource === 'undefined')
  const key = JSON.stringify(target)

  useEffect(() => {
    if (!live || !org || sseFailed) return
    const t = JSON.parse(key) as LiveTarget
    const es = new EventSource(streamUrl(org, t), { withCredentials: true })
    const onChange = () => void refreshRef.current()
    es.addEventListener('snapshot', onChange)
    es.addEventListener(changeEvent(t), onChange)
    es.onerror = () => {
      // CONNECTING — браузер сам переподключится и получит snapshot; CLOSED — потока не будет, нужен опрос
      if (es.readyState === EventSource.CLOSED) setSseFailed(true)
    }
    return () => es.close()
  }, [org, key, live, sseFailed])

  usePolling(live && sseFailed, fallbackMs, () => refreshRef.current())
}
