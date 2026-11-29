import { useEffect, useRef, useState } from 'react'
import { orgUrl, qs } from './api'
import { usePolling } from './usePolling'

/**
 * Живые обновления экрана (ADR-0014): SSE-поток `GET /organizations/{org}/stream`, а если он недоступен —
 * прежний опрос `usePolling`. Экран говорит только «на что подписаться» и «что перечитать».
 *
 * Контракт потока (docs/architecture/data-ingestion.md, «Подписка на телеметрию смены»):
 * - ровно одна цель: `shift_id` → событие `telemetry.changed`, `event_id` → `assessment.finished`,
 *   `run_id` → `run.changed`; права проверяет сервер при открытии и при каждой проверке версии;
 * - при подключении и после обрыва приходит `snapshot` — перечитываем карточку, ничего не пропустив;
 * - уведомление не несёт данных, только «изменилось»: данные берём обычным GET (`refresh`), с теми же
 *   проверками прав и тем же видом, что без потока;
 * - сервер проверяет версию раз в 2 с и сливает частые изменения в один сигнал — экран не дёргается.
 *
 * Откат на опрос: если браузер не умеет `EventSource` или поток закрыт окончательно (сервер без SSE,
 * 404/422, отзыв доступа — `readyState === CLOSED`). Временный обрыв сети браузер переподключает сам
 * (`CONNECTING`), опрос при этом не включаем.
 */
export type LiveTarget = { shift_id: string } | { event_id: string } | { run_id: string }

const EVENT_OF: Record<string, string> = {
  shift_id: 'telemetry.changed',
  event_id: 'assessment.finished',
  run_id: 'run.changed',
}

/** Адрес подписки на одну цель. */
export function streamUrl(org: string, target: LiveTarget): string {
  return orgUrl(org, `/stream${qs(target as Record<string, string>)}`)
}

/** Имя SSE-события, которое означает «цель изменилась». */
export function changeEvent(target: LiveTarget): string {
  return EVENT_OF[Object.keys(target)[0]]
}

/**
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
