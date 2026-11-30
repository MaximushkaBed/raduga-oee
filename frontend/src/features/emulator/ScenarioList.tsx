/**
 * Сценарии на несколько дней в разделе «Сценарии» (`GET /scenarios`): запуск прогона
 * (`runs.control_own`) и правка своего черновика. Права из `/capabilities` — только отображение,
 * запуск всё равно проверяет сервер (ADR-0007).
 */
import { useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { useSession } from '../../app/session'
import { api, errorText, orgUrl } from '../../shared/api'
import type { RunInfo } from '../../shared/types'
import { useAsync } from '../../shared/useAsync'
import { SCENARIO_SPEED } from './constants'
import { scenarioConditions } from './labels'
import type { ScenarioRow } from './types'

/** Таблица сценариев с кнопками «Запустить» и «Изменить условия». */
export function ScenarioList() {
  const { org, caps } = useSession()
  const navigate = useNavigate()
  const list = useAsync(() => api.get<{ data: ScenarioRow[] }>(orgUrl(org!, '/scenarios')), [org])
  const [search] = useSearchParams()
  const version = search.get('version')
  const scenarios = list.data?.data.filter((row) => !version || row.id === version)
  const canCreate = caps?.permissions['scenarios.create']?.any
  const canRun = caps?.permissions['runs.control_own']?.any
  const [err, setErr] = useState<string | null>(null)

  async function run(id: string) {
    setErr(null)
    try {
      const r = await api.post<RunInfo>(orgUrl(org!, `/scenarios/${id}/runs`), { speed: SCENARIO_SPEED })
      navigate(`/scenarios/runs/${r.id}`)
    } catch (e) {
      setErr(errorText(e, 'Не удалось запустить.'))
    }
  }

  return (
    <section className="panel">
      <div className="panel-head">
        <h2>Сценарии на несколько дней</h2>
        {canCreate && (
          <Link className="btn btn-primary" to="/scenarios/new">
            + Новый сценарий
          </Link>
        )}
      </div>
      <p className="muted small">
        Задайте условия на N дней — система сама прогонит станок по сменам и после каждой смены спрогнозирует следующую.
        Результат — во вкладке «Прогноз».
      </p>
      {err && <div className="alert alert-error">{err}</div>}
      {scenarios && scenarios.length === 0 && (
        <p className="muted">
          {version ? 'Версия сценария недоступна.' : canCreate ? 'Создайте первый сценарий.' : 'Сценариев пока нет.'}
        </p>
      )}
      {scenarios && scenarios.length > 0 && (
        <table className="table">
          <thead>
            <tr>
              <th>Сценарий</th>
              <th>Станок</th>
              <th>Дней</th>
              <th>Условия</th>
              <th>Автор</th>
              <th className="num">Прогонов</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {scenarios.map((x) => (
              <tr key={x.id}>
                <td>
                  <b>{x.name}</b>{' '}
                  <span className="muted small">
                    версия {x.version}
                    {x.effects_origin === 'ai' ? ' · с ИИ' : ''}
                  </span>
                </td>
                <td>{x.machine_id}</td>
                <td>{x.duration_days}</td>
                <td className="small">{scenarioConditions(x.effects)}</td>
                <td>{x.author}</td>
                <td className="num">{x.runs}</td>
                <td className="row-actions">
                  {canRun && (
                    <button type="button" className="link" onClick={() => run(x.id)}>
                      Запустить
                    </button>
                  )}
                  {x.own_draft && (
                    <Link className="link" to={`/scenarios/new?draft=${x.draft_id}`}>
                      Изменить условия
                    </Link>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  )
}
