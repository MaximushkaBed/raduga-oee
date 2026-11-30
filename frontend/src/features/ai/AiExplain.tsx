/**
 * Кнопка «ИИ объясняет» и блок ответа — общие для станка, сводки дня, смены и аналитики.
 * Запрос идёт только по нажатию (POST `url`); каждое нажатие читает актуальные данные, ничего не записывает.
 * Текст — от модели (без цифр), проверки и их числа — от сервера; ссылки строит `describe` экрана.
 * Без ключа модели на стенде (`capabilities.ai.configured=false`) кнопка видна, но отключена с подписью.
 */
import { useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { useSession } from '../../app/session'
import {
  aiConfigured,
  canExplain,
  canExplainAny,
  explanationErrorText,
  screenCheckView,
  type CheckView,
} from '../../shared/aiExplanation'
import { api } from '../../shared/api'
import { IconSpark } from '../../shared/icons'
import { plural } from '../../shared/plural'
import type { ScreenCheck, ScreenExplanation } from '../../shared/types'

/** Минимум ответа, который умеет показать блок: текст и проверки. */
export interface ExplanationLike<C> {
  explanation: string
  checks: C[]
}

type State<T> = { kind: 'idle' | 'loading' } | { kind: 'ready'; data: T } | { kind: 'error'; message: string }

/** Длинный ответ: первое предложение сразу, остальное — по «Подробнее». */
function Observation({ text }: { text: string }) {
  const end = text.length > 220 ? text.search(/[.!?]\s+\S/u) : -1
  if (end < 0) return <p>{text}</p>
  return (
    <>
      <p>{text.slice(0, end + 1)}</p>
      <details>
        <summary>Подробнее о наблюдении</summary>
        <p>{text.slice(end + 1).trimStart()}</p>
      </details>
    </>
  )
}

export interface AiExplainProps<C, T extends ExplanationLike<C>> {
  /** Полный адрес POST, например `orgUrl(org, '/analytics/explanation' + qs({ source }))`. */
  url: string
  /** Ссылка, подпись и основание проверки. Для экранов — `screenCheckView(check, source)`. */
  describe: (check: C) => CheckView
  /** Подпись области для читалки экрана: «Пояснение ИИ по сводке дня». */
  ariaLabel: string
  label?: string
  busyLabel?: string
  againLabel?: string
  /** Что предложить при ошибке модели, например ссылку на смену для ручной проверки. */
  fallback?: ReactNode
  /** Строка под проверками: объём данных и модель. */
  footer?: (data: T) => ReactNode
  className?: string
}

export function AiExplain<C, T extends ExplanationLike<C>>({
  url,
  describe,
  ariaLabel,
  label = 'ИИ объясняет',
  busyLabel = 'ИИ изучает данные…',
  againLabel = 'Обновить пояснение',
  fallback,
  footer,
  className,
}: AiExplainProps<C, T>) {
  const { caps } = useSession()
  const [state, setState] = useState<State<T>>({ kind: 'idle' })
  const configured = aiConfigured(caps)

  async function ask() {
    setState({ kind: 'loading' })
    try {
      setState({ kind: 'ready', data: await api.post<T>(url) })
    } catch (e) {
      setState({ kind: 'error', message: explanationErrorText(e) })
    }
  }

  return (
    <section
      className={['machine-explanation', 'ai-explain', className].filter(Boolean).join(' ')}
      aria-label={ariaLabel}
    >
      <div className="ai-explain-bar">
        <button
          type="button"
          className="btn btn-ghost"
          onClick={() => void ask()}
          disabled={!configured || state.kind === 'loading'}
        >
          <IconSpark width={18} height={18} aria-hidden="true" />
          {state.kind === 'loading' ? busyLabel : state.kind === 'ready' ? againLabel : label}
        </button>
        {!configured && <small className="muted">ИИ не подключён на этом стенде</small>}
        {/* без модели остаётся ручной путь к данным, как при ошибке ответа (например, открыть последнюю смену) */}
        {!configured && fallback}
      </div>
      <div aria-live="polite">
        {state.kind === 'ready' && (
          <div className="machine-advice ai-advice">
            <div className="ai-advice-head">
              <span className="ai-badge">ИИ</span>
              <button type="button" className="link" onClick={() => setState({ kind: 'idle' })}>
                Скрыть
              </button>
            </div>
            <Observation text={state.data.explanation} />
            <h3>Что проверить</h3>
            <ul>
              {state.data.checks.map((check) => {
                const view = describe(check)
                return (
                  <li key={view.key}>
                    <Link to={view.href}>{view.text}</Link>
                    <small className="muted machine-check-basis">
                      основание: <span>{view.basis}</span>
                    </small>
                  </li>
                )
              })}
            </ul>
            {footer?.(state.data)}
          </div>
        )}
        {state.kind === 'error' && (
          <div className="machine-advice">
            <p role="alert">{state.message}</p>
            {fallback}
          </div>
        )}
      </div>
    </section>
  )
}

/** Подпись объёма данных пояснения экрана: «По данным 2 смен · TPA-01, TPA-02 · модель». */
function screenFooter(data: ScreenExplanation) {
  const n = data.shifts_considered
  return (
    <small className="muted">
      По данным {n} {plural(n, 'смены', 'смен', 'смен')} · {data.machines.join(', ')} · {data.model}
    </small>
  )
}

/**
 * Пояснение экрана по нескольким станкам или одной смене. Кнопку видит тот, у кого есть `ai.ask`
 * (на `machine`, если он задан, иначе хоть на одном станке); остальное сервер проверит сам.
 */
export function ScreenExplain({
  url,
  source,
  ariaLabel,
  machine,
  fallback,
}: {
  url: string
  source: string
  ariaLabel: string
  machine?: string
  fallback?: ReactNode
}) {
  const { caps } = useSession()
  if (!(machine ? canExplain(caps, machine) : canExplainAny(caps))) return null
  return (
    // key — адрес: при переходе на другую смену или день прежнее пояснение (и ответ в пути) не остаётся
    <AiExplain<ScreenCheck, ScreenExplanation>
      key={url}
      url={url}
      ariaLabel={ariaLabel}
      describe={(check) => screenCheckView(check, source)}
      footer={screenFooter}
      fallback={fallback}
    />
  )
}
