/**
 * Правила сессии: выбор организации при входе, запоминание выбора, источник из адреса.
 * Сохранённая организация — только удобство: она берётся, лишь если пользователь всё ещё в ней состоит.
 */
import { renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ORG_STORAGE_KEY,
  pickOrg,
  readSavedOrg,
  saveOrg,
  SessionContext,
  type SessionState,
  useSession,
  useSourceParam,
} from './session'
import { makeCaps, makeMe } from '../test/test-utils'

const twoOrgs = makeMe({
  organizations: [
    { slug: 'demo', title: 'ТОО «Радуга»', assignments: [] },
    { slug: 'second', title: 'ТОО «Вторая»', assignments: [] },
  ],
})

describe('pickOrg', () => {
  it('сохранённая организация, в которой пользователь состоит, — она', () => {
    expect(pickOrg(twoOrgs, 'second')).toBe('second')
  })

  it('без сохранённой — первая из /me', () => {
    expect(pickOrg(twoOrgs, null)).toBe('demo')
  })

  it('сохранённая организация не из списка (членство снято, чужой slug) — первая', () => {
    expect(pickOrg(twoOrgs, 'foreign')).toBe('demo')
  })

  it('пользователь ни в одной организации — null', () => {
    expect(pickOrg(makeMe({ organizations: [] }), 'demo')).toBeNull()
    expect(pickOrg(makeMe({ organizations: [] }), null)).toBeNull()
  })
})

describe('readSavedOrg / saveOrg', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('запоминает выбор в localStorage под общим ключом', () => {
    expect(readSavedOrg()).toBeNull()
    saveOrg('second')
    expect(localStorage.getItem(ORG_STORAGE_KEY)).toBe('second')
    expect(readSavedOrg()).toBe('second')
  })

  it('недоступное хранилище (приватный режим) не ломает вход: чтение — null, запись молча пропускается', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError')
    })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('quota', 'QuotaExceededError')
    })
    expect(readSavedOrg()).toBeNull()
    expect(() => saveOrg('second')).not.toThrow()
  })
})

function withSession(state: Partial<SessionState>) {
  const value: SessionState = {
    me: makeMe(),
    org: 'demo',
    membership: null,
    caps: makeCaps(),
    loading: false,
    refresh: async () => {},
    switchOrg: async () => {},
    logout: async () => {},
    ...state,
  }
  return ({ children }: { children: ReactNode }) => (
    <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
  )
}

describe('useSession', () => {
  it('вне SessionProvider — понятная ошибка разработчика', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(() => renderHook(() => useSession())).toThrow('useSession вызван вне SessionProvider')
  })
})

describe('useSourceParam', () => {
  it('источник из ?source= важнее источников организации', () => {
    const { result } = renderHook(() => useSourceParam(new URLSearchParams('source=stream-01')), {
      wrapper: withSession({}),
    })
    expect(result.current).toBe('stream-01')
  })

  it('без параметра — первый источник из capabilities', () => {
    const caps = makeCaps(['production.read'], { sources: [{ slug: 'plant-a', title: 'Цех А', kind: 'import' }] })
    const { result } = renderHook(() => useSourceParam(new URLSearchParams()), { wrapper: withSession({ caps }) })
    expect(result.current).toBe('plant-a')
  })

  it('разрешения ещё не загружены — учебный набор', () => {
    const { result } = renderHook(() => useSourceParam(new URLSearchParams()), { wrapper: withSession({ caps: null }) })
    expect(result.current).toBe('training-01')
  })
})
