/**
 * Раздел «Аналитика» — `/analytics?source=…[&machine=…]`: дашборд периода и связи показателей по сменам.
 * Сверху дашборд (`GET analytics/dashboard`, блоки — analytics/DashboardBlocks.tsx): итоги, причины остановок,
 * когда стоим, тренд и карточки станков — порядок «что не так → почему → когда → где». Ниже, для
 * углублённого разбора, — связи показателей (`GET analytics/correlations`): выборка смен, сильные связи, матрица.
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
import { Empty, PageState } from './common'
import { ScreenExplain } from './ai/AiExplain'
import { CorrelationLegend, CorrelationMatrix } from './analytics/CorrelationMatrix'
import { CausePareto, DashboardKpis, MachineCards, ShiftTrend, StopHeatmap } from './analytics/DashboardBlocks'
import { ReportDialog } from './analytics/ReportDialog'
import { aiConfigured, canExplainAny } from '../shared/aiExplanation'
import type { AnalyticsDashboard } from './analytics/dashboard'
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
  const board = useAsync(
    () => api.get<AnalyticsDashboard>(orgUrl(org!, `/analytics/dashboard${qs({ source, machine })}`)),
    [org, source, machine],
  )
  // отчёт ИИ — окно поверх дашборда; закрытие возвращает на ту же страницу без перезагрузки данных
  const [reportOpen, setReportOpen] = useState(false)
  const canReport = canExplainAny(caps) && aiConfigured(caps)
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
          <div className="subtitle">Что не так за период, почему, когда и на каком станке</div>
        </div>
        <div className="pickers">
          <label className="select">
            <span className="sr-only">Станок</span>
            <select value={machine ?? ''} onChange={(e) => pickMachine(e.target.value)}>
              <option value="">Все станки</option>
              {(r?.machines ?? board.data?.machines ?? []).map((m) => (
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
      {/* ответ показываем только для текущего выбора: при смене станка старые числа не остаются на экране */}
      {!board.loading && !board.error && board.data?.source === source && board.data.machine === machine ? (
        board.data.shifts.length === 0 ? (
          <Empty title="Нет смен для анализа" text="Выберите другой источник или станок." />
        ) : (
          <>
            <DashboardKpis totals={board.data.totals} />
            <div className="dash-ai-bar">
              {canExplainAny(caps) && (
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => setReportOpen(true)}
                  disabled={!canReport}
                  title={canReport ? 'Подробный отчёт с графиками и цифрами; можно скачать в Word' : undefined}
                >
                  Собрать отчёт ИИ (Word)
                </button>
              )}
              {/* ИИ пересказывает этот же дашборд словами и ведёт к сменам; числа подставляет сервер */}
              <ScreenExplain
                url={orgUrl(org!, `/analytics/explanation${qs({ source, machine })}`)}
                source={source}
                ariaLabel="Пояснение ИИ по аналитике"
                machine={machine ?? undefined}
              />
            </div>
            {reportOpen && (
              <ReportDialog
                org={org!}
                source={source}
                machine={machine}
                board={board.data}
                onClose={() => setReportOpen(false)}
              />
            )}
            <div className="dash-row">
              <CausePareto machine={machine} items={board.data.pareto.items} source={source} />
              <ShiftTrend shifts={board.data.shifts} />
            </div>
            <StopHeatmap board={board.data} source={source} />
            <MachineCards cards={board.data.machine_cards} source={source} />
          </>
        )
      ) : (
        <PageState error={board.error} onRetry={() => void board.reload()} />
      )}
      <div className="dash-section">
        <h2>Связи показателей</h2>
        <p className="muted">
          Для углублённого разбора: какие показатели смен меняются вместе. Нажмите ячейку матрицы, чтобы увидеть смены.
        </p>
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
  return (
    <>
      {/* основа расчёта связей — строкой, а не вторым рядом KPI: на странице один ряд итогов (дашборд выше).
          shifts_used / shifts_excluded / excluded_reasons — сервер (app/reporting/correlations.py) */}
      <p className="corr-basis">
        <b>
          Смен в расчёте: {used} из {used + excluded}.
        </b>{' '}
        {excluded > 0
          ? `Не вошли ${excluded} ${plural(excluded, 'смена', 'смены', 'смен')}: их показатели неизвестны (${reasons
              .map(([code, n]) => `${incompleteTitle(code)} — ${n}`)
              .join(', ')}).`
          : used > 0
            ? 'Все смены полные.'
            : 'В выборке пока нет смен.'}
      </p>
      {report.shifts && (
        <section className="panel" aria-labelledby="sample-heading">
          <h2 id="sample-heading" ref={heading} tabIndex={-1}>
            {pair ? 'Смены для выбранной пары' : 'Смены в расчёте связей'}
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
