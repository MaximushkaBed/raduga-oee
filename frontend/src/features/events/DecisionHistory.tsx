/**
 * История решений мастера и оценок ИИ по остановке: каждая ревизия решения хранится отдельно
 * (ADR-0006), поэтому видно, кто, когда и на что менял причину.
 */
import { dateTime } from '../../shared/format'
import type { Assessment, Decision } from '../../shared/types'
import { assessmentHistoryStatus } from './labels'

/** Раскрывающийся список ревизий; без решений не показывается. */
export function DecisionHistory({ decisions, assessments }: { decisions: Decision[]; assessments: Assessment[] }) {
  if (decisions.length === 0) return null
  return (
    <details className="history">
      <summary>История решений ({decisions.length})</summary>
      <ol>
        {decisions.map((d) => (
          <li key={d.id}>
            v{d.revision}: <b>{d.category_title}</b> — {d.author}, {dateTime(d.created_at)}
            {d.comment && <> — «{d.comment}»</>}
          </li>
        ))}
      </ol>
      {assessments.length > 0 && (
        <>
          <div className="muted small">Оценки ИИ</div>
          <ol>
            {assessments.map((a) => (
              <li key={a.id} className="small">
                {dateTime(a.created_at)} · <span title={a.status}>{assessmentHistoryStatus(a)}</span> ·{' '}
                {a.served_model ?? a.model}
              </li>
            ))}
          </ol>
        </>
      )}
    </details>
  )
}
