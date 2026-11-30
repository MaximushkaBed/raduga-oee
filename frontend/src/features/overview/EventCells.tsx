/**
 * Ячейки строки остановки на экране 01: вероятная причина от ИИ и решение мастера. Предложение ИИ —
 * не решение, поэтому это две разные колонки.
 */
import { IconSpark } from '../../shared/icons'
import type { EventRow } from '../../shared/types'

/** Ячейка «Вероятная причина»: состояние анализа ИИ или предложенная категория (это не решение). */
export function AiCell({ event }: { event: EventRow }) {
  const as = event.assessment
  if (!as) return <span className="muted">Анализ не выполнен</span>
  if (as.status === 'running') return <span className="muted">Анализ выполняется…</span>
  if (as.status === 'error') return <span className="text-stop">Ошибка анализа</span>
  if (as.status === 'insufficient_evidence') return <span className="muted">Недостаточно свидетельств</span>
  return (
    <span className="ai-cell">
      <IconSpark width={16} height={16} /> {as.category_title ?? '—'}
      {as.status === 'needs_clarification' && <span className="muted"> · нужно уточнить</span>}
    </span>
  )
}

/**
 * Ячейка «Решение»: категория мастера, «нужен пересмотр» (после решения появились новые свидетельства),
 * «нужно уточнить» или «на проверке».
 */
export function DecisionCell({ event }: { event: EventRow }) {
  if (event.decision && event.review_status === 'needs_review')
    return (
      <span className="status status-warn" title="После решения поступили новые сведения об остановке">
        <i /> {event.decision.category_title} · нужен пересмотр
      </span>
    )
  if (event.decision)
    return (
      <span className="status status-ok">
        <i /> {event.decision.category_title}
      </span>
    )
  if (event.review_status === 'needs_clarification')
    return (
      <span className="status status-warn">
        <i /> Нужно уточнить
      </span>
    )
  return (
    <span className="status status-pending">
      <i /> На проверке
    </span>
  )
}
