/**
 * Форма нового наблюдения об интервале эпизода (`POST /notes`). Наблюдение хранится отдельно
 * от исходных данных станка и сохраняется с именем автора.
 */
import { useState, type FormEvent } from 'react'
import { api, ApiError, orgUrl } from '../../shared/api'
import { buildNoteRequest } from './notes'

/**
 * Новое наблюдение об интервале. По умолчанию интервал — границы эпизода; сервер проверяет,
 * что он лежит внутри смены. Исходные данные станка не меняются — наблюдение хранится отдельно.
 */
export function NoteForm({
  org,
  shiftId,
  day,
  initialStart,
  initialEnd,
  onCancel,
  onSaved,
}: {
  org: string
  shiftId: string
  day: string
  initialStart: string
  initialEnd: string
  onCancel: () => void
  onSaved: () => Promise<void>
}) {
  const [start, setStart] = useState(initialStart)
  const [end, setEnd] = useState(initialEnd)
  const [comment, setComment] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function submit(e: FormEvent) {
    e.preventDefault()
    setSaving(true)
    setError(null)
    try {
      await api.post(orgUrl(org, '/notes'), buildNoteRequest(shiftId, day, start, end, comment))
      await onSaved()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Не удалось сохранить наблюдение.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <form className="note-form" onSubmit={submit}>
      <div className="note-times">
        <label>
          С
          <input type="time" step={1} value={start} onChange={(e) => setStart(e.target.value)} required />
        </label>
        <label>
          По
          <input type="time" step={1} value={end} onChange={(e) => setEnd(e.target.value)} required />
        </label>
      </div>
      <label className="comment">
        Что наблюдали
        <textarea
          value={comment}
          onChange={(e) => setComment(e.target.value)}
          rows={3}
          maxLength={1000}
          required
          placeholder="Например: форма перегрелась, цикл увеличили вручную"
        />
      </label>
      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}
      <div className="actions">
        <button type="submit" className="btn btn-primary" disabled={saving || !comment.trim()}>
          {saving ? 'Сохранение…' : 'Сохранить наблюдение'}
        </button>
        <button type="button" className="btn btn-ghost" onClick={onCancel}>
          Отмена
        </button>
      </div>
      <p className="muted small">Наблюдение сохраняется с вашим именем. Исходные данные станка не меняются.</p>
    </form>
  )
}
