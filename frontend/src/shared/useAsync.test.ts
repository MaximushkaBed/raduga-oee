/**
 * useAsync: состояния загрузки, гонка запросов при смене зависимостей, тихая перезагрузка опросов.
 */
import { act, renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ApiError } from './api'
import { useAsync } from './useAsync'

/** Промис, который тест разрешает вручную: так задаётся порядок ответов в гонке. */
function deferred<T>() {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('useAsync', () => {
  it('сначала loading без данных, затем данные', async () => {
    const d = deferred<string>()
    const { result } = renderHook(() => useAsync(() => d.promise, []))
    expect(result.current).toMatchObject({ loading: true, data: null, error: null })
    await act(async () => d.resolve('ok'))
    expect(result.current).toMatchObject({ loading: false, data: 'ok', error: null })
  })

  it('ApiError сервера отдаётся как есть', async () => {
    const err = new ApiError(404, 'not_found', 'Нет')
    const { result } = renderHook(() => useAsync(() => Promise.reject(err), []))
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.error).toBe(err)
    expect(result.current.data).toBeNull()
  })

  it('любая другая ошибка приводится к ApiError (status 0), чтобы ErrorBox показал текст', async () => {
    const { result } = renderHook(() => useAsync(() => Promise.reject(new Error('boom')), []))
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.error).toBeInstanceOf(ApiError)
    expect(result.current.error).toMatchObject({ status: 0, code: 'error', message: 'Error: boom' })
  })

  it('исключение, брошенное синхронно внутри fn, тоже становится ApiError', async () => {
    const { result } = renderHook(() =>
      useAsync<string>(() => {
        throw new TypeError('x is undefined')
      }, []),
    )
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.error).toMatchObject({ status: 0, message: 'TypeError: x is undefined' })
  })

  it('успешный повтор после ошибки очищает ошибку', async () => {
    const fn = vi.fn<() => Promise<string>>().mockRejectedValueOnce(new ApiError(500, 'error', 'Сбой'))
    fn.mockResolvedValueOnce('ok')
    const { result } = renderHook(() => useAsync(fn, []))
    await waitFor(() => expect(result.current.error).not.toBeNull())
    await act(() => result.current.reload())
    expect(result.current).toMatchObject({ data: 'ok', error: null, loading: false })
  })

  it('перезапускается при смене deps, но не при новом рендере с теми же deps', async () => {
    const fn = vi.fn((id: string) => Promise.resolve(`shift ${id}`))
    const { result, rerender } = renderHook(({ id }) => useAsync(() => fn(id), [id]), { initialProps: { id: 'a' } })
    await waitFor(() => expect(result.current.data).toBe('shift a'))
    rerender({ id: 'a' })
    expect(fn).toHaveBeenCalledTimes(1)
    rerender({ id: 'b' })
    await waitFor(() => expect(result.current.data).toBe('shift b'))
    expect(fn).toHaveBeenCalledTimes(2)
  })

  it('гонка: устаревший ответ, пришедший позже свежего, не перетирает данные', async () => {
    const slow = deferred<string>()
    const fast = deferred<string>()
    const byId: Record<string, Promise<string>> = { old: slow.promise, new: fast.promise }
    const { result, rerender } = renderHook(({ id }) => useAsync(() => byId[id], [id]), {
      initialProps: { id: 'old' },
    })
    rerender({ id: 'new' })
    await act(async () => fast.resolve('свежие'))
    expect(result.current).toMatchObject({ data: 'свежие', loading: false })
    await act(async () => slow.resolve('устаревшие'))
    expect(result.current.data).toBe('свежие')
  })

  it('гонка: ошибка устаревшего запроса не показывается поверх свежих данных', async () => {
    const slow = deferred<string>()
    const fast = deferred<string>()
    const byId: Record<string, Promise<string>> = { old: slow.promise, new: fast.promise }
    const { result, rerender } = renderHook(({ id }) => useAsync(() => byId[id], [id]), {
      initialProps: { id: 'old' },
    })
    rerender({ id: 'new' })
    await act(async () => fast.resolve('свежие'))
    await act(async () => slow.reject(new ApiError(404, 'not_found', 'Нет')))
    expect(result.current).toMatchObject({ data: 'свежие', error: null })
  })

  it('гонка: завершение устаревшего запроса не снимает loading свежего', async () => {
    const slow = deferred<string>()
    const fast = deferred<string>()
    const byId: Record<string, Promise<string>> = { old: slow.promise, new: fast.promise }
    const { result, rerender } = renderHook(({ id }) => useAsync(() => byId[id], [id]), {
      initialProps: { id: 'old' },
    })
    rerender({ id: 'new' })
    await act(async () => slow.resolve('устаревшие'))
    expect(result.current).toMatchObject({ loading: true, data: null })
    await act(async () => fast.resolve('свежие'))
    expect(result.current).toMatchObject({ loading: false, data: 'свежие' })
  })

  it('reload(true) — тихая перезагрузка: loading не включается, данные остаются на экране', async () => {
    let n = 0
    const pending: ReturnType<typeof deferred<number>>[] = []
    const fn = () => {
      n += 1
      if (n === 1) return Promise.resolve(1)
      const d = deferred<number>()
      pending.push(d)
      return d.promise
    }
    const { result } = renderHook(() => useAsync(fn, []))
    await waitFor(() => expect(result.current.data).toBe(1))

    let done!: Promise<void>
    act(() => {
      done = result.current.reload(true)
    })
    expect(result.current).toMatchObject({ loading: false, data: 1 })
    await act(async () => {
      pending[0].resolve(2)
      await done
    })
    expect(result.current).toMatchObject({ loading: false, data: 2 })
  })

  it('reload() без аргумента включает loading', async () => {
    const pending: ReturnType<typeof deferred<number>>[] = []
    let first = true
    const fn = () => {
      if (first) {
        first = false
        return Promise.resolve(1)
      }
      const d = deferred<number>()
      pending.push(d)
      return d.promise
    }
    const { result } = renderHook(() => useAsync(fn, []))
    await waitFor(() => expect(result.current.data).toBe(1))
    act(() => {
      void result.current.reload()
    })
    expect(result.current.loading).toBe(true)
    await act(async () => pending[0].resolve(2))
    expect(result.current).toMatchObject({ loading: false, data: 2 })
  })

  it('тихая перезагрузка с ошибкой оставляет прежние данные и показывает ошибку', async () => {
    const fn = vi.fn<() => Promise<number>>().mockResolvedValueOnce(1)
    fn.mockRejectedValueOnce(new ApiError(0, 'network', 'Нет связи с сервером.'))
    const { result } = renderHook(() => useAsync(fn, []))
    await waitFor(() => expect(result.current.data).toBe(1))
    await act(() => result.current.reload(true))
    expect(result.current.data).toBe(1)
    expect(result.current.error?.message).toBe('Нет связи с сервером.')
  })

  it('setData кладёт ответ команды прямо в состояние', async () => {
    const { result } = renderHook(() => useAsync(() => Promise.resolve({ v: 1 }), []))
    await waitFor(() => expect(result.current.data).toEqual({ v: 1 }))
    act(() => result.current.setData({ v: 2 }))
    expect(result.current.data).toEqual({ v: 2 })
  })
})
