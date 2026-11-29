import { describe, expect, it, vi } from 'vitest'
import { ApiError } from './api'
import { isVersionConflict, retryOnConflict } from './retryOnConflict'

const conflict = () => new ApiError(409, 'version_conflict', 'Прогон изменился. Повторите команду.')

describe('retryOnConflict (команды прогона при гонке с фоновым движком)', () => {
  it('успех с первой попытки — один вызов', async () => {
    const fn = vi.fn().mockResolvedValue('ok')
    await expect(retryOnConflict(fn, 3, 0)).resolves.toBe('ok')
    expect(fn).toHaveBeenCalledTimes(1)
  })

  it('409 version_conflict повторяется, пока команда не пройдёт', async () => {
    const fn = vi.fn().mockRejectedValueOnce(conflict()).mockRejectedValueOnce(conflict()).mockResolvedValue('ok')
    await expect(retryOnConflict(fn, 3, 0)).resolves.toBe('ok')
    expect(fn).toHaveBeenCalledTimes(3)
  })

  it('не больше заданного числа повторов: затем отдаёт последнюю ошибку', async () => {
    const fn = vi.fn().mockRejectedValue(conflict())
    await expect(retryOnConflict(fn, 3, 0)).rejects.toMatchObject({ status: 409, code: 'version_conflict' })
    expect(fn).toHaveBeenCalledTimes(4)
  })

  it('другая ошибка — сразу, без повтора (в том числе 409 с другим кодом)', async () => {
    for (const err of [
      new ApiError(409, 'run_finished', 'Прогон уже завершён.'),
      new ApiError(403, 'forbidden', 'Нет прав'),
      new ApiError(0, 'network', 'Нет связи с сервером.'),
    ]) {
      const fn = vi.fn().mockRejectedValue(err)
      await expect(retryOnConflict(fn, 3, 0)).rejects.toBe(err)
      expect(fn).toHaveBeenCalledTimes(1)
    }
  })

  it('пауза между попытками', async () => {
    vi.useFakeTimers()
    try {
      const fn = vi.fn().mockRejectedValueOnce(conflict()).mockResolvedValue('ok')
      const p = retryOnConflict(fn, 3, 150)
      await vi.advanceTimersByTimeAsync(149)
      expect(fn).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(1)
      await expect(p).resolves.toBe('ok')
      expect(fn).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('isVersionConflict распознаёт только 409 version_conflict', () => {
    expect(isVersionConflict(conflict())).toBe(true)
    expect(isVersionConflict(new ApiError(409, 'conflict', ''))).toBe(false)
    expect(isVersionConflict(new Error('x'))).toBe(false)
  })
})
