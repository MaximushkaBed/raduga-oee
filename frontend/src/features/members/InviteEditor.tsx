/**
 * Боковая панель «Пригласить участника» экрана 17 (`POST /invitations`): форма с ролями, затем
 * одноразовая ссылка на 7 дней. Письма не отправляются — ссылка показывается один раз (сервер хранит
 * только хеш токена), её передают сотруднику вручную.
 */
import { useState } from 'react'
import { api, errorText, orgUrl } from '../../shared/api'
import { defaultInviteBlock, toPayload } from './access'
import { BlocksEditor } from './BlocksEditor'
import { InviteLink } from './InviteLink'
import type { Block, MembersData } from './types'

/** После создания форма сменяется ссылкой; закрытие панели ссылку теряет — повторно её не получить. */
export function InviteEditor({
  membersData,
  org,
  onClose,
  onCreated,
}: {
  membersData: MembersData
  org: string
  onClose: () => void
  onCreated: () => void
}) {
  const [label, setLabel] = useState('')
  const [blocks, setBlocks] = useState<Block[]>(() => [defaultInviteBlock(membersData.catalog)])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [link, setLink] = useState<{ url: string; expires: string } | null>(null)

  async function create() {
    setBusy(true)
    setError(null)
    try {
      const r = await api.post<{ path: string; expires_at: string }>(orgUrl(org, '/invitations'), {
        label: label || null,
        assignments: toPayload(blocks, membersData.catalog, membersData.roles),
      })
      setLink({ url: `${window.location.origin}${r.path}`, expires: r.expires_at })
      onCreated()
    } catch (e) {
      setError(errorText(e, 'Не удалось создать приглашение.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <aside className="side-panel" aria-label="Приглашение участника">
      <div className="side-head">
        <h2>Пригласить участника</h2>
        <button type="button" className="btn btn-ghost icon-btn" onClick={onClose} aria-label="Закрыть">
          ✕
        </button>
      </div>
      {link ? (
        <InviteLink url={link.url} expires={link.expires} onClose={onClose} />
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
          <BlocksEditor blocks={blocks} setBlocks={setBlocks} membersData={membersData} lockedRoles={new Set()} />
          {error && <div className="alert alert-error">{error}</div>}
          <div className="actions">
            <button type="button" className="btn btn-primary" onClick={create} disabled={busy}>
              {busy ? 'Создание…' : 'Создать ссылку-приглашение'}
            </button>
            <button type="button" className="btn btn-ghost" onClick={onClose}>
              Отмена
            </button>
          </div>
        </>
      )}
    </aside>
  )
}
