import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError } from './api'

/**
 * Загружает данные при монтировании и при изменении `deps`. Ответы устаревших запросов (`seq`)
 * отбрасываются — быстрая смена фильтра не перетирает свежие данные старыми. `reload(true)` — тихая
 * перезагрузка для живых обновлений, без мигания индикатора; `setData` кладёт ответ команды без лишнего GET.
 * Любая ошибка приводится к `ApiError`, чтобы `ErrorBox` всегда мог показать текст.
 */
export function useAsync<T>(fn: () => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<ApiError | null>(null)
  const [loading, setLoading] = useState(true)
  const seq = useRef(0)

  const run = useCallback(async (silent = false) => {
    const id = ++seq.current
    if (!silent) setLoading(true)
    try {
      const v = await fn()
      if (id === seq.current) {
        setData(v)
        setError(null)
      }
    } catch (e) {
      if (id === seq.current) setError(e instanceof ApiError ? e : new ApiError(0, 'error', String(e)))
    } finally {
      if (id === seq.current) setLoading(false)
    }
    // зависимости задаёт вызывающий: fn — новая стрелка на каждом рендере
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)

  useEffect(() => {
    void run()
  }, [run])

  return { data, error, loading, reload: run, setData }
}
