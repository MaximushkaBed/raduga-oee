/**
 * Сессия пользователя: кто вошёл (`GET /api/v1/me`), в какой организации он сейчас работает
 * и что ему в ней можно (`GET /organizations/{org}/capabilities`).
 *
 * Здесь — контекст, хуки и правила выбора организации; сам загрузчик — `SessionProvider.tsx`.
 * Они разнесены, чтобы в файле с компонентом были только компоненты (горячая перезагрузка Vite).
 *
 * Разрешения — только для отображения меню и кнопок (ADR-0007): сервер проверяет каждое действие
 * сам и отвечает 404/403, даже если кнопку показали по ошибке.
 *
 * Человек может состоять в нескольких организациях (ТЗ: «войти / выбрать компанию»). Выбранная
 * запоминается в браузере, но это только удобство: при входе она берётся, лишь если пользователь
 * всё ещё в ней состоит, иначе — первая из `/me`. Подставить чужую организацию так нельзя — сервер
 * ответит 404 на любой её адрес.
 */
import { createContext, useContext } from 'react'
import type { Capabilities, Me } from '../shared/types'

/** Членство пользователя в одной организации: её slug, название и назначения (роль + область). */
export type Membership = Me['organizations'][number]

export interface SessionState {
  me: Me | null
  /** slug текущей организации; `null`, если пользователь ни в одной не состоит. */
  org: string | null
  /** Членство в текущей организации — роли для шапки и меню профиля. */
  membership: Membership | null
  caps: Capabilities | null
  loading: boolean
  /** Перечитать сессию — после входа или принятия приглашения. */
  refresh: () => Promise<void>
  /** Перейти в другую организацию пользователя; разрешения перечитываются для неё. */
  switchOrg: (slug: string) => Promise<void>
  logout: () => Promise<void>
}

export const SessionContext = createContext<SessionState | null>(null)

/** Ключ localStorage с последней выбранной организацией. */
export const ORG_STORAGE_KEY = 'raduga.org'

// localStorage может быть недоступен (приватный режим, запрет хранилища) — тогда просто не запоминаем
export function readSavedOrg(): string | null {
  try {
    return localStorage.getItem(ORG_STORAGE_KEY)
  } catch {
    return null
  }
}

export function saveOrg(slug: string) {
  try {
    localStorage.setItem(ORG_STORAGE_KEY, slug)
  } catch {
    /* не критично: при следующем входе откроется первая организация */
  }
}

/** Организация для старта: сохранённая, если пользователь в ней ещё состоит, иначе первая. */
export function pickOrg(me: Me, saved: string | null): string | null {
  return me.organizations.find((o) => o.slug === saved)?.slug ?? me.organizations[0]?.slug ?? null
}

/** Текущая сессия; вне `SessionProvider` — ошибка разработчика. */
export function useSession() {
  const v = useContext(SessionContext)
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
