/**
 * useLiveUpdates: SSE-подписка на одну цель, перечитывание по `snapshot` и событию изменения,
 * откат на опрос, если поток закрыт окончательно, и закрытие подписки при уходе с экрана.
 * Настоящего EventSource в jsdom нет — подменяем управляемой заглушкой.
 */
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { changeEvent, streamUrl, useLiveUpdates } from './useLiveUpdates'

class FakeEventSource {
  static CONNECTING = 0
  static OPEN = 1
  static CLOSED = 2
  static all: FakeEventSource[] = []
  readyState = FakeEventSource.CONNECTING
  onerror: ((e: Event) => void) | null = null
  closed = false
  private listeners = new Map<string, (() => void)[]>()
  url: string
  init?: EventSourceInit
  constructor(url: string, init?: EventSourceInit) {
    this.url = url
    this.init = init
    FakeEventSource.all.push(this)
  }
  addEventListener(type: string, fn: () => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn])
  }
  close() {
    this.closed = true
    this.readyState = FakeEventSource.CLOSED
  }
  emit(type: string) {
    for (const fn of this.listeners.get(type) ?? []) fn()
  }
  fail(state: number) {
    this.readyState = state
    this.onerror?.(new Event('error'))
  }
}

beforeEach(() => {
  FakeEventSource.all = []
  vi.stubGlobal('EventSource', FakeEventSource)
})
afterEach(() => vi.useRealTimers())

describe('адрес и событие подписки', () => {
  it('одна цель в query, событие по виду цели', () => {
    expect(streamUrl('demo', { shift_id: 's1' })).toBe('/api/v1/organizations/demo/stream?shift_id=s1')
    expect(changeEvent({ shift_id: 's1' })).toBe('telemetry.changed')
    expect(changeEvent({ event_id: 'e1' })).toBe('assessment.finished')
    expect(changeEvent({ run_id: 'r1' })).toBe('run.changed')
  })
})

describe('useLiveUpdates', () => {
  it('подписывается с cookie сессии; snapshot и событие изменения перечитывают данные, чужие события — нет', () => {
    const refresh = vi.fn()
    renderHook(() => useLiveUpdates('demo', { run_id: 'r1' }, true, 800, refresh))
    const es = FakeEventSource.all[0]
    expect(es.url).toBe('/api/v1/organizations/demo/stream?run_id=r1')
    expect(es.init).toEqual({ withCredentials: true })
    act(() => es.emit('snapshot'))
    act(() => es.emit('run.changed'))
    act(() => es.emit('telemetry.changed'))
    expect(refresh).toHaveBeenCalledTimes(2)
  })

  it('не live — подписки нет; стало не live или ушли с экрана — подписка закрыта', () => {
    const refresh = vi.fn()
    const { rerender, unmount } = renderHook(
      ({ live }) => useLiveUpdates('demo', { shift_id: 's1' }, live, 2000, refresh),
      { initialProps: { live: false } },
    )
    expect(FakeEventSource.all).toHaveLength(0)
    rerender({ live: true })
    expect(FakeEventSource.all).toHaveLength(1)
    rerender({ live: false })
    expect(FakeEventSource.all[0].closed).toBe(true)
    rerender({ live: true })
    unmount()
    expect(FakeEventSource.all[1].closed).toBe(true)
  })

  it('смена цели — новая подписка, старая закрыта', () => {
    const { rerender } = renderHook(({ id }) => useLiveUpdates('demo', { event_id: id }, true, 1500, vi.fn()), {
      initialProps: { id: 'e1' },
    })
    rerender({ id: 'e2' })
    expect(FakeEventSource.all.map((e) => [e.url, e.closed])).toEqual([
      ['/api/v1/organizations/demo/stream?event_id=e1', true],
      ['/api/v1/organizations/demo/stream?event_id=e2', false],
    ])
  })

  it('временный обрыв (CONNECTING) — браузер переподключится сам, опрос не включается', async () => {
    vi.useFakeTimers()
    const refresh = vi.fn()
    renderHook(() => useLiveUpdates('demo', { shift_id: 's1' }, true, 2000, refresh))
    act(() => FakeEventSource.all[0].fail(FakeEventSource.CONNECTING))
    await act(() => vi.advanceTimersByTimeAsync(6000))
    expect(refresh).not.toHaveBeenCalled()
  })

  it('поток закрыт окончательно (CLOSED: нет SSE, 404, отзыв доступа) — откат на опрос с интервалом', async () => {
    vi.useFakeTimers()
    const refresh = vi.fn()
    renderHook(() => useLiveUpdates('demo', { shift_id: 's1' }, true, 2000, refresh))
    act(() => FakeEventSource.all[0].fail(FakeEventSource.CLOSED))
    await act(() => vi.advanceTimersByTimeAsync(2000))
    expect(refresh).toHaveBeenCalledTimes(1)
    await act(() => vi.advanceTimersByTimeAsync(2000))
    expect(refresh).toHaveBeenCalledTimes(2)
    // после отказа новую подписку не открываем — иначе экран чередовал бы поток и опрос
    expect(FakeEventSource.all).toHaveLength(1)
  })

  it('браузер без EventSource — сразу опрос', async () => {
    vi.stubGlobal('EventSource', undefined)
    vi.useFakeTimers()
    const refresh = vi.fn()
    renderHook(() => useLiveUpdates('demo', { shift_id: 's1' }, true, 2000, refresh))
    await act(() => vi.advanceTimersByTimeAsync(2000))
    expect(refresh).toHaveBeenCalledTimes(1)
  })

  it('без организации подписки нет', () => {
    renderHook(() => useLiveUpdates(null, { shift_id: 's1' }, true, 2000, vi.fn()))
    expect(FakeEventSource.all).toHaveLength(0)
  })
})
