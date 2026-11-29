/**
 * Запись об интервале эпизода с правкой своего наблюдения. Правка — новая версия
 * (`POST /notes/{id}/revisions`), а не изменение на месте (ADR-0006).
 */
import { useState } from 'react'
import { api, ApiError, orgUrl } from '../../shared/api'
import { dateTime } from '../../shared/format'
import { IconMachine, IconUser } from '../../shared/icons'
import { buildRevisionRequest, canSaveRevision, episodeEvidenceAuthor, episodeEvidenceWhen } from './notes'
import type { EpisodeEvidence } from './types'

/**
 * Запись об интервале. Своё наблюдение (`editable`) можно изменить: сохраняется новая версия,
 * `expected_revision` защищает от перезаписи параллельной правки, например из другой вкладки (сервер ответит 409).
 */
export function EvidenceItem({ r, org, onSaved }: { r: EpisodeEvidence; org: string; onSaved: () => Promise<void> }) {
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState(r.text)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  async function save() {
    setSaving(true)
    setError(null)
    try {
      await api.post(orgUrl(org, `/notes/${r.note_id}/revisions`), buildRevisionRequest(text, r.revision))
      setEditing(false)
      await onSaved()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Не удалось сохранить.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <li>
      <span className="ev-icon">{r.kind === 'controller_message' ? <IconMachine /> : <IconUser />}</span>
      <div className="ev-body">
        <b>
          {episodeEvidenceAuthor(r)} · {episodeEvidenceWhen(r)}
        </b>
        {editing ? (
          <>
            <textarea
              className="inline-edit"
              value={text}
              onChange={(e) => setText(e.target.value)}
              rows={3}
              maxLength={1000}
            />
            {error && <div className="alert alert-error small">{error}</div>}
            <div className="actions">
              <button
                type="button"
                className="btn btn-primary"
                onClick={save}
                disabled={!canSaveRevision(text, r.text, saving)}
              >
                Сохранить новую версию
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => {
                  setEditing(false)
                  setText(r.text)
                }}
              >
                Отмена
              </button>
            </div>
          </>
        ) : (
          <span>{r.text}</span>
        )}
        <span className="muted small">
          {r.record_id}
          {r.origin === 'user' && r.created_at && <> · добавлено {dateTime(r.created_at)}</>}
          {r.revision && r.revision > 1 && <> · версия {r.revision}</>}
        </span>
      </div>
      {r.editable && !editing && (
        <button type="button" className="link" onClick={() => setEditing(true)}>
          Изменить
        </button>
      )}
    </li>
  )
}
