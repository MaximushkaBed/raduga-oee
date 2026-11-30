/**
 * Блок «Предложения сотрудников» экрана 03. Оператор, наладчик, технолог, ОТК и мастер могут
 * предложить причину со ссылками на свидетельства (spec/docs/roles_and_permissions.md), но решение
 * остаётся за мастером: блок стоит перед «Решением мастера», оформлен иначе и ничего в нём не меняет.
 */
import { useState } from 'react'
import { api, errorText, orgUrl } from '../../shared/api'
import type { EventDetail } from '../../shared/types'
import { ProposalForm } from './ProposalForm'
import { ProposalList } from './ProposalList'

/**
 * Список предложений и кнопка «Предложить причину». Форма скрыта за кнопкой, чтобы её выбор
 * категории не стоял рядом с выбором мастера и не читался как второе решение. Без права `propose`
 * формы нет; если и предложений нет, блок не показывается вовсе — пустой раздел ничего не сообщает.
 */
export function ProposalsBlock({
  event,
  org,
  onChanged,
  onOpenRaw,
}: {
  event: EventDetail
  org: string
  onChanged: () => Promise<void>
  onOpenRaw: (recordId: string, schema: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [sent, setSent] = useState(false)
  const [withdrawing, setWithdrawing] = useState<string | null>(null)
  const [withdrawError, setWithdrawError] = useState('')
  async function withdraw(id: string) {
    setWithdrawing(id)
    setWithdrawError('')
    setSent(false)
    try {
      await api.post(orgUrl(org, `/events/${event.id}/proposals/${id}/withdraw`))
      await onChanged()
    } catch (err) {
      setWithdrawError(errorText(err, 'Не удалось отозвать предложение.'))
    } finally {
      setWithdrawing(null)
    }
  }
  const canPropose = event.permissions.propose
  if (!canPropose && event.proposals.length === 0) return null

  return (
    <section className="proposals-block" aria-labelledby="proposals-title">
      <h3 id="proposals-title">
        Предложения сотрудников{event.proposals.length > 0 && ` (${event.proposals.length})`}
      </h3>
      <p className="muted small">Мнение сотрудников о причине. Окончательную причину сохраняет мастер.</p>
      {withdrawError && (
        <div className="alert alert-error" role="alert">
          {withdrawError}
        </div>
      )}
      <ProposalList
        withdraw={withdraw}
        withdrawing={withdrawing}
        proposals={event.proposals}
        evidence={event.evidence}
        decision={event.decision}
        canReadRaw={event.permissions.raw_read}
        onOpenRaw={onOpenRaw}
      />
      {sent && !open && (
        <div className="alert alert-ok" role="status">
          Предложение отправлено. Решение остаётся за мастером.
        </div>
      )}
      {canPropose &&
        (open ? (
          <ProposalForm
            org={org}
            eventId={event.id}
            evidence={event.evidence}
            onSaved={onChanged}
            onDone={() => {
              setSent(true)
              setOpen(false)
            }}
            onCancel={() => setOpen(false)}
          />
        ) : (
          <div className="actions">
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => {
                setSent(false)
                setOpen(true)
              }}
            >
              Предложить причину
            </button>
          </div>
        ))}
    </section>
  )
}
