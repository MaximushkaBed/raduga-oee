/**
 * Прогноз: `/forecasts` — список прогнозов всех доступных прогонов, `/forecasts/:forecastId` — экран 07.
 * Данные: `GET /forecasts`, `GET /forecasts/{id}` (прогноз, прогон и вид прогноза прогона).
 *
 * Правила экрана:
 * - выпущенный прогноз не меняется после поступления фактов; проверка — отдельная запись;
 * - целевая смена с неполными данными — «Проверка отложена», а не ошибка, посчитанная по нулю;
 * - «Исходные наблюдения» открывают список смен с отсечкой `until` = момент выпуска прогноза.
 */
import { Link, useParams } from 'react-router-dom'
import { Shell } from '../app/Shell'
import { useSession } from '../app/session'
import { api, orgUrl, qs } from '../shared/api'
import { date, dateTime, int, timeSec } from '../shared/format'
import { IconArrow, IconBack } from '../shared/icons'
import type { ForecastInfo, ForecastView, RunInfo } from '../shared/types'
import { useAsync } from '../shared/useAsync'
import { Empty, ErrorBox, Loading } from './common'
import { ForecastChart, ForecastLegend } from './ForecastChart'
import { scheduleDays } from './scenarioSchedule'
import { ForecastExplanationBlock } from './forecast/ForecastExplanationBlock'

/** ISO → «ДД.ММ» прямо из строки: сервер отдаёт время уже в местном смещении +05:00. */
const short = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}`

/** `/forecasts` — прогнозы всех доступных прогонов по сценарию. */
export function ForecastsPage() {
  const { org } = useSession()
  const { data, error } = useAsync(
    () => api.get<{ data: { run: RunInfo; forecasts: ForecastInfo[] }[] }>(orgUrl(org!, '/forecasts')),
    [org],
  )
  if (error)
    return (
      <Shell crumbs={['Прогноз']}>
        <ErrorBox error={error} />
      </Shell>
    )
  if (!data)
    return (
      <Shell crumbs={['Прогноз']}>
        <Loading />
      </Shell>
    )
  return (
    <Shell crumbs={['Прогноз']}>
      <div className="page-head">
        <div>
          <h1>Прогноз</h1>
          <div className="subtitle">Выпущенные прогнозы прогонов по сценарию и их проверка по факту</div>
        </div>
        <Link className="btn btn-primary" to="/scenarios/new">
          + Новый сценарий
        </Link>
      </div>
      {data.data.length === 0 && (
        <Empty
          title="Прогнозов пока нет"
          text="Создайте сценарий и запустите прогон: после трёх полных смен начнут выпускаться прогнозы."
        />
      )}
      {data.data.map(({ run, forecasts }) => (
        <section className="panel" key={run.id}>
          <div className="panel-head">
            <h2>
              {run.scenario?.name} · {run.source.title}
            </h2>
            <Link className="link" to={`/scenarios/runs/${run.id}`}>
              К симуляции <IconArrow />
            </Link>
          </div>
          {forecasts.length === 0 ? (
            <p className="muted">Прогнозов ещё нет: мало истории.</p>
          ) : (
            <ForecastTable rows={forecasts} />
          )}
        </section>
      ))}
    </Shell>
  )
}

/** Статус проверки прогноза: ожидается / отложен из-за неполных данных / в диапазоне или вне. */
function statusCell(f: ForecastInfo) {
  if (!f.evaluation)
    return (
      <span className="status status-pending">
        <i /> Ожидается
      </span>
    )
  if (f.evaluation.status === 'deferred')
    return (
      <span className="status status-warn">
        <i /> Отложен: данные неполные
      </span>
    )
  return (
    <span className={`status ${f.evaluation.in_range ? 'status-ok' : 'status-warn'}`}>
      <i /> Проверен{f.evaluation.in_range ? ', в диапазоне' : ', вне диапазона'}
    </span>
  )
}

/** Таблица прогнозов прогона; `selected` подсвечивает открытый прогноз. */
function ForecastTable({ rows, selected }: { rows: ForecastInfo[]; selected?: string }) {
  return (
    <table className="table clickable">
      <thead>
        <tr>
          <th>Смена</th>
          <th>Выпущен</th>
          <th className="num">Прогноз, шт</th>
          <th className="num">Диапазон</th>
          <th className="num">Факт, шт</th>
          <th className="num">Ошибка, шт</th>
          <th>Статус</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((f) => (
          <tr key={f.id} className={f.id === selected ? 'row-selected' : ''}>
            <td>
              <Link to={`/forecasts/${f.id}`}>
                {f.target_shift} · {short(f.target_start)}
              </Link>
            </td>
            <td>{dateTime(f.issued_at)}</td>
            <td className="num">
              <b>{int(f.predicted_good)}</b>
            </td>
            <td className="num">
              {int(f.range_low)}–{int(f.range_high)}
            </td>
            <td className="num">{f.evaluation?.actual_good != null ? int(f.evaluation.actual_good) : '—'}</td>
            <td className="num">{f.evaluation?.abs_error != null ? int(f.evaluation.abs_error) : '—'}</td>
            <td>{statusCell(f)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

/** `/forecasts/:forecastId` — экран 07: выпущенный прогноз, его проверка и все прогнозы прогона. */
export function ForecastPage() {
  const { forecastId } = useParams()
  const { org } = useSession()
  const { data, error } = useAsync(
    () =>
      api.get<{ forecast: ForecastInfo; run: RunInfo; view: ForecastView }>(orgUrl(org!, `/forecasts/${forecastId}`)),
    [org, forecastId],
  )
  if (error)
    return (
      <Shell crumbs={['Прогноз']}>
        <ErrorBox error={error} />
      </Shell>
    )
  if (!data)
    return (
      <Shell crumbs={['Прогноз']}>
        <Loading />
      </Shell>
    )
  const { forecast: f, run: r, view: v } = data
  // прогнозы бывают только у прогонов по сценарию, поэтому scenario здесь всегда есть
  const s = r.scenario!
  const ev = f.evaluation
  const checked = v.forecasts.filter((x) => x.evaluation?.status === 'evaluated').length
  const waiting = v.forecasts.filter((x) => !x.evaluation).length

  return (
    <Shell
      crumbs={[
        <Link key="f" to="/forecasts">
          Прогноз
        </Link>,
        f.target_shift,
      ]}
    >
      <div className="page-head">
        <div>
          <h1>Прогноз</h1>
          <div className="subtitle">
            {s.name} · {r.machine}
          </div>
        </div>
        <div className="run-head">
          <Link className="link" to={`/scenarios/runs/${r.id}`}>
            <IconBack /> К симуляции
          </Link>
          <b>
            День {s.day_now} из {s.days_total}
          </b>
          <span className={`run-status run-${r.status}`}>
            <i />{' '}
            {r.status === 'running'
              ? 'Идёт'
              : r.status === 'paused'
                ? 'Пауза'
                : r.status === 'completed'
                  ? 'Завершён'
                  : 'Ошибка'}
          </span>
          <span className="muted">
            {date(r.virtual_now.slice(0, 10))} · {timeSec(r.virtual_now)}
          </span>
        </div>
      </div>

      <section className="kpis fc-kpis">
        <div className="kpi">
          <span className="kpi-label">Прогноз выпущен</span>
          <b className="kpi-value mid">{dateTime(f.issued_at)}</b>
          <span className="kpi-sub">отсечка входов — тот же момент</span>
        </div>
        <div className="kpi">
          <span className="kpi-label">Смена</span>
          <b className="kpi-value mid">{date(f.target_start.slice(0, 10))}</b>
          <span className="kpi-sub">
            {f.target_shift}, задание {int(f.target_good)}
          </span>
        </div>
        <div className="kpi">
          <span className="kpi-label">Прогноз выпуска</span>
          <b className="kpi-value">{int(f.predicted_good)} шт</b>
          <span className="kpi-sub">годных</span>
        </div>
        <div className="kpi">
          <span className="kpi-label">Диапазон</span>
          <b className="kpi-value mid">
            {int(f.range_low)}–{int(f.range_high)} шт
          </b>
          <span className="kpi-sub">по разбросу истории</span>
        </div>
      </section>

      <section className="scen-run">
        <div>
          <div className="dark-panel">
            <h2 className="dark-title small-title">Прогноз и факт по сменам</h2>
            <ForecastChart days={scheduleDays(r)} view={v} target={f.target_good} highlight={f.id} />
            <ForecastLegend />
          </div>
          <section className="panel">
            <h2>Прогнозы по сменам</h2>
            <p className="muted small">
              Каждая строка — отдельный сохранённый прогноз на одну смену вперёд, выпущенный в конце предыдущей смены.
            </p>
            <ForecastTable rows={v.forecasts} selected={f.id} />
          </section>
        </div>
        <aside className="scen-side">
          <h2>Проверка прогноза</h2>
          <div className="muted">Смена {date(f.target_start.slice(0, 10))}</div>
          <dl className="kv">
            <div>
              <dt>Прогноз</dt>
              <dd>{int(f.predicted_good)} шт</dd>
            </div>
            <div>
              <dt>Факт</dt>
              <dd>{ev?.actual_good != null ? `${int(ev.actual_good)} шт` : '—'}</dd>
            </div>
            <div>
              <dt>Ошибка</dt>
              <dd>{ev?.abs_error != null ? `${int(ev.abs_error)} шт` : '—'}</dd>
            </div>
            <div>
              <dt>Диапазон</dt>
              <dd>
                {int(f.range_low)}–{int(f.range_high)} шт
              </dd>
            </div>
            <div>
              <dt>Результат</dt>
              <dd>
                {!ev ? (
                  <span className="muted">ожидается</span>
                ) : ev.status === 'deferred' ? (
                  <span className="text-warn">Проверка отложена: данные неполные</span>
                ) : ev.in_range ? (
                  <span className="pill-ok">✓ В диапазоне</span>
                ) : (
                  <span className="text-stop">Вне диапазона</span>
                )}
              </dd>
            </div>
          </dl>
          <div className="check-progress">
            <b>
              {checked} проверен{checked === 1 ? '' : 'о'}
            </b>
            <span>{waiting} ожидают</span>
          </div>
          <div className="progress">
            <span style={{ width: `${v.forecasts.length ? (checked / v.forecasts.length) * 100 : 0}%` }} />
          </div>
          <div className="info-box small">
            Прогноз не изменялся после поступления новых фактов. Основание: {f.basis.method.toLowerCase()} (
            {f.basis.inputs.join(', ')}).
            {f.basis.excluded_incomplete.length > 0 &&
              ` Исключены неполные: ${f.basis.excluded_incomplete.join(', ')}.`}{' '}
            Один проверенный результат — не точность модели.
          </div>
          <ForecastExplanationBlock forecastId={f.id} machine={r.machine} />
          <h3>Действия</h3>
          <ul className="actions-list">
            <li>
              <Link className="link" to={`/shifts${qs({ source: r.source.slug, until: f.cutoff })}`}>
                Исходные наблюдения <IconArrow />
              </Link>
              <span className="muted small">История до {dateTime(f.cutoff)}</span>
            </li>
            <li>
              {f.target_shift_id ? (
                <Link className="link" to={`/shifts/${f.target_shift_id}${qs({ source: r.source.slug })}`}>
                  Открыть результат смены <IconArrow />
                </Link>
              ) : (
                <span className="muted">Результат смены появится после её окончания</span>
              )}
            </li>
            <li>
              <Link className="link" to={`/scenarios/runs/${r.id}`}>
                К симуляции <IconArrow />
              </Link>
              <span className="muted small">
                {s.name} · {r.machine}
              </span>
            </li>
          </ul>
        </aside>
      </section>
    </Shell>
  )
}
