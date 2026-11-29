import { useEffect, useRef } from 'react'

/**
 * Периодически вызывает `tick`, пока `live` истинно: единая точка опроса живых экранов
 * (анализ ИИ на экране 03, прогон эмулятора и сценария, обзор идущей смены).
 *
 * Это первый транспорт обновлений до SSE. ТЗ (`spec/docs/architecture.md`) прямо разрешает:
 * «Polling допустим как первый рабочий транспорт, если нет ложного realtime». Поэтому экраны
 * не знают, как именно приходят обновления, — они говорят только «что перезагрузить» и «пока что»;
 * переход на SSE заменит тело этого хука, а не код экранов (ADR-0014; минус опроса — в ADR-0012).
 *
 * Правила:
 * - следующий вызов планируется через `intervalMs` после того, как закончился предыдущий
 *   (цепочка `setTimeout`, а не `setInterval`): медленный ответ сервера не накапливает очередь
 *   одинаковых запросов, а между ответом и новым запросом всегда есть пауза `intervalMs`;
 * - когда `live` стало ложным (анализ закончился, прогон на паузе или завершён) и при размонтировании
 *   опрос останавливается; уже отправленный запрос не порождает следующий;
 * - `tick` берётся самый свежий (через ref), поэтому стрелка, созданная на каждом рендере,
 *   не перезапускает таймер;
 * - ошибки `tick` не останавливают опрос: `useAsync.reload` сам кладёт ошибку в состояние экрана.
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
