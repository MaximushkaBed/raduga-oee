/**
 * Раздел «Аналитика» — `/analytics?source=…[&machine=…]`: матрица корреляций показателей по сменам.
 * Данные: `GET analytics/correlations` (docs/architecture/README.md, «Матрица корреляций»).
 *
 * Правила: в расчёт входят только полные смены — сколько исключено и почему, сказано над картой;
 * коэффициент по малому числу смен сервер не выдаёт; пары, связанные формулой, помечены, чтобы
 * ожидаемая связь не выглядела находкой. Корреляция — не причина, это написано под картой.
 */
import { useSearchParams } from 'react-router-dom'
import { Shell } from '../app/Shell'
import { useSession, useSourceParam } from '../app/session'
import { api, orgUrl, qs } from '../shared/api'
import { incompleteTitle } from '../shared/incomplete'
import { plural } from '../shared/plural'
import { useAsync } from '../shared/useAsync'
import { PageState } from './common'
import { CorrelationLegend, CorrelationMatrix } from './analytics/CorrelationMatrix'
import { formatR, strongPairs, STRONG, type CorrelationReport } from './analytics/correlations'

export function AnalyticsPage() {
  const { org, caps } = useSession()
  const [search, setSearch] = useSearchParams()
  const source = useSourceParam(search)
  const machine = search.get('machine')
  const report = useAsync(
    () => api.get<CorrelationReport>(orgUrl(org!, `/analytics/correlations${qs({ source, machine })}`)),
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
          <div className="subtitle">Какие показатели смен меняются вместе · коэффициент Пирсона</div>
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
          <span className="source-chip" title="Источник данных">
            <i /> {sourceTitle}
          </span>
        </div>
      </div>
      {r ? <Report report={r} /> : <PageState error={report.error} onRetry={() => void report.reload()} />}
    </Shell>
  )
}

function Report({ report }: { report: CorrelationReport }) {
  const used = report.shifts_used
  const reasons = Object.entries(report.excluded_reasons)
  const strong = strongPairs(report)
  return (
    <>
      <p className="corr-basis">
        По {used} {plural(used, 'полной смене', 'полным сменам', 'полным сменам')}.
        {report.shifts_excluded > 0 && (
          <>
            {' '}
            Не вошли {report.shifts_excluded} {plural(report.shifts_excluded, 'смена', 'смены', 'смен')}: их показатели
            неизвестны ({reasons.map(([code, n]) => `${incompleteTitle(code)} — ${n}`).join(', ')}).
          </>
        )}
      </p>
      {used < report.min_shifts && (
        <div className="alert alert-info">
          Для коэффициента нужно не меньше {report.min_shifts} полных смен. Выберите все станки или другой источник —
          например, прогон сценария на 21 день.
        </div>
      )}
      <section className="panel" aria-labelledby="corr-strong">
        <h2 id="corr-strong">Сильные связи</h2>
        {strong.length === 0 ? (
          <p className="muted">Связей сильнее {formatR(STRONG)} среди пар, не связанных формулой, нет.</p>
        ) : (
          <ul className="corr-strong">
            {strong.map(({ a, b, cell }) => (
              <li key={`${a.key}-${b.key}`}>
                <b>
                  {a.title} и {b.title}
                </b>{' '}
                — {cell.r > 0 ? 'растут вместе' : 'один растёт, другой падает'}: r = {formatR(cell.r)}, {cell.n}{' '}
                {plural(cell.n, 'смена', 'смены', 'смен')}
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="panel" aria-labelledby="corr-matrix">
        <h2 id="corr-matrix">Матрица корреляций</h2>
        <CorrelationMatrix report={report} />
        <CorrelationLegend />
        <p className="footnote">
          Корреляция показывает, что показатели меняются вместе, а не что один вызывает другой. При малом числе смен
          даже сильная связь может быть случайной — проверьте её на сменах.
        </p>
      </section>
    </>
  )
}
