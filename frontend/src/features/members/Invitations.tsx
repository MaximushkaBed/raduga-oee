/** Таблица приглашений экрана 17 и отзыв ожидающего приглашения (`POST /invitations/{id}/revoke`). */
import { useState } from 'react'
import { api, ApiError, orgUrl } from '../../shared/api'
import { dateTime } from '../../shared/format'
import { INV_STATUS } from './access'
import type { InvitationRow } from './types'

/** Ожидающее приглашение можно отозвать, если есть право приглашать; без приглашений блок не показывается. */
export function Invitations({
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
                    type="button"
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
