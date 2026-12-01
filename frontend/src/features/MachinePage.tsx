/**
 * Экран «Станок» — `/machines/:machine?source=…`: все смены станка внахлёст, чтобы увидеть повторения
 * (например, связь стабильно пропадает на 5-м часу смены). Данные: `GET machines/{machine}/history`
 * (docs/architecture/README.md, «История станка»).
 *
 * Сверху — находки сервера с числом смен рядом; ниже — наложение смен, часы смены, наложение циклов
 * и история смен со ссылками в разбор. Находка — закономерность, а не причина: так и подписано.
 */
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { machinesTitle } from '../app/landing'
import { Shell } from '../app/Shell'
import { useSession, useSourceParam } from '../app/session'
import { api, orgUrl, qs } from '../shared/api'
import { date, pct } from '../shared/format'
import { plural } from '../shared/plural'
import { useAsync } from '../shared/useAsync'
import { Empty, PageState } from './common'
import { RepairSummary } from './events/RepairOrders'
import { StopCauses } from './machine/StopCauses'
import { CycleOverlay, HourBars, ShiftRaster } from './machine/MachineCharts'
import { MachineExplanation } from './machine/MachineExplanation'
import { FEW_SHIFTS, findingText, type MachineHistory } from './machine/history'
import { OutputBar, TonePill } from './shifts/cells'
import { hasResult, shiftTone } from './shifts/tone'

export function MachinePage() {
  const { machine = '' } = useParams()
  const { org, caps } = useSession()
  const [search] = useSearchParams()
  const source = useSourceParam(search)
  const navigate = useNavigate()
  const h = useAsync(
    () => api.get<MachineHistory>(orgUrl(org!, `/machines/${encodeURIComponent(machine)}/history${qs({ source })}`)),
    [org, machine, source],
  )
  // у оператора и технолога крошка ведёт на их рабочий экран «Мои станки»; у остальных «Станки» и есть
  // эта история (MachinesPage сразу открывает станок), поэтому крошка — просто подпись
  const title = machinesTitle(caps?.roles)
  const crumbs = [
    title === 'Мои станки' ? (
      <Link key="m" to={`/machines${qs({ source, machine })}`}>
        {title}
      </Link>
    ) : (
      title
    ),
    machine,
  ]
  const shiftUrl = (id: string) => `/shifts/${id}${qs({ source })}`
  const go = (m: string, s: string) => navigate(`/machines/${encodeURIComponent(m)}${qs({ source: s })}`)

  if (h.error || !h.data || h.data.machine !== machine || h.data.source !== source)
    return (
      <Shell crumbs={crumbs}>
        <PageState error={h.error} onRetry={() => void h.reload()} />
      </Shell>
    )
  const d = h.data
  const n = d.shifts.length
  return (
    <Shell crumbs={crumbs}>
      <div className="page-head">
        <div>
          <h1>Станок {d.machine}</h1>
          <div className="subtitle">
            История смен внахлёст · {n} {plural(n, 'смена', 'смены', 'смен')} ·{' '}
            {caps?.sources.find((s) => s.slug === source)?.title ?? source}
          </div>
        </div>
        <div className="pickers">
          <label className="select">
            <span className="sr-only">Станок</span>
            <select value={d.machine} onChange={(e) => go(e.target.value, source)}>
              {d.machines.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </label>
          {(caps?.sources.length ?? 0) > 1 && (
            <label className="select">
              <span className="sr-only">Источник данных</span>
              <select value={source} onChange={(e) => go(d.machine, e.target.value)}>
                {caps!.sources.map((s) => (
                  <option key={s.slug} value={s.slug}>
                    {s.title}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      </div>

      {n === 0 ? (
        <Empty title="Смен нет" text="У этого станка нет смен в выбранном источнике — выберите другой источник." />
      ) : (
        <>
          <section className="panel" aria-labelledby="machine-findings">
            <h2 id="machine-findings">Что повторяется</h2>
            {d.findings.length === 0 ? (
              <p className="muted">
                Явных повторений по часам смены нет: остановки и потери связи не собираются в одно время.
              </p>
            ) : (
              <ul className="machine-findings">
                {d.findings.map((f) => (
                  <li key={f.state} className={`finding finding-${f.state}`}>
                    {findingText(f)}
                  </li>
                ))}
              </ul>
            )}
            {n < FEW_SHIFTS && (
              <p className="muted small">
                Смен {n} — это наблюдение, а не правило. На прогоне сценария за 21 день закономерность видна надёжнее.
              </p>
            )}
            <MachineExplanation
              key={JSON.stringify([org, source, machine])}
              machine={machine}
              source={source}
              latest={d.shifts[n - 1]}
            />
          </section>

          {!!d.repairs?.length && (
            <section className="panel" aria-label="История ремонтов">
              <h2>История ремонтов</h2>
              {d.repairs.map((order) => (
                <article key={order.event_id + order.decision_revision}>
                  <RepairSummary order={order} />
                  <Link to={`/events/${order.event_id}${qs({ source, status: 'all' })}`}>Открыть остановку</Link>
                </article>
              ))}
            </section>
          )}
          {d.stop_causes && <StopCauses shifts={d.shifts} causes={d.stop_causes} shiftUrl={shiftUrl} />}

          <section className="panel" aria-labelledby="machine-raster">
            <h2 id="machine-raster">Смены внахлёст</h2>
            <p className="muted small">
              Каждая строка — смена; время отсчитывается от её начала, поэтому дни совпадают по часам.
            </p>
            <ShiftRaster shifts={d.shifts} hours={d.hours} shiftUrl={shiftUrl} />
          </section>

          <div className="grid-2">
            <section className="panel" aria-labelledby="machine-hours">
              <h2 id="machine-hours">Остановки и потеря связи по часам</h2>
              <p className="muted small">Минуты за все выбранные смены. Часы отсчитываются от начала каждой смены.</p>
              <HourBars rows={d.by_hour} findings={d.findings} />
            </section>
            <section className="panel" aria-labelledby="machine-cycles">
              <h2 id="machine-cycles">Цикл по ходу смены</h2>
              <p className="muted small">
                Тонкие линии — смены, толстая — медиана. Пунктир виден при общем нормативе. Средний цикл за{' '}
                {d.cycle_bin_minutes} мин.
              </p>
              <CycleOverlay shifts={d.shifts} profile={d.cycle_profile} hours={d.hours} />
            </section>
          </div>

          <section className="panel" aria-labelledby="machine-shifts">
            <h2 id="machine-shifts">Смены станка</h2>
            <div className="summary-scroll">
              <table className="table shift-table">
                <thead>
                  <tr>
                    <th>Смена</th>
                    <th>Выпуск к заданию</th>
                    <th className="num">OEE</th>
                  </tr>
                </thead>
                <tbody>
                  {d.shifts.map((s) => {
                    const tone = shiftTone(s)
                    return (
                      <tr key={s.shift_id} className={`tone-row ${tone}`}>
                        <td>
                          <Link to={shiftUrl(s.shift_id)}>
                            <b>{s.shift}</b>
                          </Link>{' '}
                          <span className="muted small">
                            {date(s.date)} · {s.product}
                          </span>
                          <div>
                            <TonePill tone={tone} />
                          </div>
                        </td>
                        <td className="output-cell">
                          <OutputBar good={s.good} target={s.target_good} fulfillment={s.fulfillment} tone={tone} />
                        </td>
                        <td className={`num${hasResult(tone) ? '' : ' muted'}`}>
                          {hasResult(tone) ? pct(s.oee, 1) : 'нет итога'}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </Shell>
  )
}
