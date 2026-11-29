import { useEffect, useRef } from 'react'

/**
 * Запасной транспорт живых экранов (ADR-0014): вызывает `tick`, пока `live` истинно. Им пользуется
 * только `useLiveUpdates`, когда SSE недоступен. Следующий вызов — через `intervalMs` после конца
 * предыдущего (цепочка `setTimeout`): медленный сервер не копит очередь запросов. `tick` берётся
 * свежий через ref, ошибки опрос не останавливают — их показывает `useAsync`.
 */
export function usePolling(live: boolean, intervalMs: number, tick: () => unknown): void {
  const tickRef = useRef(tick)
  useEffect(() => {
    tickRef.current = tick
  })

  useEffect(() => {
    if (!live) return
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const schedule = () => {
      timer = setTimeout(async () => {
        try {
          await tickRef.current()
        } catch {
          // ошибку показывает экран через своё состояние; опрос продолжается
        }
        if (!stopped) schedule()
      }, intervalMs)
    }
    schedule()
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [live, intervalMs])
}
