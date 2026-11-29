/**
 * Чистая логика доступа экрана 17: перевод назначений API в блоки редактора и обратно, какие роли
 * можно назначать, подписи области и предпросмотр возможностей. Без React и запросов — чтобы правила
 * проверялись юнит-тестами.
 *
 * Всё здесь — только отражение для интерфейса (ADR-0007): что реально разрешено, сервер проверяет
 * заново при каждом изменении.
 */
import type { Abilities, Assignment, AuditEntry, Block, CapabilityLine, Catalog, RoleInfo } from './types'

export const STATUS_TITLE: Record<string, string> = { active: 'Активен', disabled: 'Заблокирован' }
export const INV_STATUS: Record<string, string> = {
  pending: 'Ожидает',
  accepted: 'Принято',
  revoked: 'Отозвано',
  expired: 'Истекло',
}
export const AUDIT_TITLES: Record<string, string> = {
  assignments_changed: 'изменён доступ',
  member_disabled: 'заблокирован',
  member_enabled: 'разблокирован',
  invitation_accepted: 'принято приглашение',
}

/**
 * Назначение API → блок редактора. Для области «станки» участок подбирается тот, в котором лежат
 * все отмеченные станки, — так в редакторе видны флажки именно этого участка.
 */
export function toBlock(a: Assignment, cat: Catalog): Block {
  if (a.scope_type === 'organization') return { role: a.role, area: 'org', machines: [] }
  if (a.scope_type === 'area') {
    const area = cat.areas.find((x) => x.slug === a.scope_ids[0])
    return { role: a.role, area: a.scope_ids[0], machines: area?.machines ?? [] }
  }
  const area = cat.areas.find((x) => a.scope_ids.every((id) => x.machines.includes(id))) ?? cat.areas[0]
  return { role: a.role, area: area?.slug ?? 'org', machines: [...a.scope_ids] }
}

/**
 * Отмечены ровно станки участка. Сравниваются сами станки, а не их число: у назначения на станки из
 * разных участков (`TPA-01` + `ASM-01`) число может совпасть с участком, и тогда сохранение молча
 * выдало бы весь участок.
 */
function coversArea(machines: string[], areaMachines: string[]): boolean {
  return machines.length === areaMachines.length && areaMachines.every((x) => machines.includes(x))
}

/**
 * Блок редактора → назначение API. Если отмечены все станки участка, сохраняется область «участок»:
 * тогда новые станки участка попадут в доступ автоматически. Список станков сортируется, чтобы
 * сравнение «есть ли изменения» не зависело от порядка кликов.
 */
export function toAssignment(b: Block, cat: Catalog, roles: RoleInfo[]): Assignment {
  const info = roles.find((r) => r.role === b.role)
  if (info?.org_only || b.area === 'org') return { role: b.role, scope_type: 'organization', scope_ids: [] }
  const area = cat.areas.find((x) => x.slug === b.area)
  if (area && coversArea(b.machines, area.machines)) return { role: b.role, scope_type: 'area', scope_ids: [area.slug] }
  return { role: b.role, scope_type: 'machine', scope_ids: [...b.machines].sort() }
}

/** Блоки редактора → тело `assignments` для `PUT /members/{id}/assignments` и `POST /invitations`. */
export const toPayload = (blocks: Block[], cat: Catalog, roles: RoleInfo[]): Assignment[] =>
  blocks.map((b) => toAssignment(b, cat, roles))

/**
 * Есть ли несохранённые изменения. Сравнивается нормализованный вид назначений (`toAssignment`),
 * а не блоки: переключение туда-обратно не даёт ложного «изменено».
 */
export const blocksChanged = (blocks: Block[], initial: Block[], cat: Catalog, roles: RoleInfo[]): boolean =>
  JSON.stringify(toPayload(blocks, cat, roles)) !== JSON.stringify(toPayload(initial, cat, roles))

/** Роли, которые текущий пользователь может назначать, по уровням из `abilities` сервера. */
export function assignable(roles: RoleInfo[], ab: Abilities): Set<string> {
  return new Set(
    roles
      .filter(
        (r) =>
          (r.level === 'basic' && ab.assign_basic) ||
          (r.level === 'privileged' && ab.assign_privileged) ||
          (r.level === 'owner' && ab.manage_ownership),
      )
      .map((r) => r.role),
  )
}

/** Уже назначенные роли, которые текущий пользователь менять не вправе: в редакторе они заблокированы. */
export const lockedRolesOf = (assignments: Assignment[], canAssign: Set<string>): Set<string> =>
  new Set(assignments.map((a) => a.role).filter((r) => !canAssign.has(r)))

/** Одна роль — один блок: роли, которые ещё можно добавить новым блоком. */
export const freeRoles = (roles: RoleInfo[], canAssign: Set<string>, used: Set<string>): RoleInfo[] =>
  roles.filter((r) => canAssign.has(r.role) && !used.has(r.role))

/** Варианты в выпадающем списке роли блока: его текущая роль и все ещё свободные назначаемые. */
export const roleOptions = (roles: RoleInfo[], current: string, canAssign: Set<string>, used: Set<string>) =>
  roles.filter((r) => r.role === current || (canAssign.has(r.role) && !used.has(r.role)))

/** Новый блок: роль на первом участке целиком (или на всю компанию, если роль только на организацию). */
export function newBlock(role: RoleInfo, cat: Catalog): Block {
  const firstArea = cat.areas[0]
  return role.org_only || !firstArea
    ? { role: role.role, area: 'org', machines: [] }
    : { role: role.role, area: firstArea.slug, machines: [...firstArea.machines] }
}

/** Начальный блок приглашения: оператор на первом станке первого участка. */
export function defaultInviteBlock(cat: Catalog): Block {
  const area = cat.areas[0]
  // у нового участка станков может ещё не быть — тогда пустой список, а не [undefined] в теле запроса
  return { role: 'operator', area: area?.slug ?? 'org', machines: area?.machines.slice(0, 1) ?? [] }
}

/** Смена участка в блоке: по умолчанию отмечены все станки нового участка. */
export function pickArea(cat: Catalog, slug: string): Pick<Block, 'area' | 'machines'> {
  const picked = cat.areas.find((x) => x.slug === slug)
  return { area: slug, machines: picked ? [...picked.machines] : [] }
}

/** Флажок станка: добавить в конец или убрать из отмеченных. */
export const toggleMachine = (machines: string[], machine: string, checked: boolean): string[] =>
  checked ? [...machines, machine] : machines.filter((x) => x !== machine)

/** Колонка «Область доступа»: одна строка на участника. */
export function scopeSummary(assignments: Assignment[]): string {
  // как в макете: для производственных ролей — их область, для владельца/админа — их собственная подпись
  const prod = assignments.filter((a) => a.role !== 'owner' && a.role !== 'admin')
  const list = prod.length ? prod : assignments
  return Array.from(new Set(list.map((a) => a.scope_text))).join('; ')
}

/** Область блока в родительном падеже для предпросмотра: «всей компании», «участка …» или список станков. */
export function scopeLabelOf(b: Block, cat: Catalog, info?: RoleInfo): string {
  if (info?.org_only || b.area === 'org') return 'всей компании'
  const area = cat.areas.find((x) => x.slug === b.area)
  if (area && coversArea(b.machines, area.machines)) return `участка «${area.title}»`
  return b.machines.join(', ') || '—'
}

/**
 * Предпросмотр «что сможет участник» по разрешениям роли из матрицы сервера.
 * Только подсказка для того, кто назначает: настоящая проверка — на сервере.
 */
export function capabilityLines(roleInfo: RoleInfo | undefined, scopeLabel: string): CapabilityLine[] {
  if (!roleInfo) return []
  const p = new Set(roleInfo.permissions)
  const out: CapabilityLine[] = []
  if (p.has('production.read')) out.push({ ok: true, text: `Просмотр смен ${scopeLabel}` })
  else out.push({ ok: false, text: 'Производственные данные: нет доступа' })
  if (p.has('notes.create')) out.push({ ok: true, text: 'Добавление наблюдений' })
  if (p.has('decisions.confirm')) out.push({ ok: true, text: 'Решения мастера: подтверждение причин' })
  else if (p.has('evidence.read')) out.push({ ok: true, text: 'Решения мастера: просмотр' })
  if (p.has('ai.ask')) out.push({ ok: true, text: 'Запрос анализа ИИ' })
  if (p.has('sources.import')) out.push({ ok: true, text: 'Импорт данных станков' })
  if (p.has('runs.control_own')) out.push({ ok: true, text: 'Запуск эмулятора' })
  if (p.has('org.members.invite')) out.push({ ok: true, text: 'Приглашение участников, базовые роли' })
  if (p.has('org.roles.privileged'))
    out.push({ ok: true, text: 'Назначение мастеров, руководителей и администраторов' })
  return out
}

/** Название роли из матрицы сервера; неизвестная роль показывается своим кодом. */
export const roleTitle = (roles: RoleInfo[], r: string): string => roles.find((x) => x.role === r)?.title ?? r

/**
 * Хвост записи журнала «изменён доступ»: новые назначения одной строкой. `null` — запись другого вида
 * или снимок не список (тогда хвост не показывается).
 */
export function auditAfterText(h: AuditEntry, roles: RoleInfo[]): string | null {
  if (h.action !== 'assignments_changed' || !Array.isArray(h.after)) return null
  return (h.after as Assignment[])
    .map(
      (a) =>
        `${roleTitle(roles, a.role)}: ${a.scope_type === 'organization' ? 'вся компания' : a.scope_ids.join(', ')}`,
    )
    .join('; ')
}
