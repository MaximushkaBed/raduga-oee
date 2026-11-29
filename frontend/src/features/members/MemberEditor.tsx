/**
 * Боковая панель доступа участника экрана 17: назначения, журнал, сохранение (`PUT /members/{id}/assignments`)
 * и блокировка (`POST /members/{id}/disable|enable`).
 */
import { useMemo, useState } from 'react'
import { api, ApiError, orgUrl } from '../../shared/api'
import { IconUser } from '../../shared/icons'
import { AccessHistory } from './AccessHistory'
import { assignable, blocksChanged, lockedRolesOf, toBlock, toPayload } from './access'
import { BlocksEditor } from './BlocksEditor'
import type { Block, Member, MembersData } from './types'

/**
 * Монтируется заново на каждую ревизию участника (`key`), поэтому после сохранения начальное состояние —
 * уже сохранённое. По той же причине подтверждение «Доступ сохранён» не может жить в состоянии панели
 * (новая панель монтируется без него): его держит страница и передаёт `justSaved` для этой ревизии. Изменения считаются по нормализованному виду назначений (`blocksChanged`), а не по блокам.
 * `expected_revision` защищает от одновременной правки доступа двумя людьми (сервер ответит 409).
 */
export function MemberEditor({
  m,
  d,
  org,
  onClose,
  onSaved,
  justSaved = false,
}: {
  m: Member
  d: MembersData
  org: string
  onClose: () => void
  /** `assignments` — сохранены назначения (а не статус): только тогда показываем «Доступ сохранён». */
  onSaved: (d: MembersData, what: 'assignments' | 'status') => void
  /** Эта ревизия участника — результат только что сделанного сохранения доступа. */
  justSaved?: boolean
}) {
  const initial = useMemo(() => m.assignments.map((a) => toBlock(a, d.catalog)), [m, d.catalog])
  const [blocks, setBlocks] = useState<Block[]>(initial)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const canAssign = assignable(d.roles, d.abilities)
  // уже назначенные роли, которые текущий пользователь менять не вправе
  const lockedRoles = lockedRolesOf(m.assignments, canAssign)
  const dirty = blocksChanged(blocks, initial, d.catalog, d.roles)
  // свои назначения меняет только владелец (ADR-0007): иначе администратор выдал бы себе производственную роль
  const ownLocked = m.is_self && !d.abilities.manage_ownership
  const readOnly = !d.abilities.assign_basic || ownLocked

  async function save() {
    setSaving(true)
    setError(null)
    try {
      const next = await api.put<MembersData>(orgUrl(org, `/members/${m.id}/assignments`), {
        assignments: toPayload(blocks, d.catalog, d.roles),
        expected_revision: m.revision,
      })
      onSaved(next, 'assignments')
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
        'status',
      )
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Не удалось изменить статус.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <aside className="side-panel" aria-label="Доступ участника">
      <div className="side-head">
        <h2>Доступ участника</h2>
        <button type="button" className="btn btn-ghost icon-btn" onClick={onClose} aria-label="Закрыть">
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
      {ownLocked && d.abilities.assign_basic && (
        <div className="muted small">Свои роли может менять только владелец организации.</div>
      )}

      <AccessHistory org={org} memberId={m.id} roles={d.roles} />

      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}
      {!readOnly && (
        <div className="actions">
          <button type="button" className="btn btn-primary" onClick={save} disabled={!dirty || saving}>
            {saving ? 'Сохранение…' : 'Сохранить доступ'}
          </button>
          <button
            type="button"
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
          : justSaved
            ? 'Доступ сохранён. Участник увидит изменения при следующем запросе.'
            : ' '}
      </div>
      {d.abilities.disable && !m.is_self && (
        <button
          type="button"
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
