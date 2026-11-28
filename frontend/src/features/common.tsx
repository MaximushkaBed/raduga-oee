import type { ApiError } from '../shared/api'

export function Loading() {
  return (
    <div className="state-box" role="status">
      Загрузка…
    </div>
  )
}

export function ErrorBox({ error, onRetry }: { error: ApiError; onRetry?: () => void }) {
  const text =
    error.status === 404
      ? 'Объект не найден или недоступен в вашей области.'
      : error.status === 403
        ? 'Недостаточно прав для этого раздела.'
        : error.message
  return (
    <div className="state-box alert alert-error" role="alert">
      {text}
      {onRetry && (
        <button className="btn btn-ghost" onClick={onRetry}>
          Повторить
        </button>
      )}
    </div>
  )
}

export function Empty({ title, text }: { title: string; text: string }) {
  return (
    <div className="state-box">
      <h2>{title}</h2>
      <p className="muted">{text}</p>
    </div>
  )
}
