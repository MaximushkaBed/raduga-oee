/**
 * Экран 16 «Сводка руководителя» — `/overview?source=…&date=…[&a=…&b=…]`.
 * Данные: `GET /overview?source&date` (станки за день, итоги, «требует внимания», очередь на проверке);
 * сравнение двух смен — два `GET /shifts/{id}/analysis` параллельно.
 *
 * Правила экрана:
 * - годные считаются в штуках своего изделия: у разных изделий общей суммы деталей нет, сравниваются доли;
 * - смены с неполными данными помечены «*» и не попадают в «ниже задания»; неизвестное — «—», не 0;
 * - выбранные для сравнения смены сохраняются в `?a=&b=`, чтобы «назад» со смены вернул сравнение.
 */
import { useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { Shell } from '../app/Shell'
import { useSession, useSourceParam } from '../app/session'
import { api, ApiError, orgUrl, qs } from '../shared/api'
import { date, int, minutes, pct } from '../shared/format'
import { IconArrow, IconMachine } from '../shared/icons'
import type { Analysis } from '../shared/types'
import { useAsync } from '../shared/useAsync'
import { Empty, ErrorBox, Loading } from './common'

interface SummaryRow {
  shift_id: string
  shift: string
  machine: string
  product: string
  complete: boolean
  open: boolean
  incomplete_reasons: string[]
  good: number | null
  target_good: number
  fulfillment: number | null
  shortfall: number | null
  oee: number | null
  stop_seconds: number
  no_signal_seconds: number
  stops: number
  pending_events: number
  slowdown_episodes: number
  slowdown_units: number | null
}

interface Summary {
  context: { source: string; source_title: string; date: string | null; dates: string[] }
  totals: {
    machines: number
    shifts: number
    below_target: number
    incomplete: number
    downtime_machine_seconds: number
    products: string[]
  }
  machines: SummaryRow[]
  attention: { kind: string; machine: string; shift: string; shift_id: string; title: string; text: string }[]
  pending_events: { count: number; first_shift_id: string | null }
  all_shifts: { shift_id: string; shift: string; machine: string; date: string; product: string }[]
}

/** Русское склонение по числу: 1 станок, 2 станка, 5 станков (11–14 — всегда «много»). */
const plural = (n: number, one: string, few: string, many: string) => {
  const m10 = n % 10
  const m100 = n % 100
  if (m10 === 1 && m100 !== 11) return one
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few
  return many
}

/** `/overview` — экран 16 «Сводка по станкам» за выбранный день. */
export function SummaryPage() {
  const { org } = useSession()
  const [search, setSearch] = useSearchParams()
  const source = useSourceParam(search)
  const navigate = useNavigate()
  const day = search.get('date')
  const { data: o, error } = useAsync(
    () => api.get<Summary>(orgUrl(org!, `/overview${qs({ source, date: day })}`)),
    [org, source, day],
  )

  // новый день — новые смены, поэтому выбор для сравнения сбрасываем
  const setDay = (day: string) => {
    const next = new URLSearchParams(search)
    next.set('date', day)
    next.delete('a')
    next.delete('b')
    setSearch(next, { replace: true })
  }

  if (error)
    return (
      <Shell crumbs={['Обзор']}>
        <ErrorBox error={error} />
      </Shell>
    )
  if (!o)
    return (
      <Shell crumbs={['Обзор']}>
        <Loading />
      </Shell>
    )
  if (!o.context.date)
    return (
      <Shell crumbs={['Обзор']}>
        <Empty
          title="Нет доступных смен"
          text="Импортируйте данные в разделе «Источники» или проверьте свою область доступа."
        />
      </Shell>
    )

  const t = o.totals
  // ссылка на обзор смены (экран 01) с тем же источником
  const open = (shiftId: string) => `/shifts/${shiftId}${qs({ source })}`

  return (
    <Shell crumbs={['Пластмассы']}>
      <div className="page-head">
        <div>
          <h1>Обзор производства</h1>
          <div className="subtitle">Сводка по станкам за {date(o.context.date)}</div>
        </div>
        <div className="pickers">
          <span className="chip-ro" title="Представление">
            По станкам
          </span>
          <label className="select">
            <span className="sr-only">Дата</span>
            <select value={o.context.date} onChange={(e) => setDay(e.target.value)}>
              {o.context.dates.map((d) => (
                <option key={d} value={d}>
                  {date(d)}
                </option>
              ))}
            </select>
          </label>
          <span className="source-chip">
            <i /> {o.context.source_title}
          </span>
        </div>
      </div>

      <section className="kpis kpis-3">
        <div className="kpi">
          <span className="kpi-label">Станки</span>
          <b className="kpi-value">
            {t.machines} {plural(t.machines, 'станок', 'станка', 'станков')}
          </b>
          <span className="kpi-sub">{t.products.join(', ')}</span>
        </div>
        <div className="kpi">
          <span className="kpi-label">Смены ниже задания</span>
          <b className="kpi-value">
            {t.below_target} {plural(t.below_target, 'смена', 'смены', 'смен')}
          </b>
          <span className="kpi-sub">
            из {t.shifts} {plural(t.shifts, 'смены', 'смен', 'смен')}
            {t.incomplete > 0 && ` · ${t.incomplete} с неполными данными не учтены`}
          </span>
        </div>
        <div className="kpi">
          <span className="kpi-label">Суммарный простой станков</span>
          <b className="kpi-value">{minutes(t.downtime_machine_seconds)}</b>
          <span className="kpi-sub">машинные минуты остановок</span>
        </div>
      </section>

      <section className="grid-2 summary-grid">
        <div className="panel">
          <h2>Станки</h2>
          <table className="table">
            <thead>
              <tr>
                <th>Станок</th>
                <th>Изделие</th>
                <th>Смена</th>
                <th className="num">Годные</th>
                <th className="num">Задание</th>
                <th className="num">Выполнение</th>
                <th className="num">OEE</th>
                <th aria-label="Открыть" />
              </tr>
            </thead>
            <tbody>
              {o.machines.map((r) => (
                <tr key={r.shift_id}>
                  <td>
                    <b>{r.machine}</b>
                  </td>
                  <td>{r.product}</td>
                  <td>{r.shift}</td>
                  <td className="num">
                    <b>{int(r.good)}</b>
                    {!r.complete && '*'}
                  </td>
                  <td className="num">{int(r.target_good)}</td>
                  <td className={`num${r.shortfall ? ' text-stop' : ''}`}>{pct(r.fulfillment, 1)}</td>
                  <td className="num">{pct(r.oee, 1)}</td>
                  <td>
                    <Link className="link" to={open(r.shift_id)}>
                      Открыть смену <IconArrow />
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="footnote">
            Годные считаются в штуках своего изделия:{' '}
            {t.products.length > 1 ? 'изделия разные, поэтому общей суммы деталей нет; ' : ''}
            выполнение — доля от задания своей смены.
            {t.incomplete > 0 && ' * Только по зарегистрированной части смены: полный OEE и выполнение неизвестны.'}
          </div>
        </div>
        <aside className="panel side summary-side">
          {o.attention.length === 0 ? (
            <>
              <div className="eyebrow ok">Всё в норме</div>
              <h3>Все смены выполнили задание</h3>
            </>
          ) : (
            o.attention.map((a) => (
              <div className="attention" key={a.shift_id + a.kind}>
                <div className="eyebrow">Требует внимания</div>
                <h3>{a.title}</h3>
                <p>{a.text}</p>
                <Link className="link" to={open(a.shift_id)}>
                  Открыть {a.shift} <IconArrow />
                </Link>
              </div>
            ))
          )}
        </aside>
      </section>

      <section className="panel">
        <h2>События на проверке</h2>
        <div className="pending-row">
          <span className={`status ${o.pending_events.count ? 'status-pending' : 'status-ok'}`}>
            <i /> {o.pending_events.count} {plural(o.pending_events.count, 'остановка', 'остановки', 'остановок')}
          </span>
          {o.pending_events.first_shift_id ? (
            <Link
              className="link"
              to={`/events${qs({ source, shift: o.pending_events.first_shift_id, status: 'pending' })}`}
            >
              Открыть очередь <IconArrow />
            </Link>
          ) : (
            <span className="muted">все остановки дня разобраны</span>
          )}
        </div>
      </section>

      {/* key по дате: при смене дня сравнение монтируется заново с выбором по умолчанию */}
      <Comparison
        key={o.context.date}
        o={o}
        org={org!}
        source={source}
        search={search}
        setSearch={setSearch}
        onOpen={(id) => navigate(open(id))}
      />
    </Shell>
  )
}

/**
 * Сравнение двух любых доступных смен. По умолчанию — первые две смены дня (или из `?a=&b=`).
 * Результат показывается только по кнопке; смена выбора сбрасывает его, чтобы таблица не
 * подписывала старые данные новыми названиями.
 */
function Comparison({
  o,
  org,
  source,
  search,
  setSearch,
  onOpen,
}: {
  o: Summary
  org: string
  source: string
  search: URLSearchParams
  setSearch: (s: URLSearchParams, opts?: { replace?: boolean }) => void
  onOpen: (shiftId: string) => void
}) {
  const options = o.all_shifts
  const [a, setA] = useState(search.get('a') ?? o.machines[0]?.shift_id ?? options[0]?.shift_id ?? '')
  const [b, setB] = useState(search.get('b') ?? o.machines[1]?.shift_id ?? options[1]?.shift_id ?? '')
  const [result, setResult] = useState<[Analysis, Analysis] | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  async function compare() {
    setBusy(true)
    setErr(null)
    try {
      const [first, second] = await Promise.all([
        api.get<Analysis>(orgUrl(org, `/shifts/${a}/analysis`)),
        api.get<Analysis>(orgUrl(org, `/shifts/${b}/analysis`)),
      ])
      setResult([first, second])
      const next = new URLSearchParams(search)
      next.set('a', a)
      next.set('b', b)
      setSearch(next, { replace: true })
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'Не удалось сравнить.')
    } finally {
      setBusy(false)
    }
  }

  const label = (s: Summary['all_shifts'][number]) => `${s.machine} · ${s.shift} · ${date(s.date)}`
  const sameProduct = result && result[0].context.product === result[1].context.product

  return (
    <section className="panel">
      <h2>Сравнение смен</h2>
      <p className="muted">Выберите две смены, чтобы сравнить показатели выпуска, OEE и остановок.</p>
      <div className="import-row">
        {[
          [a, setA, 'Первая смена'],
          [b, setB, 'Вторая смена'],
        ].map(([val, set, lbl]) => (
          <label key={lbl as string} className="select select-icon">
            <span className="sr-only">{lbl as string}</span>
            <IconMachine width={18} height={18} />
            <select
              value={val as string}
              onChange={(e) => {
                ;(set as (v: string) => void)(e.target.value)
                setResult(null)
              }}
            >
              {options.map((s) => (
                <option key={s.shift_id} value={s.shift_id}>
                  {label(s)}
                </option>
              ))}
            </select>
          </label>
        ))}
        <button className="btn btn-primary" onClick={compare} disabled={busy || !a || !b || a === b}>
          {busy ? 'Сравнение…' : 'Сравнить смены'}
        </button>
      </div>
      {a === b && <p className="muted small">Выберите две разные смены.</p>}
      {err && <div className="alert alert-error">{err}</div>}
      {result && (
        <>
          {!sameProduct && (
            <div className="alert alert-info small">
              Изделия разные ({result[0].context.product} и {result[1].context.product}): штуки и время цикла не
              сопоставимы напрямую, сравнивайте доли — выполнение, A, P, Q, OEE и минуты простоя.
            </div>
          )}
          <table className="table compact compare-table">
            <thead>
              <tr>
                <th>Показатель</th>
                {result.map((r) => (
                  <th key={r.context.shift_id} className="num">
                    <button className="link" onClick={() => onOpen(r.context.shift_id)}>
                      {r.context.machine} · {r.context.shift}
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {ROWS.map(([lbl, get]) => (
                <tr key={lbl}>
                  <td>{lbl}</td>
                  {result.map((r) => (
                    <td key={r.context.shift_id} className="num">
                      {get(r)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          <div className="footnote">Источник: {source}. Неизвестные значения показаны «—», а не нулём.</div>
        </>
      )}
    </section>
  )
}

/** Строки таблицы сравнения; все числа — с сервера, здесь только форматирование. */
const ROWS: [string, (a: Analysis) => string][] = [
  ['Дата', (a) => date(a.context.date)],
  ['Изделие', (a) => a.context.product],
  [
    'Идеальный цикл × гнёзда',
    (a) => `${a.metrics.ideal_cycle_s} с × ${a.metrics.active_cavities} = ${a.metrics.ideal_seconds_per_unit} с/шт`,
  ],
  [
    'Данные',
    (a) =>
      a.metrics.complete
        ? 'Полные'
        : a.metrics.open
          ? 'Смена идёт'
          : `Частичные, покрытие ${pct(a.metrics.coverage, 1)}`,
  ],
  ['Плановое время', (a) => minutes(a.metrics.planned_seconds)],
  ['Работа', (a) => minutes(a.metrics.run_seconds)],
  ['Простой', (a) => minutes(a.metrics.stop_seconds)],
  ['Нет связи', (a) => minutes(a.metrics.no_signal_seconds)],
  ['Произведено, шт', (a) => int(a.metrics.produced)],
  ['Брак, шт', (a) => int(a.metrics.rejected)],
  ['Годные / задание', (a) => `${int(a.metrics.good)} / ${int(a.metrics.target_good)}`],
  ['Выполнение задания', (a) => pct(a.metrics.fulfillment, 1)],
  ['Доступность A', (a) => pct(a.metrics.availability, 1)],
  ['Производительность P', (a) => pct(a.metrics.performance, 1)],
  ['Качество Q', (a) => pct(a.metrics.quality, 1)],
  ['OEE', (a) => pct(a.metrics.oee, 1)],
  ['Остановок', (a) => String(a.events.length)],
  ['Эпизодов замедления', (a) => String(a.episodes.length)],
  ['Потеря темпа от замедлений, шт', (a) => (a.metrics.losses ? int(a.metrics.losses.slowdown_units) : '—')],
]
