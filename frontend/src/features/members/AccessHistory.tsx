/** Раскрывающийся журнал доступа участника (`GET /members/{id}/audit`) в боковой панели экрана 17. */
import { useState } from 'react'
import { api, ApiError, orgUrl } from '../../shared/api'
import { dateTime } from '../../shared/format'
import { AUDIT_TITLES, auditAfterText } from './access'
import type { AuditEntry, RoleInfo } from './types'

/** Журнал загружается только при первом раскрытии: большинству открытий панели он не нужен. */
export function AccessHistory({ org, memberId, roles }: { org: string; memberId: string; roles: RoleInfo[] }) {
  const [history, setHistory] = useState<AuditEntry[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  // ошибку показываем вместо вечной «Загрузки…»; журнал остаётся null — повторное раскрытие запросит его снова
  async function loadHistory() {
    setError(null)
    try {
      const r = await api.get<{ data: AuditEntry[] }>(orgUrl(org, `/members/${memberId}/audit`))
      setHistory(r.data)
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Не удалось загрузить историю.')
    }
  }

  return (
    <details
      className="history"
      onToggle={(e) => (e.currentTarget as HTMLDetailsElement).open && !history && void loadHistory()}
    >
      <summary>История изменений доступа</summary>
      {error ? (
        <div className="alert alert-error small">{error}</div>
      ) : history === null ? (
        <div className="muted small">Загрузка…</div>
      ) : history.length === 0 ? (
        <div className="muted small">Изменений пока не было.</div>
      ) : (
        <ol>
          {history.map((h, i) => {
            const after = auditAfterText(h, roles)
            return (
              <li key={i} className="small">
                {dateTime(h.created_at)} · {AUDIT_TITLES[h.action] ?? h.action}
                {h.actor && ` · ${h.actor}`}
                {after !== null && <span className="muted"> → {after}</span>}
              </li>
            )
          })}
        </ol>
      )}
    </details>
  )
}
