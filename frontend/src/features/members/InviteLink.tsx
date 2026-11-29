/** Созданная ссылка-приглашение экрана 17: показ, копирование в буфер и срок действия. */
import { useState } from 'react'
import { dateTime } from '../../shared/format'

/**
 * Ссылка показывается единственный раз. Если браузер не дал доступа к буферу обмена, просим выделить
 * её вручную — поле само выделяет текст при фокусе.
 */
export function InviteLink({ url, expires, onClose }: { url: string; expires: string; onClose: () => void }) {
  const [copy, setCopy] = useState<'idle' | 'ok' | 'fail'>('idle')

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(url)
      setCopy('ok')
    } catch {
      setCopy('fail')
    }
  }

  return (
    <>
      <div className="alert alert-ok">Приглашение создано.</div>
      <label className="field">
        Ссылка для сотрудника
        <input className="readonly-input" readOnly value={url} onFocus={(e) => e.currentTarget.select()} />
      </label>
      <div className="actions">
        <button type="button" className="btn btn-primary" onClick={copyLink}>
          Скопировать ссылку
        </button>
        <button type="button" className="btn btn-ghost" onClick={onClose}>
          Готово
        </button>
      </div>
      {copy === 'ok' && <div className="muted small">Ссылка скопирована.</div>}
      {copy === 'fail' && (
        <div className="alert alert-warn small">Браузер не дал скопировать — выделите ссылку вручную.</div>
      )}
      <p className="muted small">
        Письмо не отправлялось: почтовой интеграции пока нет, передайте ссылку сотруднику сами. Ссылка действует до{' '}
        {dateTime(expires)} и срабатывает один раз; сейчас она показана единственный раз.
      </p>
    </>
  )
}
