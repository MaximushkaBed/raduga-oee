/**
 * Стартовый экран после входа — по роли, как в таблице ролей `spec/docs/roles_and_permissions.md`.
 *
 * Порядок ролей ниже — приоритет, если у человека их несколько: сначала производственные (их экраны —
 * основная работа), потом администрирование, которое по ТЗ даёт производственный доступ только
 * отдельной ролью. Путь проверяется разрешением: роль без нужного права (например, область без станков)
 * не уводит на экран, который ответит 404, — тогда работает запасной выбор по разрешениям.
 * Это только навигация: доступ к данным всё равно решает сервер (ADR-0007).
 */
import type { Capabilities } from '../shared/types'

interface Start {
  role: string
  path: string
  /** Разрешение, без которого экран бесполезен. */
  needs: string
}

/** Роли, для которых экран станков — свой стартовый рабочий экран: у них он называется «Мои станки». */
export const MACHINE_OWNERS = ['operator', 'analyst']

/** Заголовок экрана станков: «Мои станки» у оператора и технолога, «Станки» у остальных ролей. */
export function machinesTitle(roles: readonly string[] | undefined): string {
  return roles?.some((role) => MACHINE_OWNERS.includes(role)) ? 'Мои станки' : 'Станки'
}

export const ROLE_START: Start[] = [
  { role: 'master', path: '/events?status=pending', needs: 'decisions.confirm' },
  { role: 'manager', path: '/overview', needs: 'production.read' },
  { role: 'operator', path: '/machines', needs: 'production.read' },
  { role: 'analyst', path: '/machines', needs: 'production.read' },
  { role: 'maintenance', path: '/events', needs: 'production.read' },
  // ТЗ: `/shifts?tab=quality`; отдельной вкладки качества в списке смен пока нет — открываем список смен
  { role: 'quality', path: '/shifts', needs: 'production.read' },
  { role: 'viewer', path: '/shifts', needs: 'production.read' },
  // ТЗ: владелец — `/settings/organization`; страницы организации нет, ближайшая — участники
  { role: 'admin', path: '/settings/members', needs: 'org.members.read' },
  { role: 'owner', path: '/settings/members', needs: 'org.members.read' },
]

/** Запасной выбор, если роль неизвестна интерфейсу: первое подходящее разрешение. */
const BY_PERMISSION: [string, string][] = [
  ['decisions.confirm', '/events?status=pending'],
  ['production.read', '/overview'],
  ['org.members.read', '/settings/members'],
  ['sources.metadata.read', '/sources'],
]

/** Путь стартового экрана или `null`, если пользователю некуда идти (нет ролей и разрешений). */
export function startPath(caps: Pick<Capabilities, 'roles' | 'permissions'> | null): string | null {
  if (!caps) return null
  const can = (p: string) => caps.permissions[p]?.any === true
  const byRole = ROLE_START.find((s) => caps.roles.includes(s.role) && can(s.needs))
  if (byRole) return byRole.path
  return BY_PERMISSION.find(([p]) => can(p))?.[1] ?? null
}
