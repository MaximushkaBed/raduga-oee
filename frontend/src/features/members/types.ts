/**
 * Типы экрана 17 «Участники и доступ»: ответы `GET /members`, `GET /invitations`, `GET /members/{id}/audit`
 * и локальное представление назначения в редакторе (`Block`). Общие для приложения типы — в `shared/types.ts`;
 * здесь только то, что нужно этому экрану.
 */

/** Назначение в формате API; `role_title` и `scope_text` — готовые подписи от сервера. */
export interface Assignment {
  role: string
  scope_type: 'organization' | 'area' | 'machine'
  scope_ids: string[]
  role_title?: string
  scope_text?: string
}

export interface Member {
  id: string
  user: { username: string; display_name: string; email: string | null }
  status: 'active' | 'disabled'
  revision: number
  is_self: boolean
  assignments: Assignment[]
}

export interface RoleInfo {
  role: string
  title: string
  level: 'owner' | 'privileged' | 'basic'
  org_only: boolean
  permissions: string[]
}

/** Ответ `GET /members`; `abilities` — что текущий пользователь может делать с доступом других. */
export interface MembersData {
  organization: { slug: string; title: string }
  members: Member[]
  catalog: { areas: { slug: string; title: string; machines: string[] }[]; machines: string[] }
  roles: RoleInfo[]
  abilities: {
    assign_basic: boolean
    assign_privileged: boolean
    manage_ownership: boolean
    disable: boolean
    invite: boolean
  }
}

export type Catalog = MembersData['catalog']
export type Abilities = MembersData['abilities']

export interface InvitationRow {
  id: string
  label: string | null
  status: 'pending' | 'accepted' | 'revoked' | 'expired'
  assignments: Assignment[]
  created_by: string
  created_at: string
  expires_at: string
  accepted_by: string | null
}

/** Запись журнала доступа `GET /members/{id}/audit`; `before`/`after` — снимки, форма зависит от `action`. */
export interface AuditEntry {
  action: string
  actor: string | null
  created_at: string
  before: unknown
  after: unknown
}

/** Блок редактора: роль + «вся компания» или участок с отмеченными станками. */
export interface Block {
  role: string
  area: string // 'org' или slug участка
  machines: string[]
}

/** Строка предпросмотра возможностей роли: `ok` — есть доступ (✓), иначе — нет (✕). */
export interface CapabilityLine {
  ok: boolean
  text: string
}
