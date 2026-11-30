/** Повторения для рабочего экрана. Ссылки ведут в те смены, которые сервер включил в конкретную находку. */
import { Link } from 'react-router-dom'
import { api, orgUrl, qs } from '../../shared/api'
import { date } from '../../shared/format'
import { useAsync } from '../../shared/useAsync'
import { PageState } from '../common'
import { findingText, type MachineHistory } from './history'
import { MachineExplanation } from './MachineExplanation'

export function MachineFindings({ org, machine, source }: { org: string; machine: string; source: string }) {
  const url = `/machines/${encodeURIComponent(machine)}`
  const { data, error, reload } = useAsync(
    () => api.get<MachineHistory>(orgUrl(org, `${url}/history${qs({ source })}`)),
    [org, url, source],
  )
  return (
    <section className="panel" aria-labelledby="work-findings">
      <div className="panel-head">
        <h2 id="work-findings">Что повторяется</h2>
        <Link className="link" to={`${url}${qs({ source })}`}>
          История {machine}
        </Link>
      </div>
      {!data || error ? (
        <PageState error={error} onRetry={() => void reload()} />
      ) : data.findings.length ? (
        data.findings.map((finding) => {
          const matching = new Set(finding.shift_ids)
          const shiftLinks = data.shifts
            .filter((s) => matching.has(s.shift_id))
            .reverse()
            .map((s) => (
              <Link
                key={s.shift_id}
                to={`/shifts/${s.shift_id}${qs({ source })}`}
                aria-label={`Смена ${s.shift}, ${date(s.date)}`}
              >
                {s.shift}
              </Link>
            ))
          return (
            <article className="workspace-finding" key={finding.state}>
              <p>{findingText(finding)}</p>
              <div className="workspace-links">{shiftLinks.slice(0, 5)}</div>
              {shiftLinks.length > 5 && (
                <details>
                  <summary>Остальные смены ({shiftLinks.length - 5})</summary>
                  <div className="workspace-links">{shiftLinks.slice(5)}</div>
                </details>
              )}
            </article>
          )
        })
      ) : (
        <p className="muted">
          {data.shifts.length
            ? 'По доступным сменам повторений по часам не найдено.'
            : 'В выбранном источнике ещё нет смен этого станка.'}
        </p>
      )}
      {data && !error && data.shifts.length > 0 && (
        <MachineExplanation machine={machine} source={source} latest={data.shifts[data.shifts.length - 1]} />
      )}
    </section>
  )
}
