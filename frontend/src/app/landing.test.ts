import { describe, expect, it } from 'vitest'
import { ROLE_START, startPath } from './landing'

const caps = (roles: string[], permissions: string[]) => ({
  roles,
  permissions: Object.fromEntries(permissions.map((p) => [p, { any: true, machines: ['TPA-01'] }])),
})

describe('startPath: стартовый экран по роли', () => {
  it('каждая роль таблицы ТЗ ведёт на свой экран, если есть нужное право', () => {
    for (const s of ROLE_START) expect(startPath(caps([s.role], [s.needs]))).toBe(s.path)
  })

  it('несколько ролей: производственная важнее администрирования (владелец + мастер → очередь)', () => {
    expect(startPath(caps(['owner', 'master'], ['org.members.read', 'decisions.confirm']))).toBe(
      '/events?status=pending',
    )
  })

  it('роль без нужного права не уводит на экран, который ответит 404, — выбор по разрешениям', () => {
    expect(startPath(caps(['analyst'], ['production.read']))).toBe('/overview')
  })

  it('право только на части станков (`any: false`) не считается', () => {
    expect(
      startPath({ roles: ['manager'], permissions: { 'production.read': { any: false, machines: [] } } }),
    ).toBeNull()
  })

  it('без ролей и прав или без разрешений вовсе — null (пустое состояние «Нет доступных разделов»)', () => {
    expect(startPath(caps([], []))).toBeNull()
    expect(startPath(null)).toBeNull()
  })
})
