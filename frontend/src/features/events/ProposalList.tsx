/**
 * Список предложений сотрудников в карточке остановки: кто, когда, какую причину предложил, с каким
 * комментарием и на какие свидетельства сослался. Текст свидетельства — снимок на момент подачи:
 * сервер хранит его вместе с предложением, поэтому мастер видит основание и после правки заметки.
 */
import { dateTime } from '../../shared/format'
import { IconArrow, IconUser } from '../../shared/icons'
import type { Decision, Evidence, Proposal } from '../../shared/types'
import {
  currentEvidence,
  evidenceKey,
  noteRevisedSince,
  proposalAuthor,
  proposalCategoryTitle,
  proposalStatus,
  referenceSource,
} from './proposals'

/**
 * Предложения в порядке подачи. «Открыть в источнике» — как в доказательствах: только при праве
 * `raw_read` и только у импортированной записи, которая ещё есть в карточке.
 */
export function ProposalList({
  proposals,
  evidence,
  decision,
  canReadRaw,
  onOpenRaw,
  withdraw,
  withdrawing,
}: {
  proposals: Proposal[]
  evidence: Evidence[]
  decision: Decision | null
  canReadRaw: boolean
  withdraw: (id: string) => void
  withdrawing: string | null
  onOpenRaw: (recordId: string, schema: string) => void
}) {
  if (proposals.length === 0) return <p className="muted">Сотрудники пока не предлагали причину этой остановки.</p>
  return (
    <ol className="proposals">
      {proposals.map((p) => {
        const status = proposalStatus(p, decision)
        return (
          <li key={p.id} className="proposal">
            <div className="proposal-head">
              <span className="ev-icon">
                <IconUser />
              </span>
              <div className="proposal-who">
                <b>{proposalAuthor(p)}</b>
                <span className="muted small">{dateTime(p.created_at)}</span>
              </div>
              <span className={`status status-${status.tone} small`}>
                <i /> {status.title}
              </span>
            </div>
            <p className="proposal-category">
              Предлагает: <b>{proposalCategoryTitle(p.category)}</b>
            </p>
            {p.comment && <p className="proposal-comment">«{p.comment}»</p>}
            {p.evidence.length === 0 ? (
              <p className="muted small">Без ссылок на свидетельства.</p>
            ) : (
              <div className="proposal-refs">
                <div className="muted small">Ссылается на</div>
                <ul>
                  {p.evidence.map((ref) => {
                    const current = currentEvidence(ref, evidence)
                    return (
                      <li key={evidenceKey(ref)}>
                        <div className="ev-body">
                          <span>
                            <b>{referenceSource(ref, current)}</b> · {ref.text}
                          </span>
                          <span className="muted small">
                            {ref.record_id}
                            {ref.kind === 'master_note' && `, версия ${ref.revision}`}
                            {noteRevisedSince(ref, current) &&
                              ' · заметку исправили после подачи, действующий текст — в доказательствах'}
                          </span>
                        </div>
                        {canReadRaw && current && current.origin !== 'user' && (
                          <button
                            type="button"
                            className="link"
                            onClick={() => onOpenRaw(current.record_id, current.schema)}
                          >
                            Открыть в источнике <IconArrow />
                          </button>
                        )}
                      </li>
                    )
                  })}
                </ul>
              </div>
            )}
            {/* отзыв — действие над всей карточкой, поэтому кнопка под ней, а не между полями */}
            {p.can_withdraw && (
              <div className="proposal-actions">
                <button
                  type="button"
                  className="btn btn-ghost"
                  disabled={withdrawing !== null}
                  onClick={() => withdraw(p.id)}
                >
                  {withdrawing === p.id ? 'Отзываем…' : 'Отозвать предложение'}
                </button>
              </div>
            )}
          </li>
        )
      })}
    </ol>
  )
}
