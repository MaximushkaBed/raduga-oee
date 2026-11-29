/**
 * usePolling на фейковых таймерах: цепочка setTimeout (пауза отсчитывается от конца предыдущего
 * вызова), остановка при live = false и размонтировании, ошибки не останавливают опрос.
 */
import { renderHook } from '@testing-library/react'
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { usePolling } from './usePolling'

/** Промис, который тест завершает вручную — «медленный ответ сервера». */
function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((r) => (resolve = r))
  return { promise, resolve }
}

const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

describe('usePolling', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('первый вызов — через интервал, а не сразу: данные только что загружены', async () => {
    const tick = vi.fn()
    renderHook(() => usePolling(true, 1000, tick))
    await advance(999)
    expect(tick).not.toHaveBeenCalled()
    await advance(1)
    expect(tick).toHaveBeenCalledTimes(1)
    await advance(1000)
    expect(tick).toHaveBeenCalledTimes(2)
  })

  it('следующий вызов планируется после завершения предыдущего: медленный ответ не копит очередь', async () => {
    const pending = deferred()
    const tick = vi.fn().mockReturnValueOnce(pending.promise).mockResolvedValue(undefined)
    renderHook(() => usePolling(true, 1000, tick))
    await advance(1000)
    expect(tick).toHaveBeenCalledTimes(1)
    // ответ идёт 5 с — новых запросов за это время нет
    await advance(5000)
    expect(tick).toHaveBeenCalledTimes(1)
    await act(async () => pending.resolve())
    // пауза отсчитывается от конца ответа
    await advance(999)
    expect(tick).toHaveBeenCalledTimes(1)
    await advance(1)
    expect(tick).toHaveBeenCalledTimes(2)
  })

  it('live = false — опроса нет', async () => {
    const tick = vi.fn()
    renderHook(() => usePolling(false, 1000, tick))
    await advance(10_000)
    expect(tick).not.toHaveBeenCalled()
  })

  it('live стало false — опрос останавливается; снова true — возобновляется', async () => {
    const tick = vi.fn()
    const { rerender } = renderHook(({ live }) => usePolling(live, 1000, tick), { initialProps: { live: true } })
    await advance(2000)
    expect(tick).toHaveBeenCalledTimes(2)
    rerender({ live: false })
    await advance(5000)
    expect(tick).toHaveBeenCalledTimes(2)
    rerender({ live: true })
    await advance(1000)
    expect(tick).toHaveBeenCalledTimes(3)
  })

  it('размонтирование останавливает опрос', async () => {
    const tick = vi.fn()
    const { unmount } = renderHook(() => usePolling(true, 1000, tick))
    await advance(1000)
    unmount()
    await advance(5000)
    expect(tick).toHaveBeenCalledTimes(1)
  })

  it('уже отправленный запрос после остановки не порождает следующий', async () => {
    const pending = deferred()
    const tick = vi.fn().mockReturnValueOnce(pending.promise)
    const { rerender } = renderHook(({ live }) => usePolling(live, 1000, tick), { initialProps: { live: true } })
    await advance(1000)
    rerender({ live: false })
    await act(async () => pending.resolve())
    await advance(5000)
    expect(tick).toHaveBeenCalledTimes(1)
  })

  it('ошибка tick не останавливает опрос', async () => {
    const tick = vi.fn().mockRejectedValueOnce(new Error('сеть')).mockResolvedValue(undefined)
    renderHook(() => usePolling(true, 1000, tick))
    await advance(1000)
    await advance(1000)
    await advance(1000)
    expect(tick).toHaveBeenCalledTimes(3)
  })

  it('берётся самый свежий tick, а новая стрелка на каждом рендере не перезапускает таймер', async () => {
    const first = vi.fn()
    const second = vi.fn()
    const { rerender } = renderHook(({ tick }) => usePolling(true, 1000, tick), { initialProps: { tick: first } })
    await advance(600)
    rerender({ tick: second })
    // таймер не начат заново: до первого вызова оставалось 400 мс
    await advance(400)
    expect(first).not.toHaveBeenCalled()
    expect(second).toHaveBeenCalledTimes(1)
  })

  it('смена интервала перезапускает таймер с новым интервалом', async () => {
    const tick = vi.fn()
    const { rerender } = renderHook(({ ms }) => usePolling(true, ms, tick), { initialProps: { ms: 1000 } })
    rerender({ ms: 3000 })
    await advance(2999)
    expect(tick).not.toHaveBeenCalled()
    await advance(1)
    expect(tick).toHaveBeenCalledTimes(1)
  })
})
