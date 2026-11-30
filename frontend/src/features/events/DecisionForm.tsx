/**
 * Форма выбора причины остановки в блоке «Решение мастера». Состояние (выбор, комментарий,
 * сохранение) держит `DecisionBlock`; форма только показывает его и сообщает о действиях.
 */
import { useRef } from 'react'
import { CATEGORIES, CATEGORY_TITLES } from '../../shared/format'
import type { Decision } from '../../shared/types'
import type { DecisionFailure } from './decision'

/**
 * Категории, комментарий и кнопки. Если ИИ предложил категорию и мастер её не менял, кнопки —
 * «Подтвердить» и «Изменить причину» (переводит фокус в выбор); иначе — «Сохранить решение».
 * Мастер может зафиксировать результат осмотра при любом выборе категории.
 */
export function DecisionForm({
  current,
  suggested,
  choice,
  onChoice,
  comment,
  onComment,
  differs,
  saving,
  error,
  onSave,
  onRefresh,
  onCancel,
  onReviewEvidence,
}: {
  current: Decision | null
  suggested: string | null
  choice: string | null
  onChoice: (c: string) => void
  comment: string
  onComment: (c: string) => void
  differs: boolean
  saving: boolean
  error: DecisionFailure | null
  onSave: () => void
  /** «Обновить данные» после 409: перечитать событие с новой версией */
  onRefresh: () => void
  onReviewEvidence?: () => void
  onCancel: () => void
}) {
  const radios = useRef<HTMLDivElement>(null)
  return (
    <>
      <div className="muted">
        Причина остановки{' '}
        {current ? `(сохранена версия ${current.revision}: ${current.category_title})` : '(вердикт не сохранён)'}
      </div>
      <div className="radios" role="radiogroup" aria-label="Категория причины" ref={radios}>
        {CATEGORIES.map((c) => (
          <label key={c} className={`radio${choice === c ? ' checked' : ''}`}>
            <input type="radio" name="category" value={c} checked={choice === c} onChange={() => onChoice(c)} />
            {CATEGORY_TITLES[c]}
          </label>
        ))}
      </div>
      <label className="comment">
        Что произошло и что сделали (необязательно)
        <textarea
          value={comment}
          onChange={(ev) => onComment(ev.target.value)}
          maxLength={1000}
          rows={2}
          placeholder="Например, где обнаружили неисправность и как восстановили работу"
        />
      </label>
      {onReviewEvidence && (
        <div className="alert alert-info" role="alert">
          Свидетельства обновились во время разбора. Прочитайте записи в разделе «Доказательства».
          <button type="button" className="btn btn-ghost" onClick={onReviewEvidence}>
            Проверил обновлённые записи
          </button>
        </div>
      )}
      {error && !onReviewEvidence && (
        <div className="alert alert-error" role="alert">
          {error.msg}
          {error.conflict && (
            <button type="button" className="btn btn-ghost" onClick={onRefresh}>
              Обновить данные
            </button>
          )}
        </div>
      )}
      <div className="actions">
        {!differs && suggested && !current ? (
          <>
            <button
              type="button"
              className="btn btn-primary"
              onClick={onSave}
              disabled={saving || !choice || !!onReviewEvidence}
            >
              {saving ? 'Сохранение…' : 'Подтвердить'}
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => radios.current?.querySelector<HTMLInputElement>('input:not(:checked)')?.focus()}
            >
              Изменить причину
            </button>
          </>
        ) : (
          <button
            type="button"
            className="btn btn-primary"
            onClick={onSave}
            disabled={saving || !choice || !!onReviewEvidence}
          >
            {saving ? 'Сохранение…' : 'Сохранить решение'}
          </button>
        )}
        {current && (
          <button type="button" className="btn btn-ghost" onClick={onCancel}>
            Отмена
          </button>
        )}
      </div>
    </>
  )
}
