/**
 * Панель «Прогоны» в разделе «Сценарии»: все прогоны организации, строка открывает живой экран.
 * Сценарии и повторы смен идут одним списком, поэтому вид запуска показан плашкой словами.
 */
import { Link, useNavigate } from 'react-router-dom'
import type { ApiError } from '../../shared/api'
import { dateTime, pct, timeSec } from '../../shared/format'
import type { RunInfo } from '../../shared/types'
import { ErrorBox } from '../common'
import { RUN_KIND, RUN_STATUS, runTemplateTitle } from './labels'

/** Таблица прогонов; `runs = null` — список ещё грузится. */
export function RunsTable({ runs, error }: { runs: RunInfo[] | null; error: ApiError | null }) {
  const navigate = useNavigate()
  return (
    <section className="panel">
      <h2>Прогоны</h2>
      {error && <ErrorBox error={error} />}
      {runs && runs.length === 0 && <p className="muted">Прогонов ещё не было.</p>}
      {runs && runs.length > 0 && (
        <table className="table clickable">
          <thead>
            <tr>
              <th>Запуск</th>
              <th>Вид</th>
              <th>Что запущено</th>
              <th>Статус</th>
              <th>Время смены</th>
              <th>Скорость</th>
              <th>Запустил</th>
              <th>Создан</th>
            </tr>
          </thead>
          <tbody>
            {runs.map((r) => (
              <tr key={r.id} onClick={() => navigate(`/scenarios/runs/${r.id}`)}>
                <td>
                  <Link to={`/scenarios/runs/${r.id}`}>{r.source.title}</Link>
                </td>
                <td>
                  <span className={`tone-pill run-kind ${r.kind}`}>{RUN_KIND[r.kind]}</span>
                </td>
                <td>{runTemplateTitle(r)}</td>
                <td>{RUN_STATUS[r.status]}</td>
                <td>
                  {timeSec(r.virtual_now)} ({pct(r.progress)})
                </td>
                <td>×{r.speed}</td>
                <td>{r.owner}</td>
                <td>{dateTime(r.created_at)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  )
}
