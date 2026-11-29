import { useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Shell } from '../app/Shell'
import { useSession } from '../app/session'
import { api, ApiError, orgUrl } from '../shared/api'
import { dateTime } from '../shared/format'
import { IconChevron, IconUser } from '../shared/icons'
import { useAsync } from '../shared/useAsync'
import { ErrorBox, Loading } from './common'

interface Assignment {
  role: string
  scope_type: 'organization' | 'area' | 'machine'
  scope_ids: string[]
  role_title?: string
  scope_text?: string
}

interface Member {
  id: string
  user: { username: string; display_name: string; email: string | null }
  status: 'active' | 'disabled'
  revision: number
  is_self: boolean
  assignments: Assignment[]
}

interface RoleInfo {
  role: string
  title: string
  level: 'owner' | 'privileged' | 'basic'
  org_only: boolean
  permissions: string[]
}

interface MembersData {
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

interface InvitationRow {
  id: string
  label: string | null
  status: 'pending' | 'accepted' | 'revoked' | 'expired'
  assignments: Assignment[]
  created_by: string
  created_at: string
  expires_at: string
  accepted_by: string | null
}

/** Блок редактора: роль + «вся компания» или участок с отмеченными станками. */
interface Block {
  role: string
  area: string // 'org' или slug участка
  machines: string[]
}

type Catalog = MembersData['catalog']

function toBlock(a: Assignment, cat: Catalog): Block {
  if (a.scope_type === 'organization') return { role: a.role, area: 'org', machines: [] }
  if (a.scope_type === 'area') {
    const area = cat.areas.find((x) => x.slug === a.scope_ids[0])
    return { role: a.role, area: a.scope_ids[0], machines: area?.machines ?? [] }
  }
  const area = cat.areas.find((x) => a.scope_ids.every((id) => x.machines.includes(id))) ?? cat.areas[0]
  return { role: a.role, area: area?.slug ?? 'org', machines: [...a.scope_ids] }
}

function toAssignment(b: Block, cat: Catalog, roles: RoleInfo[]): Assignment {
  const info = roles.find((r) => r.role === b.role)
  if (info?.org_only || b.area === 'org') return { role: b.role, scope_type: 'organization', scope_ids: [] }
  const area = cat.areas.find((x) => x.slug === b.area)
  if (area && b.machines.length === area.machines.length)
    return { role: b.role, scope_type: 'area', scope_ids: [area.slug] }
  return { role: b.role, scope_type: 'machine', scope_ids: [...b.machines].sort() }
}

const STATUS_TITLE: Record<string, string> = { active: 'Активен', disabled: 'Заблокирован' }
const INV_STATUS: Record<string, string> = {
  pending: 'Ожидает',
  accepted: 'Принято',
  revoked: 'Отозвано',
  expired: 'Истекло',
}

function assignable(roles: RoleInfo[], ab: MembersData['abilities']) {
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

/** /settings/members — экран 17. */
export function MembersPage() {
  const { org, me } = useSession()
  const [search, setSearch] = useSearchParams()
  const tab = search.get('tab') ?? 'members'
  const members = useAsync(() => api.get<MembersData>(orgUrl(org!, '/members')), [org])
  const invitations = useAsync(() => api.get<{ data: InvitationRow[] }>(orgUrl(org!, '/invitations')), [org])
  const selectedId = search.get('member')
  const inviting = search.get('invite') === '1'

  const setParam = (k: string, v: string | null) => {
    const next = new URLSearchParams(search)
    if (v === null) next.delete(k)
    else next.set(k, v)
    if (k === 'member' && v) next.delete('invite')
    if (k === 'invite' && v) next.delete('member')
    setSearch(next, { replace: true })
  }

  const crumbs = ['Настройки', tab === 'org' ? 'Организация' : 'Участники']
  if (members.error)
    return (
      <Shell crumbs={crumbs}>
        <ErrorBox error={members.error} />
      </Shell>
    )
  if (!members.data)
    return (
      <Shell crumbs={crumbs}>
        <Loading />
      </Shell>
    )
  const d = members.data
  const selected = d.members.find((x) => x.id === selectedId) ?? null
  const myRoles = me?.organizations[0]?.assignments.map((a) => a.role_title) ?? []

  return (
    <Shell crumbs={crumbs}>
      <div className={`members-layout${selected || inviting ? ' with-panel' : ''}`}>
        <div>
          <div className="page-head">
            <div>
              <h1>Участники и доступ</h1>
              <div className="subtitle">
                {d.organization.title} · <b className="ink">{me?.user.display_name}</b> ·{' '}
                {Array.from(new Set(myRoles)).join(' · ')}
              </div>
            </div>
          </div>
          <div className="tabs" role="tablist">
            <button
              role="tab"
              aria-selected={tab === 'org'}
              className={tab === 'org' ? 'tab active' : 'tab'}
              onClick={() => setParam('tab', 'org')}
            >
              Организация
            </button>
            <button
              role="tab"
              aria-selected={tab !== 'org'}
              className={tab !== 'org' ? 'tab active' : 'tab'}
              onClick={() => setParam('tab', null)}
            >
              Участники
            </button>
            <span
              className="tab disabled"
              title="Подключения ChatGPT/MCP появятся на следующем этапе"
              aria-disabled="true"
            >
              Подключения <span className="soon">скоро</span>
            </span>
          </div>

          {tab === 'org' ? (
            <OrgTab d={d} />
          ) : (
            <>
              <p className="muted">Управляйте участниками, их ролями и доступом к данным производства.</p>
              {d.abilities.invite && (
                <button className="btn btn-primary" onClick={() => setParam('invite', '1')}>
                  + Пригласить участника
                </button>
              )}
              <table className="table clickable members-table">
                <thead>
                  <tr>
                    <th>Участник</th>
                    <th>Роли</th>
                    <th>Область доступа</th>
                    <th>Статус</th>
                    <th aria-label="Открыть" />
                  </tr>
                </thead>
                <tbody>
                  {d.members.map((x) => (
                    <tr
                      key={x.id}
                      className={x.id === selectedId ? 'row-selected' : ''}
                      onClick={() => setParam('member', x.id)}
                    >
                      <td>
                        <b>{x.user.display_name}</b>
                        {x.is_self && <span className="muted small"> (вы)</span>}
                      </td>
                      <td>{x.assignments.map((a) => a.role_title).join(', ')}</td>
                      <td>{scopeSummary(x.assignments)}</td>
                      <td>
                        <span className={`pill-status ${x.status}`}>
                          <i /> {STATUS_TITLE[x.status]}
                        </span>
                      </td>
                      <td className="chev">
                        <IconChevron />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <Invitations
                rows={invitations.data?.data ?? []}
                canInvite={d.abilities.invite}
                org={org!}
                onChanged={() => invitations.reload(true)}
              />
            </>
          )}
        </div>

        {selected && (
          <MemberEditor
            key={`${selected.id}-${selected.revision}`}
            m={selected}
            d={d}
            org={org!}
            onClose={() => setParam('member', null)}
            onSaved={(next) => members.setData(next)}
          />
        )}
        {inviting && !selected && (
          <InviteEditor
            d={d}
            org={org!}
            onClose={() => setParam('invite', null)}
            onCreated={() => invitations.reload(true)}
          />
        )}
      </div>
    </Shell>
  )
}

function scopeSummary(as: Assignment[]) {
  // как в макете: для производственных ролей — их область, для владельца/админа — их собственная подпись
  const prod = as.filter((a) => a.role !== 'owner' && a.role !== 'admin')
  const list = prod.length ? prod : as
  return Array.from(new Set(list.map((a) => a.scope_text))).join('; ')
}

function OrgTab({ d }: { d: MembersData }) {
  return (
    <section className="panel">
      <h2>{d.organization.title}</h2>
      <p className="muted small">
        Каталог участков и станков, к которым привязываются области доступа. Изменение каталога — следующий этап.
      </p>
      <table className="table compact">
        <thead>
          <tr>
            <th>Участок</th>
            <th>Станки</th>
          </tr>
        </thead>
        <tbody>
          {d.catalog.areas.map((a) => (
            <tr key={a.slug}>
              <td>{a.title}</td>
              <td>{a.machines.join(', ')}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  )
}

function capabilityLines(roleInfo: RoleInfo | undefined, scopeLabel: string): { ok: boolean; text: string }[] {
  if (!roleInfo) return []
  const p = new Set(roleInfo.permissions)
  const out: { ok: boolean; text: string }[] = []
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

function scopeLabelOf(b: Block, cat: Catalog, info?: RoleInfo) {
  if (info?.org_only || b.area === 'org') return 'всей компании'
  const area = cat.areas.find((x) => x.slug === b.area)
  if (area && b.machines.length === area.machines.length) return `участка «${area.title}»`
  return b.machines.join(', ') || '—'
}

function BlocksEditor({
  blocks,
  setBlocks,
  d,
  lockedRoles,
}: {
  blocks: Block[]
  setBlocks: (b: Block[]) => void
  d: MembersData
  lockedRoles: Set<string>
}) {
  const canAssign = assignable(d.roles, d.abilities)
  const used = new Set(blocks.map((b) => b.role))
  const update = (i: number, patch: Partial<Block>) =>
    setBlocks(blocks.map((b, j) => (j === i ? { ...b, ...patch } : b)))
  const free = d.roles.filter((r) => canAssign.has(r.role) && !used.has(r.role))

  return (
    <div className="blocks">
      {blocks.map((b, i) => {
        const info = d.roles.find((r) => r.role === b.role)
        const locked = lockedRoles.has(b.role) || !canAssign.has(b.role)
        const area = d.catalog.areas.find((x) => x.slug === b.area)
        return (
          <div className="assign-block" key={i}>
            <label className="field">
              Роль
              <select value={b.role} disabled={locked} onChange={(e) => update(i, { role: e.target.value })}>
                {d.roles
                  .filter((r) => r.role === b.role || (canAssign.has(r.role) && !used.has(r.role)))
                  .map((r) => (
                    <option key={r.role} value={r.role}>
                      {r.title}
                    </option>
                  ))}
              </select>
            </label>
            {info?.org_only ? (
              <div className="muted small">Действует на всю организацию.</div>
            ) : (
              <>
                <label className="field">
                  Область доступа
                  <select
                    value={b.area}
                    disabled={locked}
                    onChange={(e) => {
                      const a = d.catalog.areas.find((x) => x.slug === e.target.value)
                      update(i, { area: e.target.value, machines: a ? [...a.machines] : [] })
                    }}
                  >
                    <option value="org">Вся компания</option>
                    {d.catalog.areas.map((a) => (
                      <option key={a.slug} value={a.slug}>
                        {a.title}
                      </option>
                    ))}
                  </select>
                </label>
                {area && (
                  <fieldset className="machines" disabled={locked}>
                    <legend>Станки в области</legend>
                    {area.machines.map((mc) => (
                      <label key={mc} className="check">
                        <input
                          type="checkbox"
                          checked={b.machines.includes(mc)}
                          onChange={(e) =>
                            update(i, {
                              machines: e.target.checked ? [...b.machines, mc] : b.machines.filter((x) => x !== mc),
                            })
                          }
                        />
                        {mc}
                      </label>
                    ))}
                  </fieldset>
                )}
              </>
            )}
            <div className="caps">
              <div className="muted small">Возможности (предпросмотр)</div>
              <ul>
                {capabilityLines(info, scopeLabelOf(b, d.catalog, info)).map((l) => (
                  <li key={l.text} className={l.ok ? 'ok' : 'no'}>
                    {l.ok ? '✓' : '✕'} {l.text}
                  </li>
                ))}
              </ul>
            </div>
            {!locked && blocks.length > 1 && (
              <button className="link danger" onClick={() => setBlocks(blocks.filter((_, j) => j !== i))}>
                Убрать роль
              </button>
            )}
            {locked && <div className="muted small">Эту роль меняет только владелец.</div>}
          </div>
        )
      })}
      {free.length > 0 && (
        <button
          className="link"
          onClick={() => {
            const r = free[0]
            const a = d.catalog.areas[0]
            setBlocks([
              ...blocks,
              r.org_only || !a
                ? { role: r.role, area: 'org', machines: [] }
                : { role: r.role, area: a.slug, machines: [...a.machines] },
            ])
          }}
        >
          + Добавить роль с отдельной областью
        </button>
      )}
    </div>
  )
}

function MemberEditor({
  m,
  d,
  org,
  onClose,
  onSaved,
}: {
  m: Member
  d: MembersData
  org: string
  onClose: () => void
  onSaved: (d: MembersData) => void
}) {
  const initial = useMemo(() => m.assignments.map((a) => toBlock(a, d.catalog)), [m, d.catalog])
  const [blocks, setBlocks] = useState<Block[]>(initial)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [savedNote, setSavedNote] = useState(false)
  const [history, setHistory] = useState<
    { action: string; actor: string | null; created_at: string; before: unknown; after: unknown }[] | null
  >(null)
  const canAssign = assignable(d.roles, d.abilities)
  const lockedRoles = new Set(m.assignments.map((a) => a.role).filter((r) => !canAssign.has(r)))
  const toPayload = (bs: Block[]) => bs.map((b) => toAssignment(b, d.catalog, d.roles))
  const dirty = JSON.stringify(toPayload(blocks)) !== JSON.stringify(toPayload(initial))
  const readOnly = !d.abilities.assign_basic

  useEffect(() => setSavedNote(false), [blocks])

  async function save() {
    setSaving(true)
    setError(null)
    try {
      const next = await api.put<MembersData>(orgUrl(org, `/members/${m.id}/assignments`), {
        assignments: toPayload(blocks),
        expected_revision: m.revision,
      })
      setSavedNote(true)
      onSaved(next)
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Не удалось сохранить доступ.')
    } finally {
      setSaving(false)
    }
  }

  async function toggleStatus() {
    setSaving(true)
    setError(null)
    try {
      onSaved(
        await api.post<MembersData>(orgUrl(org, `/members/${m.id}/${m.status === 'active' ? 'disable' : 'enable'}`)),
      )
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Не удалось изменить статус.')
    } finally {
      setSaving(false)
    }
  }

  async function loadHistory() {
    const r = await api.get<{
      data: { action: string; actor: string | null; created_at: string; before: unknown; after: unknown }[]
    }>(orgUrl(org, `/members/${m.id}/audit`))
    setHistory(r.data)
  }

  return (
    <aside className="side-panel" aria-label="Доступ участника">
      <div className="side-head">
        <h2>Доступ участника</h2>
        <button className="btn btn-ghost icon-btn" onClick={onClose} aria-label="Закрыть">
          ✕
        </button>
      </div>
      <label className="field">
        Участник
        <div className="readonly">
          <IconUser width={18} height={18} /> {m.user.display_name}{' '}
          <span className="muted small">· {m.user.username}</span>
        </div>
      </label>
      {m.status === 'disabled' && (
        <div className="alert alert-warn small">Участник заблокирован: данные организации ему недоступны.</div>
      )}
      {readOnly ? (
        <ul className="ro-list">
          {m.assignments.map((a) => (
            <li key={a.role}>
              <b>{a.role_title}</b> · {a.scope_text}
            </li>
          ))}
        </ul>
      ) : (
        <BlocksEditor blocks={blocks} setBlocks={setBlocks} d={d} lockedRoles={lockedRoles} />
      )}

      <details
        className="history"
        onToggle={(e) => (e.currentTarget as HTMLDetailsElement).open && !history && void loadHistory()}
      >
        <summary>История изменений доступа</summary>
        {history === null ? (
          <div className="muted small">Загрузка…</div>
        ) : history.length === 0 ? (
          <div className="muted small">Изменений пока не было.</div>
        ) : (
          <ol>
            {history.map((h, i) => (
              <li key={i} className="small">
                {dateTime(h.created_at)} · {AUDIT_TITLES[h.action] ?? h.action}
                {h.actor && ` · ${h.actor}`}
                {h.action === 'assignments_changed' && Array.isArray(h.after) && (
                  <span className="muted">
                    {' '}
                    →{' '}
                    {(h.after as Assignment[])
                      .map(
                        (a) =>
                          `${roleTitle(d, a.role)}: ${a.scope_type === 'organization' ? 'вся компания' : a.scope_ids.join(', ')}`,
                      )
                      .join('; ')}
                  </span>
                )}
              </li>
            ))}
          </ol>
        )}
      </details>

      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}
      {!readOnly && (
        <div className="actions">
          <button className="btn btn-primary" onClick={save} disabled={!dirty || saving}>
            {saving ? 'Сохранение…' : 'Сохранить доступ'}
          </button>
          <button
            className="btn btn-ghost"
            onClick={() => {
              setBlocks(initial)
              onClose()
            }}
          >
            Отмена
          </button>
        </div>
      )}
      <div className="muted small">
        {dirty
          ? 'Изменения не сохранены'
          : savedNote
            ? 'Доступ сохранён. Участник увидит изменения при следующем запросе.'
            : ' '}
      </div>
      {d.abilities.disable && !m.is_self && (
        <button
          className={`link ${m.status === 'active' ? 'danger' : ''} block-btn`}
          onClick={toggleStatus}
          disabled={saving}
        >
          {m.status === 'active' ? 'Заблокировать участника' : 'Разблокировать участника'}
        </button>
      )}
    </aside>
  )
}

const AUDIT_TITLES: Record<string, string> = {
  assignments_changed: 'изменён доступ',
  member_disabled: 'заблокирован',
  member_enabled: 'разблокирован',
  invitation_accepted: 'принято приглашение',
}
const roleTitle = (d: MembersData, r: string) => d.roles.find((x) => x.role === r)?.title ?? r

function InviteEditor({
  d,
  org,
  onClose,
  onCreated,
}: {
  d: MembersData
  org: string
  onClose: () => void
  onCreated: () => void
}) {
  const area = d.catalog.areas[0]
  const [label, setLabel] = useState('')
  const [blocks, setBlocks] = useState<Block[]>([
    { role: 'operator', area: area?.slug ?? 'org', machines: area ? [area.machines[0]] : [] },
  ])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [link, setLink] = useState<{ url: string; expires: string } | null>(null)
  const [copy, setCopy] = useState<'idle' | 'ok' | 'fail'>('idle')

  async function create() {
    setBusy(true)
    setError(null)
    try {
      const r = await api.post<{ path: string; expires_at: string }>(orgUrl(org, '/invitations'), {
        label: label || null,
        assignments: blocks.map((b) => toAssignment(b, d.catalog, d.roles)),
      })
      setLink({ url: `${window.location.origin}${r.path}`, expires: r.expires_at })
      onCreated()
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Не удалось создать приглашение.')
    } finally {
      setBusy(false)
    }
  }

  async function copyLink() {
    if (!link) return
    try {
      await navigator.clipboard.writeText(link.url)
      setCopy('ok')
    } catch {
      setCopy('fail')
    }
  }

  return (
    <aside className="side-panel" aria-label="Приглашение участника">
      <div className="side-head">
        <h2>Пригласить участника</h2>
        <button className="btn btn-ghost icon-btn" onClick={onClose} aria-label="Закрыть">
          ✕
        </button>
      </div>
      {link ? (
        <>
          <div className="alert alert-ok">Приглашение создано.</div>
          <label className="field">
            Ссылка для сотрудника
            <input className="readonly-input" readOnly value={link.url} onFocus={(e) => e.currentTarget.select()} />
          </label>
          <div className="actions">
            <button className="btn btn-primary" onClick={copyLink}>
              Скопировать ссылку
            </button>
            <button className="btn btn-ghost" onClick={onClose}>
              Готово
            </button>
          </div>
          {copy === 'ok' && <div className="muted small">Ссылка скопирована.</div>}
          {copy === 'fail' && (
            <div className="alert alert-warn small">Браузер не дал скопировать — выделите ссылку вручную.</div>
          )}
          <p className="muted small">
            Письмо не отправлялось: почтовой интеграции пока нет, передайте ссылку сотруднику сами. Ссылка действует до{' '}
            {dateTime(link.expires)} и срабатывает один раз; сейчас она показана единственный раз.
          </p>
        </>
      ) : (
        <>
          <label className="field">
            Кого приглашаете (для себя)
            <input
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              maxLength={128}
              placeholder="Например: оператор ночной смены"
            />
          </label>
          <BlocksEditor blocks={blocks} setBlocks={setBlocks} d={d} lockedRoles={new Set()} />
          {error && <div className="alert alert-error">{error}</div>}
          <div className="actions">
            <button className="btn btn-primary" onClick={create} disabled={busy}>
              {busy ? 'Создание…' : 'Создать ссылку-приглашение'}
            </button>
            <button className="btn btn-ghost" onClick={onClose}>
              Отмена
            </button>
          </div>
        </>
      )}
    </aside>
  )
}

function Invitations({
  rows,
  canInvite,
  org,
  onChanged,
}: {
  rows: InvitationRow[]
  canInvite: boolean
  org: string
  onChanged: () => void
}) {
  const [err, setErr] = useState<string | null>(null)
  if (rows.length === 0) return null
  return (
    <section className="panel">
      <h2>Приглашения</h2>
      {err && <div className="alert alert-error">{err}</div>}
      <table className="table compact">
        <thead>
          <tr>
            <th>Кому</th>
            <th>Роли и область</th>
            <th>Статус</th>
            <th>Действует до</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td>{r.label ?? <span className="muted">—</span>}</td>
              <td>{r.assignments.map((a) => `${a.role_title}: ${a.scope_text}`).join('; ')}</td>
              <td>
                {INV_STATUS[r.status]}
                {r.accepted_by && <span className="muted"> · {r.accepted_by}</span>}
              </td>
              <td>{dateTime(r.expires_at)}</td>
              <td>
                {canInvite && r.status === 'pending' && (
                  <button
                    className="link danger"
                    onClick={async () => {
                      try {
                        await api.post(orgUrl(org, `/invitations/${r.id}/revoke`))
                        onChanged()
                      } catch (e) {
                        setErr(e instanceof ApiError ? e.message : 'Не удалось отозвать.')
                      }
                    }}
                  >
                    Отозвать
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  )
}
