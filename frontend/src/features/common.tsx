/** Общие состояния экранов: загрузка, ошибка, пусто. */
import type { ReactNode } from 'react'
import { Shell } from '../app/Shell'
import type { ApiError } from '../shared/api'

/** Индикатор загрузки; `role="status"` — чтобы экранный чтец его объявил. */
export function Loading() {
  return (
    <div className="state-box" role="status">
      Загрузка…
    </div>
  )
}

/**
 * Ошибка запроса. Для 404 и 403 текст общий: сервер намеренно отвечает одинаковым 404 и для чужой
 * организации, и для объекта вне области (ADR-0007), поэтому интерфейс не уточняет, «существует ли» объект.
 */
export function ErrorBox({ error, onRetry }: { error: ApiError; onRetry?: () => void }) {
  const text =
    error.status === 404
      ? 'Объект не найден или недоступен в вашей области.'
      : error.status === 403
        ? 'Недостаточно прав для этого раздела.'
        : error.message
  // «нет прав» — не сбой: нейтральная плашка вместо розовой ошибки
  const tone = error.status === 403 ? 'alert-info' : 'alert-error'
  return (
    <div className={`state-box alert ${tone}`} role="alert">
      {text}
      {onRetry && (
        // type="button": ErrorBox бывает внутри формы, и без него «Повторить» отправил бы её
        <button type="button" className="btn btn-ghost" onClick={onRetry}>
          Повторить
        </button>
      )}
    </div>
  )
}

/** Пустое состояние с заголовком и пояснением, что делать дальше. */
export function Empty({ title, text }: { title: string; text: ReactNode }) {
  return (
    <div className="state-box">
      <h2>{title}</h2>
      <p className="muted">{text}</p>
    </div>
  )
}

/**
 * Экран целиком в ошибке или в загрузке — с теми же крошками, что и у готового экрана.
 * `onRetry` передают только там, где повтор имеет смысл (кнопка «Повторить» в ErrorBox).
 */
export function PageState({
  crumbs,
  error,
  onRetry,
}: {
  crumbs: ReactNode[]
  error: ApiError | null
  onRetry?: () => void
}) {
  return <Shell crumbs={crumbs}>{error ? <ErrorBox error={error} onRetry={onRetry} /> : <Loading />}</Shell>
}
