/**
 * Запись об интервале эпизода с правкой своего наблюдения. Правка — новая версия
 * (`POST /notes/{id}/revisions`), а не изменение на месте (ADR-0006).
 */
import { useState } from 'react'
import { api, errorText, orgUrl } from '../../shared/api'
import { dateTime } from '../../shared/format'
import { IconMachine, IconUser } from '../../shared/icons'
import { buildRevisionRequest, canSaveRevision, episodeEvidenceAuthor, episodeEvidenceWhen } from './notes'
import type { EpisodeEvidence } from './types'

/**
 * Запись об интервале. Своё наблюдение (`editable`) можно изменить: сохраняется новая версия,
 * `expected_revision` защищает от перезаписи параллельной правки, например из другой вкладки (сервер ответит 409).
 */
export function EvidenceItem({
  evidence,
  org,
  onSaved,
}: {
  evidence: EpisodeEvidence
  org: string
  onSaved: () => Promise<void>
}) {
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState(evidence.text)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  async function save() {
    setSaving(true)
    setError(null)
    try {
      await api.post(orgUrl(org, `/notes/${evidence.note_id}/revisions`), buildRevisionRequest(text, evidence.revision))
      setEditing(false)
      await onSaved()
    } catch (err) {
      setError(errorText(err, 'Не удалось сохранить.'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <li>
      <span className="ev-icon">{evidence.kind === 'controller_message' ? <IconMachine /> : <IconUser />}</span>
      <div className="ev-body">
        <b>
          {episodeEvidenceAuthor(evidence)} · {episodeEvidenceWhen(evidence)}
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
                disabled={!canSaveRevision(text, evidence.text, saving)}
              >
                Сохранить новую версию
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => {
                  setEditing(false)
                  setText(evidence.text)
                }}
              >
                Отмена
              </button>
            </div>
          </>
        ) : (
          <span>{evidence.text}</span>
        )}
        <span className="muted small">
          {evidence.record_id}
          {evidence.origin === 'user' && evidence.created_at && <> · добавлено {dateTime(evidence.created_at)}</>}
          {evidence.revision && evidence.revision > 1 && <> · версия {evidence.revision}</>}
        </span>
      </div>
      {evidence.editable && !editing && (
        <button type="button" className="link" onClick={() => setEditing(true)}>
          Изменить
        </button>
      )}
    </li>
  )
}
