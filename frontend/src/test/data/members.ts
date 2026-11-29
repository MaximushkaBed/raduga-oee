/**
 * Тестовые данные экрана 17 «Участники и доступ» в форме ответов `GET /members`, `GET /invitations`,
 * `GET /members/{id}/audit`. Люди и роли — вымышленные примеры из `spec/docs/screens_and_copy.md`;
 * разрешения ролей — из `spec/contracts/permissions.json` (только те, что читает предпросмотр).
 */
import type {
  Abilities,
  Assignment,
  AuditEntry,
  Catalog,
  InvitationRow,
  Member,
  MembersData,
  RoleInfo,
} from '../../features/members/types'
import type { Me } from '../../shared/types'
import { makeCaps } from '../test-utils'

/** Два участка: у «Пластмасс» два термопласта, у «Сборки» один пост. */
export const CATALOG: Catalog = {
  areas: [
    { slug: 'plastics', title: 'Пластмассы', machines: ['TPA-01', 'TPA-02'] },
    { slug: 'assembly', title: 'Сборка', machines: ['ASM-01'] },
  ],
  machines: ['ASM-01', 'TPA-01', 'TPA-02'],
}

/** Справочник ролей в порядке сервера (от старшей к младшей); уровни — как в `members.role_catalog`. */
export const ROLES: RoleInfo[] = [
  {
    role: 'owner',
    title: 'Владелец',
    level: 'owner',
    org_only: true,
    permissions: ['org.members.invite', 'org.roles.basic', 'org.roles.privileged', 'sources.import'],
  },
  {
    role: 'admin',
    title: 'Администратор',
    level: 'privileged',
    org_only: true,
    permissions: ['org.members.invite', 'org.roles.basic', 'sources.import'],
  },
  {
    role: 'manager',
    title: 'Руководитель',
    level: 'privileged',
    org_only: false,
    permissions: ['ai.ask', 'evidence.read', 'production.read', 'runs.control_own'],
  },
  {
    role: 'master',
    title: 'Мастер',
    level: 'privileged',
    org_only: false,
    permissions: [
      'ai.ask',
      'decisions.confirm',
      'evidence.read',
      'notes.create',
      'production.read',
      'runs.control_own',
      'sources.import',
    ],
  },
  {
    role: 'operator',
    title: 'Оператор',
    level: 'basic',
    org_only: false,
    permissions: ['ai.ask', 'evidence.read', 'notes.create', 'production.read'],
  },
  {
    role: 'viewer',
    title: 'Наблюдатель',
    level: 'basic',
    org_only: false,
    permissions: ['ai.ask', 'evidence.read', 'production.read'],
  },
]

/** Что может владелец: всё. */
export const OWNER_ABILITIES: Abilities = {
  assign_basic: true,
  assign_privileged: true,
  manage_ownership: true,
  disable: true,
  invite: true,
}
/** Технический администратор: базовые роли, блокировка и приглашения, но не привилегированные роли. */
export const ADMIN_ABILITIES: Abilities = { ...OWNER_ABILITIES, assign_privileged: false, manage_ownership: false }
/** Только просмотр списка участников. */
export const READ_ONLY_ABILITIES: Abilities = {
  assign_basic: false,
  assign_privileged: false,
  manage_ownership: false,
  disable: false,
  invite: false,
}

const titleOf = (role: string) => ROLES.find((r) => r.role === role)?.title ?? role

/** Назначение с подписями, как их готовит сервер (`role_title`, `scope_text`). */
export function assignment(
  role: string,
  scope_type: Assignment['scope_type'] = 'organization',
  scope_ids: string[] = [],
) {
  const scope_text =
    scope_type === 'organization'
      ? role === 'admin'
        ? 'Настройки организации'
        : 'Вся компания'
      : scope_type === 'area'
        ? scope_ids.map((id) => CATALOG.areas.find((a) => a.slug === id)?.title ?? id).join(', ')
        : scope_ids.join(', ')
  return { role, role_title: titleOf(role), scope_type, scope_ids, scope_text } satisfies Assignment
}

export function makeMember(overrides: Partial<Member> = {}): Member {
  return {
    id: 'm-operator',
    user: { username: 'sokolov', display_name: 'Дмитрий Соколов', email: null },
    status: 'active',
    revision: 3,
    is_self: false,
    assignments: [assignment('operator', 'machine', ['TPA-01'])],
    ...overrides,
  }
}

/** Владелец, он же мастер «Пластмасс»: у ролей одного человека разные области. */
export const OWNER_MEMBER = makeMember({
  id: 'm-owner',
  user: { username: 'volkov', display_name: 'Сергей Волков', email: 'volkov@example.kz' },
  revision: 7,
  assignments: [assignment('owner'), assignment('master', 'area', ['plastics'])],
})
export const MANAGER_MEMBER = makeMember({
  id: 'm-manager',
  user: { username: 'morozova', display_name: 'Анна Морозова', email: null },
  revision: 2,
  assignments: [assignment('manager')],
})
export const OPERATOR_MEMBER = makeMember()
export const ADMIN_MEMBER = makeMember({
  id: 'm-admin',
  user: { username: 'petrov', display_name: 'Алексей Петров', email: null },
  revision: 1,
  assignments: [assignment('admin')],
})

/** Ответ `GET /members`: по умолчанию его смотрит владелец (`is_self` у Сергея Волкова). */
export function makeMembersData(overrides: Partial<MembersData> = {}): MembersData {
  return {
    organization: { slug: 'demo', title: 'ТОО «Радуга»' },
    members: [{ ...OWNER_MEMBER, is_self: true }, MANAGER_MEMBER, OPERATOR_MEMBER, ADMIN_MEMBER],
    catalog: CATALOG,
    roles: ROLES,
    abilities: OWNER_ABILITIES,
    ...overrides,
  }
}

/** Тот же список, каким его видит технический администратор (он сам — Алексей Петров). */
export function adminView(overrides: Partial<MembersData> = {}): MembersData {
  return makeMembersData({
    members: [OWNER_MEMBER, MANAGER_MEMBER, OPERATOR_MEMBER, { ...ADMIN_MEMBER, is_self: true }],
    abilities: ADMIN_ABILITIES,
    ...overrides,
  })
}

/** Список с заменённым участником (после сохранения сервер отдаёт весь список заново). */
export function withMember(d: MembersData, m: Member): MembersData {
  return { ...d, members: d.members.map((x) => (x.id === m.id ? m : x)) }
}

export function makeInvitation(overrides: Partial<InvitationRow> = {}): InvitationRow {
  return {
    id: 'inv-1',
    label: 'Оператор ночной смены',
    status: 'pending',
    assignments: [assignment('operator', 'machine', ['TPA-02'])],
    created_by: 'Сергей Волков',
    created_at: '2026-11-28T09:00:00+05:00',
    expires_at: '2026-12-05T09:00:00+05:00',
    accepted_by: null,
    ...overrides,
  }
}

export function auditEntry(overrides: Partial<AuditEntry> = {}): AuditEntry {
  return {
    action: 'assignments_changed',
    actor: 'Сергей Волков',
    created_at: '2026-11-28T10:15:00+05:00',
    before: [{ role: 'viewer', scope_type: 'organization', scope_ids: [] }],
    after: [{ role: 'operator', scope_type: 'machine', scope_ids: ['TPA-01'] }],
    ...overrides,
  }
}

/** `/me` владельца: в шапке экрана — его имя и роли. */
export function ownerMe(): Me {
  return {
    user: { username: 'volkov', display_name: 'Сергей Волков' },
    organizations: [
      {
        slug: 'demo',
        title: 'ТОО «Радуга»',
        assignments: [
          { role: 'owner', role_title: 'Владелец', scope_type: 'organization', scope_ids: [] },
          { role: 'master', role_title: 'Мастер', scope_type: 'area', scope_ids: ['plastics'] },
        ],
      },
    ],
  }
}

/** Разрешения для экрана 17: пункт «Настройки» в меню виден по `org.members.read`. */
export const membersCaps = () => makeCaps(['org.members.read'], { roles: ['owner', 'master'] })
