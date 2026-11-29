/**
 * Доказательства остановки: сообщения станка и записи мастера/сотрудников. «Открыть в источнике»
 * есть только у импортированных записей и только при праве `raw_read`: у наблюдения, добавленного
 * в системе, исходной строки CSV нет.
 */
import { IconArrow, IconMachine, IconUser } from '../../shared/icons'
import type { Evidence } from '../../shared/types'
import { evidenceAuthor, evidenceWhen } from './labels'

/** Список свидетельств с кнопкой перехода к исходной записи. */
export function EvidenceList({
  evidence,
  canReadRaw,
  onOpenRaw,
}: {
  evidence: Evidence[]
  canReadRaw: boolean
  onOpenRaw: (recordId: string, schema: string) => void
}) {
  return (
    <>
      <h3>Доказательства</h3>
      {evidence.length === 0 && (
        <p className="muted">Нет сообщений станка и записей мастера, связанных с этой остановкой.</p>
      )}
      <ul className="evidence">
        {evidence.map((r) => (
          <li key={r.record_id}>
            <span className="ev-icon">{r.kind === 'controller_message' ? <IconMachine /> : <IconUser />}</span>
            <div className="ev-body">
              <b>
                {evidenceAuthor(r)} · {evidenceWhen(r)}
              </b>
              <span>{r.text}</span>
              <span className="muted small">{r.record_id}</span>
            </div>
            {canReadRaw && r.origin !== 'user' && (
              <button type="button" className="link" onClick={() => onOpenRaw(r.record_id, r.schema)}>
                Открыть в источнике <IconArrow />
              </button>
            )}
          </li>
        ))}
      </ul>
    </>
  )
}
