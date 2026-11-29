/** Общие состояния экранов: загрузка, ошибка, пусто. */
import type { ReactNode } from 'react'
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
 * Общие тексты для 404 и 403: сервер намеренно отвечает одинаковым 404 и для чужой организации,
 * и для объекта вне области (ADR-0007), поэтому интерфейс не уточняет, «существует ли» объект.
 */
const STATUS_TEXT: Record<number, string> = {
  404: 'Объект не найден или недоступен в вашей области.',
  403: 'Недостаточно прав для этого раздела.',
}

/** Ошибка запроса: для 404 и 403 — общий текст, иначе — текст сервера. */
export function ErrorBox({ error, onRetry }: { error: ApiError; onRetry?: () => void }) {
  const text = STATUS_TEXT[error.status] ?? error.message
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
 * Тело экрана, пока данные грузятся или не пришли. Каркас `<Shell>` страница рисует сама — тот же,
 * что у готового экрана: иначе React пересоздал бы каркас и закрыл открытое меню профиля.
 * `onRetry` передают только там, где повтор имеет смысл.
 */
export function PageState({ error, onRetry }: { error: ApiError | null; onRetry?: () => void }) {
  return error ? <ErrorBox error={error} onRetry={onRetry} /> : <Loading />
}
