/** Рабочий экран участка. Дневные отклонения и история выбранного станка приходят из отчётов с серверной областью доступа. */
import { Link } from 'react-router-dom'
import { api, orgUrl, qs } from '../../shared/api'
import { date } from '../../shared/format'
import { useAsync } from '../../shared/useAsync'
import { Empty, PageState } from '../common'
import type { Summary, SummaryRow } from '../summary/types'
import { machineState } from '../summary/view'
import { MachineFindings } from './MachineFindings'

/** Первым открываем станок с неполными данными, затем с идущей сменой, неразобранной остановкой или недовыпуском. */
function attentionOrder(row: SummaryRow) {
  if (!row.complete && !row.open) return 0
  if (row.open) return 1
  if (row.pending_events) return 2
  return row.shortfall || row.slowdown_episodes ? 3 : 4
}

export function MachineWorkspace({
  org,
  source,
  selected,
  onSelect,
}: {
  org: string
  source: string
  selected: string | null
  onSelect: (machine: string) => void
}) {
  const { data, error, reload } = useAsync(
    () => api.get<Summary>(orgUrl(org, `/overview${qs({ source })}`)),
    [org, source],
  )
  if (!data || error) return <PageState error={error} onRetry={() => void reload()} />
  const rows = [...data.machines].sort(
    (a, b) => attentionOrder(a) - attentionOrder(b) || a.machine.localeCompare(b.machine),
  )
  const machines = [...new Set([...rows.map((r) => r.machine), ...data.all_shifts.map((s) => s.machine)])]
  if (!machines.length)
    return <Empty title="В источнике нет доступных смен" text="Выберите источник с данными ваших станков." />
  const machine = selected && machines.includes(selected) ? selected : machines[0]
  const shifts = rows.filter((r) => r.machine === machine)
  return (
    <>
      <div className="workspace-machines" role="group" aria-label="Выбор станка">
        {machines.map((m) => (
          <button
            type="button"
            key={m}
            className="btn btn-ghost"
            aria-pressed={m === machine}
            onClick={() => onSelect(m)}
          >
            {m}
          </button>
        ))}
      </div>
      <div className="workspace-grid">
        <section className="panel" aria-labelledby="work-attention">
          <h2 id="work-attention">Что требует внимания</h2>
          <p className="muted">
            {machine}
            {data.context.date && ` · ${date(data.context.date)}`}
          </p>
          {shifts.length ? (
            shifts.map((r) => {
              const state = machineState(r)
              return (
                <article key={r.shift_id} className="workspace-shift">
                  <h3>
                    <Link to={`/shifts/${r.shift_id}${qs({ source })}`}>Смена {r.shift}</Link> · {r.product}
                  </h3>
                  <strong>{state.status}</strong>
                  <p>{state.reason}</p>
                  {r.pending_events > 0 && (
                    <Link className="link" to={`/events${qs({ source, shift: r.shift_id, status: 'all' })}`}>
                      Разобрать остановки ({r.pending_events})
                    </Link>
                  )}
                  {r.slowdown_episodes > 0 && (
                    <Link className="link" to={`/shifts/${r.shift_id}${qs({ source, panel: 'episode:1' })}`}>
                      Разобрать замедления ({r.slowdown_episodes})
                    </Link>
                  )}
                </article>
              )
            })
          ) : (
            <p>За этот день смен нет.</p>
          )}
        </section>
        <MachineFindings key={machine} org={org} machine={machine} source={source} />
      </div>
    </>
  )
}
