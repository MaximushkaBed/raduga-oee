/**
 * Сессия пользователя: кто вошёл (`GET /api/v1/me`) и что ему можно (`GET /organizations/{org}/capabilities`).
 *
 * Разрешения здесь — только для отображения меню и кнопок (ADR-0007): сервер проверяет каждое действие
 * сам и отвечает 404/403, даже если кнопку показали по ошибке. Работаем с первой организацией
 * пользователя — переключателя организаций в интерфейсе пока нет.
 */
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import { api, ApiError, orgUrl } from '../shared/api'
import type { Capabilities, Me } from '../shared/types'

interface SessionState {
  me: Me | null
  /** slug текущей организации; `null`, если пользователь ни в одной не состоит. */
  org: string | null
  caps: Capabilities | null
  loading: boolean
  /** Перечитать сессию — после входа или принятия приглашения. */
  refresh: () => Promise<void>
  logout: () => Promise<void>
}

const Ctx = createContext<SessionState | null>(null)

/** Загружает сессию при старте приложения и раздаёт её через контекст. */
export function SessionProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null)
  const [caps, setCaps] = useState<Capabilities | null>(null)
  const [loading, setLoading] = useState(true)

  const refresh = useCallback(async () => {
    setLoading(true)
    try {
      const m = await api.get<Me>('/api/v1/me')
      setMe(m)
      const org = m.organizations[0]?.slug
      setCaps(org ? await api.get<Capabilities>(orgUrl(org, '/capabilities')) : null)
    } catch (e) {
      // 401 — штатное «не вошёл», остальное стоит увидеть в консоли
      if (!(e instanceof ApiError && e.status === 401)) console.error(e)
      setMe(null)
      setCaps(null)
    } finally {
      setLoading(false)
    }
  }, [])

  const logout = useCallback(async () => {
    // локальную сессию сбрасываем, даже если сервер недоступен
    await api.post('/api/v1/auth/logout').catch(() => undefined)
    setMe(null)
    setCaps(null)
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  return (
    <Ctx.Provider value={{ me, org: me?.organizations[0]?.slug ?? null, caps, loading, refresh, logout }}>
      {children}
    </Ctx.Provider>
  )
}

/** Текущая сессия; вне `SessionProvider` — ошибка разработчика. */
export function useSession() {
  const v = useContext(Ctx)
  if (!v) throw new Error('SessionProvider missing')
  return v
}

/**
 * Источник данных из `?source=`, иначе первый доступный (учебный набор). Источник хранится в адресе,
 * чтобы переход «назад» и ссылки между экранами не переключали его молча.
 */
export function useSourceParam(search: URLSearchParams): string {
  const { caps } = useSession()
  return search.get('source') ?? caps?.sources[0]?.slug ?? 'training-01'
}
