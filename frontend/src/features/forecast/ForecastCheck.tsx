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
export function ForecastCheck({ f, r, v }: { f: ForecastInfo; r: RunInfo; v: ForecastView }) {
  // прогнозы бывают только у прогонов по сценарию, поэтому scenario здесь всегда есть
  const s = r.scenario!
  const ev = f.evaluation
  const checked = v.forecasts.filter((x) => x.evaluation?.status === 'evaluated').length
  const waiting = v.forecasts.filter((x) => !x.evaluation).length

  return (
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
          {checked} {plural(checked, 'проверен', 'проверено', 'проверено')}
        </b>
        <span>
          {waiting} {plural(waiting, 'ожидает', 'ожидают', 'ожидают')}
        </span>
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
  )
}
