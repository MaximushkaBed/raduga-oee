/**
 * Боковая панель экрана 07 «Проверка прогноза»: прогноз против факта, ход проверки прогонов и
 * действия. Выпущенный прогноз не меняется после фактов — проверка хранится отдельной записью.
 */
import { Link } from 'react-router-dom'
import { qs } from '../../shared/api'
import { date, dateTime, int } from '../../shared/format'
import { IconArrow } from '../../shared/icons'
import { plural } from '../../shared/plural'
import type { ForecastInfo, ForecastView, RunInfo } from '../../shared/types'
import { ForecastExplanationBlock } from './ForecastExplanationBlock'

/** `f` — открытый прогноз, `r` — его прогон по сценарию, `v` — все прогнозы прогона. */
export function ForecastCheck({ forecast, run, view }: { forecast: ForecastInfo; run: RunInfo; view: ForecastView }) {
  // прогнозы бывают только у прогонов по сценарию, поэтому scenario здесь всегда есть
  const s = run.scenario!
  const ev = forecast.evaluation
  const checked = view.forecasts.filter((x) => x.evaluation?.status === 'evaluated').length
  const waiting = view.forecasts.filter((x) => !x.evaluation).length

  return (
    <aside className="scen-side">
      <h2>Проверка прогноза</h2>
      <div className="muted">Смена {date(forecast.target_start)}</div>
      <dl className="kv">
        <div>
          <dt>Прогноз</dt>
          <dd>{int(forecast.predicted_good)} шт</dd>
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
            {int(forecast.range_low)}–{int(forecast.range_high)} шт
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
          {checked} {plural(checked, 'проверен', 'проверено', 'проверено')}
        </b>
        <span>
          {waiting} {plural(waiting, 'ожидает', 'ожидают', 'ожидают')}
        </span>
      </div>
      <div className="progress">
        <span style={{ width: `${view.forecasts.length ? (checked / view.forecasts.length) * 100 : 0}%` }} />
      </div>
      <div className="info-box small">
        Прогноз не изменялся после поступления новых фактов. Основание: {forecast.basis.method.toLowerCase()} (
        {forecast.basis.inputs.join(', ')}).
        {forecast.basis.excluded_incomplete.length > 0 &&
          ` Исключены неполные: ${forecast.basis.excluded_incomplete.join(', ')}.`}{' '}
        Один проверенный результат — не точность модели.
      </div>
      <ForecastExplanationBlock forecastId={forecast.id} machine={run.machine} />
      <h3>Действия</h3>
      <ul className="actions-list">
        <li>
          <Link className="link" to={`/shifts${qs({ source: run.source.slug, until: forecast.cutoff })}`}>
            Исходные наблюдения <IconArrow />
          </Link>
          <span className="muted small">История до {dateTime(forecast.cutoff)}</span>
        </li>
        <li>
          {forecast.target_shift_id ? (
            <Link className="link" to={`/shifts/${forecast.target_shift_id}${qs({ source: run.source.slug })}`}>
              Открыть результат смены <IconArrow />
            </Link>
          ) : (
            <span className="muted">Результат смены появится после её окончания</span>
          )}
        </li>
        <li>
          <Link className="link" to={`/scenarios/runs/${run.id}`}>
            К симуляции <IconArrow />
          </Link>
          <span className="muted small">
            {s.name} · {run.machine}
          </span>
        </li>
      </ul>
    </aside>
  )
}
