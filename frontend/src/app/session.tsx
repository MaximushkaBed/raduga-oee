import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import { api, ApiError, orgUrl } from '../shared/api'
import type { Capabilities, Me } from '../shared/types'

interface SessionState {
  me: Me | null
  org: string | null
  caps: Capabilities | null
  loading: boolean
  refresh: () => Promise<void>
  logout: () => Promise<void>
}

const Ctx = createContext<SessionState | null>(null)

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
      if (!(e instanceof ApiError && e.status === 401)) console.error(e)
      setMe(null)
      setCaps(null)
    } finally {
      setLoading(false)
    }
  }, [])

  const logout = useCallback(async () => {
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

export function useSession() {
  const v = useContext(Ctx)
  if (!v) throw new Error('SessionProvider missing')
  return v
}

/** Источник из адреса, иначе первый доступный (учебный набор). */
export function useSourceParam(search: URLSearchParams): string {
  const { caps } = useSession()
  return search.get('source') ?? caps?.sources[0]?.slug ?? 'training-01'
}
