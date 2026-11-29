/**
 * Загрузчик сессии: при старте приложения читает `/me` и разрешения выбранной организации
 * и раздаёт их через контекст (правила и хуки — в `session.ts`).
 */
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { api, ApiError, orgUrl } from '../shared/api'
import type { Capabilities, Me } from '../shared/types'
import { pickOrg, readSavedOrg, saveOrg, SessionContext } from './session'

export function SessionProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null)
  const [org, setOrg] = useState<string | null>(null)
  const [caps, setCaps] = useState<Capabilities | null>(null)
  const [loading, setLoading] = useState(true)

  const refresh = useCallback(async () => {
    setLoading(true)
    try {
      const m = await api.get<Me>('/api/v1/me')
      const slug = pickOrg(m, readSavedOrg())
      const c = slug ? await api.get<Capabilities>(orgUrl(slug, '/capabilities')) : null
      setMe(m)
      setOrg(slug)
      setCaps(c)
    } catch (e) {
      // 401 — штатное «не вошёл», остальное стоит увидеть в консоли
      if (!(e instanceof ApiError && e.status === 401)) console.error(e)
      setMe(null)
      setOrg(null)
      setCaps(null)
    } finally {
      setLoading(false)
    }
  }, [])

  const switchOrg = useCallback(
    async (slug: string) => {
      if (slug === org || !me?.organizations.some((o) => o.slug === slug)) return
      // Сначала разрешения новой организации, потом смена org одним рендером: иначе экраны на миг
      // получили бы новую организацию со старым меню и разрешениями.
      const c = await api.get<Capabilities>(orgUrl(slug, '/capabilities'))
      saveOrg(slug)
      setOrg(slug)
      setCaps(c)
    },
    [me, org],
  )

  const logout = useCallback(async () => {
    // локальную сессию сбрасываем, даже если сервер недоступен
    await api.post('/api/v1/auth/logout').catch(() => undefined)
    setMe(null)
    setOrg(null)
    setCaps(null)
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const membership = me?.organizations.find((o) => o.slug === org) ?? null

  return (
    <SessionContext.Provider value={{ me, org, membership, caps, loading, refresh, switchOrg, logout }}>
      {children}
    </SessionContext.Provider>
  )
}
