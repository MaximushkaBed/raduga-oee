/**
 * Раздел «Аналитика» — `/analytics?source=…[&machine=…]`: матрица корреляций показателей по сменам.
 * Данные: `GET analytics/correlations` (docs/architecture/README.md, «Матрица корреляций»).
 *
 * Правила: в расчёт входят только полные смены — сколько исключено и почему, сказано над картой;
 * коэффициент по малому числу смен сервер не выдаёт; пары, связанные формулой, помечены, чтобы
 * ожидаемая связь не выглядела находкой. Корреляция — не причина, это написано под картой.
 */
import { useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Shell } from '../app/Shell'
import { useSession, useSourceParam } from '../app/session'
import { api, orgUrl, qs } from '../shared/api'
import { incompleteTitle } from '../shared/incomplete'
import { plural } from '../shared/plural'
import { useAsync } from '../shared/useAsync'
import { PageState } from './common'
import { CorrelationLegend, CorrelationMatrix } from './analytics/CorrelationMatrix'
import { ShiftSample } from './analytics/ShiftSample'
import { formatR, strongPairs, STRONG, type CorrelationReport } from './analytics/correlations'

export function AnalyticsPage() {
  const { org, caps } = useSession()
  const [search, setSearch] = useSearchParams()
  const source = useSourceParam(search)
  const machine = search.get('machine')
  const report = useAsync(
    () =>
      api.get<CorrelationReport>(
        orgUrl(org!, `/analytics/correlations${qs({ source, machine, include_shifts: 'true' })}`),
      ),
    [org, source, machine],
  )
  const sourceTitle = caps?.sources.find((s) => s.slug === source)?.title ?? source

  function pickMachine(value: string) {
    const next = new URLSearchParams(search)
    if (value) next.set('machine', value)
    else next.delete('machine')
    setSearch(next, { replace: true })
  }

  const r = report.data
  return (
    <Shell crumbs={['Аналитика']}>
      <div className="page-head">
        <div>
          <h1>Аналитика</h1>
          <div className="subtitle">Выполнение плана, простой и связь показателей по сменам</div>
        </div>
        <div className="pickers">
          <label className="select">
            <span className="sr-only">Станок</span>
            <select value={machine ?? ''} onChange={(e) => pickMachine(e.target.value)}>
              <option value="">Все станки</option>
              {(r?.machines ?? []).map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </label>
          {(caps?.sources.length ?? 0) > 1 ? (
            <label className="select">
              <span className="sr-only">Источник данных</span>
              <select
                value={source}
                onChange={(e) => {
                  const next = new URLSearchParams(search)
                  next.set('source', e.target.value)
                  next.delete('machine')
                  setSearch(next)
                }}
              >
                {caps?.sources.map((item) => (
                  <option key={item.slug} value={item.slug}>
                    {item.title}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <span className="source-chip" title="Источник данных">
              <i /> {sourceTitle}
            </span>
          )}
        </div>
      </div>
      {!report.loading && !report.error && r && r.source === source && r.machine === machine ? (
        <Report key={JSON.stringify([source, machine])} report={r} />
      ) : (
        <PageState error={report.error} onRetry={() => void report.reload()} />
      )}
    </Shell>
  )
}

function Report({ report }: { report: CorrelationReport }) {
  const [pair, setPair] = useState<[number, number] | null>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  function selectPair(a: number, b: number) {
    setPair([a, b])
    heading.current?.focus()
  }
  const used = report.shifts_used
  const excluded = report.shifts_excluded
  const reasons = Object.entries(report.excluded_reasons)
  const strong = strongPairs(report)
  const machines = report.machine ? 1 : report.machines.length
  return (
    <>
      {/* основа расчёта — тем же рядом карточек, что на обзоре смены: сколько смен вошло, сколько связей, станков */}
      <section className="kpis kpis-3 corr-kpis">
        {/* shifts_used / shifts_excluded / excluded_reasons — сервер (app/reporting/correlations.py):
            в расчёт идут только полные смены, у неполных показатели неизвестны */}
        <div className={`kpi${excluded > 0 ? ' kpi-warm' : ''}`}>
          <span className="kpi-label">Смен в расчёте</span>
          <b className="kpi-value">
            {used} из {used + excluded}
          </b>
          <span className="kpi-sub">
            {excluded > 0
              ? `Не вошли ${excluded} ${plural(excluded, 'смена', 'смены', 'смен')}: их показатели неизвестны (${reasons
                  .map(([code, n]) => `${incompleteTitle(code)} — ${n}`)
                  .join(', ')})`
              : 'все смены полные'}
          </span>
        </div>
        <div className="kpi">
          <span className="kpi-label">Сильных связей</span>
          <b className="kpi-value">{used >= report.min_shifts ? strong.length : '—'}</b>
          <span className="kpi-sub">|r| от {formatR(STRONG)}, без пар, связанных формулой</span>
        </div>
        <div className="kpi">
          <span className="kpi-label">Станков</span>
          <b className="kpi-value">{machines}</b>
          <span className="kpi-sub">{report.machine ?? 'все станки источника'}</span>
        </div>
      </section>
      {report.shifts && (
        <section className="panel" aria-labelledby="sample-heading">
          <h2 id="sample-heading" ref={heading} tabIndex={-1}>
            {pair ? 'Смены для выбранной пары' : 'Выполнение плана по сменам'}
          </h2>
          <ShiftSample
            key={pair?.join('-') ?? 'plan'}
            report={report}
            shifts={report.shifts}
            pair={pair}
            onReset={() => setPair(null)}
          />
        </section>
      )}
      {used < report.min_shifts && (
        <div className="alert alert-info">
          Для коэффициента нужно не меньше {report.min_shifts} полных смен. Выберите все станки или другой источник —
          например, прогон сценария на 21 день.
        </div>
      )}
      {used >= report.min_shifts && (
        <section className="panel" aria-labelledby="corr-strong">
          <h2 id="corr-strong">Сильные связи</h2>
          {strong.length === 0 ? (
            <p className="muted">Связей сильнее {formatR(STRONG)} среди пар, не связанных формулой, нет.</p>
          ) : (
            // таблица как список смен: кромка и плашка — направление связи теми же цветами, что ячейки матрицы
            <table className="table shift-table corr-pairs">
              <thead>
                <tr>
                  <th>Пара показателей</th>
                  <th>Как меняются</th>
                  <th className="num">r</th>
                  <th className="num">Смен</th>
                </tr>
              </thead>
              <tbody>
                {strong.map(({ a, b, cell }) => {
                  const dir = cell.r > 0 ? 'pos' : 'neg'
                  return (
                    <tr key={`${a.key}-${b.key}`} className={`corr-pair-${dir}`}>
                      <td>
                        <b>
                          {a.title} и {b.title}
                        </b>
                      </td>
                      <td>
                        <span className={`corr-dir corr-dir-${dir}`}>
                          {cell.r > 0 ? 'растут вместе' : 'один растёт, другой падает'}
                        </span>
                      </td>
                      <td className="num">{formatR(cell.r)}</td>
                      <td className="num">{cell.n}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          )}
        </section>
      )}
      <section className="panel" aria-labelledby="corr-matrix">
        <h2 id="corr-matrix">Матрица корреляций</h2>
        <CorrelationMatrix report={report} onSelect={report.shifts && report.shifts.length ? selectPair : undefined} />
        <CorrelationLegend />
        <p className="footnote">
          Корреляция показывает, что показатели меняются вместе, а не что один вызывает другой. При малом числе смен
          даже сильная связь может быть случайной — проверьте её на сменах.
        </p>
      </section>
    </>
  )
}
