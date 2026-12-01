/**
 * Экран 11 «Что, если убрать замедления?» — `/scenarios/compare?source=…&shift=…[&target=…]`.
 * Данные: `POST /scenario-comparisons` — детерминированный пересчёт на сервере: те же остановки,
 * плановое время и доля брака, но циклы эпизодов замедления — с целевой длительностью. Интерфейс
 * ничего не считает сам, только показывает исходную и расчётную смену рядом.
 *
 * Целевой цикл хранится в `?target=`, поэтому выбор переживает перезагрузку и «назад».
 * «Создать сценарий на 21 день» передаёт станок и описание на экран 05 через адрес.
 */
import { useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { Shell } from '../app/Shell'
import { useSession, useSourceParam } from '../app/session'
import { api, orgUrl, qs } from '../shared/api'
import { fulfillmentPercent, int, minutes, pct } from '../shared/format'
import { plural } from '../shared/plural'
import { IconArrow, IconBack } from '../shared/icons'
import { useAsync } from '../shared/useAsync'
import { PageState } from './common'

/** Ответ сравнения: исходные (`original`) и расчётные (`scenario`) показатели, что сохранено (`kept`). */
interface Cmp {
  shift: { id: string; external_id: string; machine: string; product: string; source: string; target_good: number }
  condition: { slow_cycle_s: number; target_cycle_s: number; ideal_cycle_s: number; episodes: number }
  kept: {
    planned_seconds: number
    run_seconds: number
    ideal_cycle_s: number
    active_cavities: number
    reject_rate: number
  }
  original: Record<string, number | null>
  scenario: Record<string, number | null>
  delta_good: number
  note: string
}

/** Сравнение исходной смены с расчётом «без замедлений». */
export function ComparePage() {
  const { org, caps } = useSession()
  const [search, setSearch] = useSearchParams()
  const source = useSourceParam(search)
  const shiftId = search.get('shift')
  const target = search.get('target')
  const { data: c, error } = useAsync(
    () =>
      api.post<Cmp>(orgUrl(org!, '/scenario-comparisons'), {
        shift_id: shiftId,
        target_cycle_s: target ? Number(target) : null,
      }),
    [org, shiftId, target],
  )
  const [edit, setEdit] = useState(false)

  if (error || !c)
    return (
      <Shell crumbs={['Сценарии', 'Без замедлений']}>
        <PageState error={error} />
      </Shell>
    )

  const back = `/shifts/${c.shift.id}${qs({ source })}`
  // варианты целевого цикла: от идеального до фактического медленного с шагом 1 с;
  // 1e-9 — допуск сравнения дробных секунд, округление до 0,1 с убирает хвосты сложения
  const options: number[] = []
  for (let v = c.condition.ideal_cycle_s; v <= c.condition.slow_cycle_s + 1e-9; v += 1)
    options.push(Math.round(v * 10) / 10)
  const setTarget = (v: number) => {
    const next = new URLSearchParams(search)
    next.set('target', String(v))
    setSearch(next, { replace: true })
  }
  const desc = `Как смена ${c.shift.external_id}: участки замедления ${Math.round(c.condition.slow_cycle_s)} с вместо ${c.condition.ideal_cycle_s} с, постепенный рост цикла.`
  const orig = c.original
  const calc = c.scenario

  const rows: [string, string, string][] = [
    ['Годные изделия', int(orig.good), int(calc.good)],
    ['Выполнение задания', fulfillmentPercent(orig.fulfillment), fulfillmentPercent(calc.fulfillment)],
    ['OEE', pct(orig.oee, 1), pct(calc.oee, 1)],
    ['Остановки', minutes(orig.stop_seconds), minutes(calc.stop_seconds)],
    ['Доля брака', pct(orig.reject_rate), pct(calc.reject_rate)],
  ]

  return (
    <Shell
      crumbs={[
        <Link key="s" to="/scenarios">
          Сценарии
        </Link>,
        c.condition.target_cycle_s === c.condition.ideal_cycle_s ? 'Без замедлений' : 'Сравнение цикла',
      ]}
    >
      <Link className="btn btn-ghost back-btn" to={back}>
        <IconBack /> К смене {c.shift.external_id}
      </Link>
      <h1>
        {c.condition.target_cycle_s === c.condition.ideal_cycle_s
          ? 'Что, если убрать замедления?'
          : `Что, если сократить цикл до ${c.condition.target_cycle_s} с?`}
      </h1>
      <div className="subtitle">
        Расчётный сценарий · {c.shift.external_id} · {c.shift.machine} ·{' '}
        <span className="source-chip inline">
          <i /> {caps?.sources.find((x) => x.slug === c.shift.source)?.title ?? c.shift.source}
        </span>
      </div>

      <div className="cond-bar">
        <span>Условие сценария</span>
        <span className="muted">Время цикла:</span>
        <span className="chip-ro">{Math.round(c.condition.slow_cycle_s)} с</span>
        <span>→</span>
        <label className="select">
          <span className="sr-only">Целевой цикл</span>
          <select
            value={c.condition.target_cycle_s}
            onChange={(e) => setTarget(Number(e.target.value))}
            disabled={!edit}
          >
            {options.map((v) => (
              <option key={v} value={v}>
                {v} с
              </option>
            ))}
          </select>
        </label>
        <span>на {c.condition.episodes} участках замедления</span>
      </div>

      <section className="grid-2 cmp-grid">
        <div>
          <table className="table cmp-table">
            <thead>
              <tr>
                <th />
                <th className="col-a">Смена {c.shift.external_id}</th>
                <th className="col-b">
                  {c.condition.target_cycle_s === c.condition.ideal_cycle_s
                    ? 'Без замедлений'
                    : `Цикл ${c.condition.target_cycle_s} с`}
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map(([l, a, b]) => (
                <tr key={l}>
                  <td>{l}</td>
                  <td className="col-a">{a}</td>
                  <td className="col-b">
                    <b>{b}</b>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="gain">
            <div>
              <b>
                {c.delta_good >= 0 ? '+' : ''}
                {int(c.delta_good)}{' '}
                {plural(Math.round(c.delta_good), 'годное изделие', 'годных изделия', 'годных изделий')}
              </b>
              <span>При неизменных остановках и доле брака</span>
            </div>
            <div className="gain-plan">
              План <b>{int(c.shift.target_good)} шт</b>
            </div>
          </div>
          <p className="muted small">ⓘ {c.note}</p>
          <div className="actions">
            <button type="button" className="btn btn-dark" onClick={() => setEdit((v) => !v)}>
              ✎ {edit ? 'Готово' : 'Изменить условия'}
            </button>
            <Link
              className="btn btn-ghost"
              to={`/scenarios/new${qs({ machine: c.shift.machine, name: 'Постепенное замедление', description: desc })}`}
            >
              Создать сценарий на 21 день →
            </Link>
            <Link className="link" to={back}>
              Показать исходные данные <IconArrow />
            </Link>
          </div>
        </div>
        <aside className="panel side cmp-side">
          <h2>Что сохраняем</h2>
          <dl className="kv">
            <div>
              <dt>Плановое время</dt>
              <dd>{minutes(c.kept.planned_seconds)}</dd>
            </div>
            <div>
              <dt>Работа</dt>
              <dd>{minutes(c.kept.run_seconds)}</dd>
            </div>
            <div>
              <dt>Идеальный цикл</dt>
              <dd>{c.kept.ideal_cycle_s} с</dd>
            </div>
            <div>
              <dt>Гнёзда</dt>
              <dd>{c.kept.active_cavities}</dd>
            </div>
            <div>
              <dt>Доля брака</dt>
              <dd>{pct(c.kept.reject_rate)}</dd>
            </div>
          </dl>
        </aside>
      </section>
    </Shell>
  )
}
