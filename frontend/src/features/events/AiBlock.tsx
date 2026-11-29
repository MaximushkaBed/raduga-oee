/**
 * Блок «Анализ ИИ» экрана 03: не выполнялся / выполняется / ошибка / предложение. ИИ только
 * предлагает категорию; ошибка модели не блокирует ручное решение мастера. Кнопка запроса —
 * только при праве `ask_ai`.
 */
import { dateTime } from '../../shared/format'
import { IconSpark } from '../../shared/icons'
import type { EventDetail } from '../../shared/types'
import { assessmentInputHint, assessmentTitle } from './labels'

/** Состояние анализа ИИ для выбранной остановки и кнопка его запуска или повтора. */
export function AiBlock({
  event,
  asking,
  askError,
  onAsk,
}: {
  event: EventDetail
  asking: boolean
  askError: string | null
  onAsk: () => void
}) {
  const as = event.assessment
  const canAsk = event.permissions.ask_ai
  const button = (label: string) =>
    canAsk && (
      <button type="button" className="btn btn-ghost" onClick={onAsk} disabled={asking}>
        {asking ? 'Запуск…' : label}
      </button>
    )

  let body
  if (!as) {
    body = (
      <>
        <div className="ai-title">Анализ ИИ ещё не выполнялся</div>
        <p className="muted">Модель получит {assessmentInputHint(event.evidence)} и предложит категорию.</p>
        {button('Запросить анализ ИИ')}
      </>
    )
  } else if (as.status === 'running') {
    body = <div className="ai-title">Анализ выполняется…</div>
  } else if (as.status === 'error') {
    body = (
      <>
        <div className="ai-title text-stop">Не удалось выполнить анализ</div>
        <p>{as.error?.message}</p>
        <p className="muted small">Свидетельства и ручное решение мастера доступны без анализа.</p>
        {button('Повторить анализ')}
      </>
    )
  } else {
    body = (
      <>
        <div className="ai-title">{assessmentTitle(as)}</div>
        <p>{as.explanation}</p>
        <div className="muted small">
          Опирается на {as.evidence_ids.join(', ') || '—'} · {as.served_model ?? as.model} · {as.prompt_version} ·{' '}
          {dateTime(as.finished_at ?? as.created_at)}
          {as.stale && ' · свидетельства изменились после анализа'}
        </div>
        {button('Повторить анализ')}
      </>
    )
  }
  return (
    <div className={`ai-block${as?.status === 'error' ? ' error' : ''}`} aria-live="polite">
      <IconSpark width={26} height={26} className="ai-icon" />
      <div>
        {body}
        {askError && <div className="alert alert-error">{askError}</div>}
      </div>
    </div>
  )
}
