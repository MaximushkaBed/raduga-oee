/**
 * Экран 01 «Обзор смены» — `/shifts/:shiftId?source=…&tab=cycles|states|output&episode=N`.
 * Данные: `GET /shifts/{id}/analysis` (показатели, циклы, состояния, эпизоды, остановки — всё считает сервер).
 *
 * Правила экрана:
 * - неизвестное показывается «—», не 0: при неполных данных OEE, выполнение и структура потерь не выводятся;
 * - линия циклов рвётся там, где циклов нет (STOP, BREAK, NO_SIGNAL), «нет связи» — штриховка с подписью;
 * - идущая смена (эмулятор) опрашивается каждые 2 с, закрытая — загружается один раз;
 * - вкладка и выбранный эпизод хранятся в адресе, чтобы «назад» с экранов 03/04 возвращал то же состояние;
 * - янтарный участок ведёт на 04, строка остановки — на 03, «Что, если…» — на 11.
 */
import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { Shell } from '../app/Shell'
import { useSession, useSourceParam } from '../app/session'
import { api, orgUrl, qs } from '../shared/api'
import { CATEGORY_TITLES, date, int, minutes, pct, range, timeSec } from '../shared/format'
import { IconArrow, IconChevron, IconSpark } from '../shared/icons'
import type { Analysis, EventRow } from '../shared/types'
import { useAsync } from '../shared/useAsync'
import { CyclesChart, OutputChart, shiftChartProps, StateBar, StateLegend } from './charts'
import { ErrorBox, Loading } from './common'
import { ShiftPicker } from './ShiftPicker'

type Tab = 'cycles' | 'states' | 'output'

/** Опрос идущей смены: компромисс между свежестью и нагрузкой (ADR-0012: опрос вместо SSE). */
const LIVE_POLL_MS = 2000

/** Обзор одной смены: показатели OEE, графики, структура потерь и список остановок. */
export function OverviewPage() {
  const { shiftId } = useParams()
  const { org } = useSession()
  const [search, setSearch] = useSearchParams()
  const source = useSourceParam(search)
  const navigate = useNavigate()
  const tab = (search.get('tab') as Tab) || 'cycles'
  const [episode, setEpisode] = useState<number | null>(search.get('episode') ? Number(search.get('episode')) : null)
  const [showFormula, setShowFormula] = useState(false)
  const {
    data: a,
    error,
    reload,
  } = useAsync(() => api.get<Analysis>(orgUrl(org!, `/shifts/${shiftId}/analysis`)), [org, shiftId])
  const isOpen = a?.status === 'open'
  useEffect(() => {
    // идущая смена (эмулятор или поток): обновляем по мере поступления событий
    if (!isOpen) return
    const timer = setInterval(() => void reload(true), LIVE_POLL_MS)
    return () => clearInterval(timer)
  }, [isOpen, reload])

  // выбранный эпизод следует за адресом (возврат с экрана 04, переход на другую смену)
  useEffect(() => setEpisode(search.get('episode') ? Number(search.get('episode')) : null), [shiftId, search])

  // replace: переключение вкладок не засоряет историю браузера
  const setTab = (nextTab: Tab) => {
    const next = new URLSearchParams(search)
    next.set('tab', nextTab)
    setSearch(next, { replace: true })
  }
  // выбор янтарного участка открывает экран 04; источник передаём дальше, чтобы он не сменился молча
  const selectEpisode = (i: number) => navigate(`/shifts/${shiftId}/cycles${qs({ source, episode: String(i) })}`)

  if (error)
    return (
      <Shell crumbs={['Обзор']}>
        <ErrorBox error={error} />
      </Shell>
    )
  if (!a)
    return (
      <Shell crumbs={['Обзор']}>
        <Loading />
      </Shell>
    )

  const mt = a.metrics
  // секунды простоя по причинам из решений мастера; `total` — сумма, `pending` — остановки ещё без решения
  const cats = a.downtime_by_category_seconds
  const hasUnknown = a.states.some((s) => s.state === 'NO_SIGNAL')

  return (
    <Shell crumbs={['Пластмассы', `Смена ${a.context.shift}`]}>
      <div className="page-head">
        <div>
          <h1>Обзор производства</h1>
          <div className="subtitle">
            Смена {a.context.shift} · {a.status === 'completed' ? 'завершена' : 'идёт'} · {a.context.product}
          </div>
        </div>
        <ShiftPicker
          org={org!}
          source={source}
          current={a.context}
          onPick={(id) => navigate(`/shifts/${id}${qs({ source })}`)}
        />
      </div>

      {mt.open && mt.live && (
        <div className="alert alert-info" role="status">
          <strong>Смена идёт.</strong> Данные на {timeSec(mt.live.as_of)} ({a.context.source_title}); показатели за
          прошедшую часть: доступность {pct(mt.live.availability, 1)}, производительность {pct(mt.live.performance, 1)}.
          Брак, OEE и выполнение задания станут известны в конце смены.
        </div>
      )}
      {!mt.complete && !mt.open && (
        <div className="alert alert-warn" role="status">
          <strong>Неполные данные.</strong>{' '}
          {mt.no_signal_seconds > 0 && (
            <>
              Нет связи {minutes(mt.no_signal_seconds)}, покрытие {pct(mt.coverage, 1)}.{' '}
            </>
          )}
          {mt.quality_scope === 'observed_cycles_only' && (
            <>Сводка качества относится только к зарегистрированным циклам. </>
          )}
          Полный OEE и выполнение задания неизвестны; числа ниже относятся к наблюдаемой части.
        </div>
      )}

      <section className="kpis">
        <div className="kpi">
          <span className="kpi-label">Выполнение задания</span>
          <b className="kpi-value">{pct(mt.fulfillment, 1)}</b>
          <span className="kpi-sub">План {int(mt.target_good)} шт</span>
        </div>
        <div className="kpi">
          <span className="kpi-label">Годные изделия{!mt.complete && ' (наблюдаемые)'}</span>
          <b className="kpi-value">{int(mt.good)}</b>
          <span className="kpi-sub">
            {mt.shortfall != null
              ? mt.shortfall > 0
                ? `Недовыпуск ${int(mt.shortfall)} шт`
                : `Перевыпуск ${int(mt.overrun)} шт`
              : 'Недовыпуск не установлен'}
          </span>
        </div>
        <div className="kpi">
          {/* формулу раскрываем только при полных данных: из неизвестного OEE её не собрать */}
          <button
            className="kpi-button"
            onClick={() => setShowFormula((v) => !v)}
            aria-expanded={showFormula}
            disabled={!mt.complete}
          >
            <span className="kpi-label">OEE</span>
            <b className="kpi-value">{pct(mt.oee)}</b>
            <span className="kpi-sub">
              {mt.complete
                ? `${pct(mt.availability, 1)} × ${pct(mt.performance)} × ${pct(mt.quality)}`
                : 'нет полного покрытия'}
            </span>
          </button>
        </div>
        <div className="kpi">
          <span className="kpi-label">Брак</span>
          <b className="kpi-value">{int(mt.rejected)} шт</b>
          <span className="kpi-sub">{mt.produced ? `${pct((mt.rejected ?? 0) / mt.produced)} выпуска` : '—'}</span>
        </div>
      </section>

      {showFormula && mt.complete && (
        <section className="formula" aria-label="Расчёт OEE">
          <div>
            <b>Доступность A</b> = время работы / плановое время = {minutes(mt.run_seconds)} /{' '}
            {minutes(mt.planned_seconds)} = {pct(mt.availability, 1)}
          </div>
          <div>
            <b>Производительность P</b> = произведено × идеальное время на изделие / время работы = {int(mt.produced)}{' '}
            шт × {mt.ideal_seconds_per_unit} с / {int(mt.run_seconds)} с = {pct(mt.performance, 1)}
            <span className="muted">
              {' '}
              (цикл {mt.ideal_cycle_s} с, гнёзд {mt.active_cavities})
            </span>
          </div>
          <div>
            <b>Качество Q</b> = годные / произведено = {int(mt.good)} / {int(mt.produced)} = {pct(mt.quality, 1)}
          </div>
          <div>
            <b>OEE</b> = A × P × Q = годные × {mt.ideal_seconds_per_unit} с / {int(mt.planned_seconds)} с ={' '}
            {pct(mt.oee, 1)}
          </div>
        </section>
      )}

      <section className="grid-2">
        <div className="panel">
          <h2>Длительность цикла</h2>
          <div className="tabs" role="tablist">
            {(
              [
                ['cycles', 'Циклы'],
                ['states', 'Ход смены'],
                ['output', 'Выпуск'],
              ] as [Tab, string][]
            ).map(([k, label]) => (
              <button
                key={k}
                role="tab"
                aria-selected={tab === k}
                className={tab === k ? 'tab active' : 'tab'}
                onClick={() => setTab(k)}
              >
                {label}
              </button>
            ))}
          </div>
          {tab === 'cycles' && (
            <>
              <CyclesChart {...shiftChartProps(a)} selected={episode} onSelect={selectEpisode} />
              <div className="muted small">
                {a.episodes.length > 0
                  ? `${a.episodes.length} участка замедления — выберите участок на графике`
                  : 'Замедлений не найдено'}
              </div>
            </>
          )}
          {tab === 'states' && (
            <div className="states-tab">
              <StateBar states={a.states} start={a.context.start} end={a.context.end} showTimes height={34} />
              <table className="table compact">
                <thead>
                  <tr>
                    <th>Интервал</th>
                    <th>Состояние</th>
                    <th>Длительность</th>
                    <th>Запись</th>
                  </tr>
                </thead>
                <tbody>
                  {a.states.map((s) => (
                    <tr key={s.record_id}>
                      <td>{range(s.start, s.end)}</td>
                      <td>
                        {s.state === 'NO_SIGNAL'
                          ? 'Нет связи (неизвестно)'
                          : { RUN: 'Работа', STOP: 'Остановка', BREAK: 'Перерыв' }[s.state]}
                      </td>
                      <td>{minutes((new Date(s.end).getTime() - new Date(s.start).getTime()) / 1000)}</td>
                      <td className="muted">{s.record_id}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {tab === 'output' && (
            <>
              <OutputChart a={a} />
              <div className="muted small">
                Линия — произведено по сигналам циклов, включая брак. Брак известен только из сводки качества за{' '}
                {mt.quality_scope === 'whole_shift' ? 'смену' : 'наблюдаемые циклы'} и по циклам не распределяется.
              </div>
            </>
          )}
          <div className="statebar-wrap">
            <StateBar states={a.states} start={a.context.start} end={a.context.end} />
            <StateLegend withUnknown={hasUnknown} />
          </div>
        </div>

        <aside className="panel side">
          {a.episodes.length > 0 && (
            <div className="attention">
              <div className="eyebrow">Требует внимания</div>
              <h3>{a.status === 'completed' ? 'В смене было замедление' : 'Станок работает. Темп снижается.'}</h3>
              <p>
                {/* как в макете: четыре участка — словом («на четырёх участках»), иначе числом */}
                {Math.round(a.episodes[0].avg_duration_s)} с вместо {mt.ideal_cycle_s} с на{' '}
                {a.episodes.length === 4 ? 'четырёх' : a.episodes.length} участк{a.episodes.length === 1 ? 'е' : 'ах'}{' '}
                смены, пока станок работал.
              </p>
              <button className="link" onClick={() => selectEpisode(1)}>
                Разобрать замедления <IconArrow />
              </button>
              {mt.complete && (
                <Link className="link what-if" to={`/scenarios/compare${qs({ source, shift: shiftId })}`}>
                  Что, если убрать замедления? <IconArrow />
                </Link>
              )}
            </div>
          )}
          {mt.losses ? (
            <div className="losses">
              <h3>Структура потерь</h3>
              <div className="muted small">К максимуму {int(mt.losses.max_units)} шт</div>
              <LossBar l={mt.losses} />
              <dl>
                <div>
                  <dt>
                    <i className="dot dot-stop" /> Остановки
                  </dt>
                  <dd>{int(mt.losses.stops_units)} шт</dd>
                </div>
                <div>
                  <dt>
                    <i className="dot dot-slow" /> Замедления
                  </dt>
                  <dd>{int(mt.losses.slowdown_units)} шт</dd>
                </div>
                <div>
                  <dt>
                    <i className="dot dot-scrap" /> Брак
                  </dt>
                  <dd>{int(mt.losses.scrap_units)} шт</dd>
                </div>
                <div className="total">
                  <dt>Всего</dt>
                  <dd>{int(mt.losses.total_units)} шт</dd>
                </div>
              </dl>
            </div>
          ) : (
            <div className="losses">
              <h3>Структура потерь</h3>
              <p className="muted">
                Не рассчитывается: в смене есть неизвестные интервалы или неполная сводка качества.
              </p>
            </div>
          )}
        </aside>
      </section>

      <section className="panel">
        <div className="panel-head">
          <h2>
            Остановки <span className="count">{a.events.length}</span>
          </h2>
          <Link to={`/events${qs({ source, shift: a.context.shift_id, status: 'all' })}`} className="link">
            Все события <IconArrow />
          </Link>
        </div>
        {a.events.length === 0 ? (
          <p className="muted">Остановок в смене нет.</p>
        ) : (
          <table className="table clickable">
            <thead>
              <tr>
                <th>Интервал</th>
                <th>Длительность</th>
                <th>Вероятная причина</th>
                <th>Решение</th>
                <th aria-label="Открыть" />
              </tr>
            </thead>
            <tbody>
              {a.events.map((e) => (
                <tr key={e.id} onClick={() => navigate(`/events/${e.id}${qs({ source, shift: a.context.shift_id })}`)}>
                  <td>
                    <Link to={`/events/${e.id}${qs({ source, shift: a.context.shift_id })}`}>
                      {range(e.start, e.end)}
                    </Link>
                  </td>
                  <td>{minutes(e.duration_seconds)}</td>
                  <td>
                    <AiCell e={e} />
                  </td>
                  <td>
                    <DecisionCell e={e} />
                  </td>
                  <td className="chev">
                    <IconChevron />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <div className="footnote">
          {minutes(mt.planned_seconds)} план · {minutes(mt.run_seconds)} работа · {minutes(mt.stop_seconds)} простой
          {mt.no_signal_seconds > 0 && <> · {minutes(mt.no_signal_seconds)} нет связи</>}
          {cats.total > 0 && (
            <>
              {' '}
              · по причинам:{' '}
              {Object.entries(CATEGORY_TITLES)
                .filter(([k]) => cats[k] > 0)
                .map(([k, t]) => `${t} ${minutes(cats[k])}`)
                .concat(cats.pending > 0 ? [`на проверке ${minutes(cats.pending)}`] : [])
                .join(', ')}
            </>
          )}
        </div>
        <div className="footnote">
          {a.context.source_title} · {date(a.context.date)} · время местное (UTC+05:00)
        </div>
      </section>
    </Shell>
  )
}

/** Полоса структуры потерь: доли остановок, замедлений и брака от суммы потерь. */
function LossBar({ l: losses }: { l: NonNullable<Analysis['metrics']['losses']> }) {
  // `|| 1` — без потерь полоса пустая, а не NaN%
  const total = losses.total_units || 1
  const share = (units: number) => `${(units / total) * 100}%`
  return (
    <div
      className="lossbar"
      role="img"
      aria-label={`Остановки ${int(losses.stops_units)}, замедления ${int(losses.slowdown_units)}, брак ${int(losses.scrap_units)} шт`}
    >
      <span className="dot-stop" style={{ width: share(losses.stops_units) }} />
      <span className="dot-slow" style={{ width: share(losses.slowdown_units) }} />
      <span className="dot-scrap" style={{ width: share(losses.scrap_units) }} />
    </div>
  )
}

/** Ячейка «Вероятная причина»: состояние анализа ИИ или предложенная категория (это не решение). */
export function AiCell({ e }: { e: EventRow }) {
  const as = e.assessment
  if (!as) return <span className="muted">Анализ не выполнен</span>
  if (as.status === 'running') return <span className="muted">Анализ выполняется…</span>
  if (as.status === 'error') return <span className="text-stop">Ошибка анализа</span>
  if (as.status === 'insufficient_evidence') return <span className="muted">Недостаточно свидетельств</span>
  return (
    <span className="ai-cell">
      <IconSpark width={16} height={16} /> {as.category_title ?? '—'}
      {as.status === 'needs_clarification' && <span className="muted"> · нужно уточнить</span>}
    </span>
  )
}

/**
 * Ячейка «Решение»: категория мастера, «нужен пересмотр» (после решения появились новые свидетельства),
 * «нужно уточнить» или «на проверке».
 */
export function DecisionCell({ e }: { e: EventRow }) {
  if (e.decision && e.review_status === 'needs_review')
    return (
      <span className="status status-warn" title="После решения появились новые свидетельства">
        <i /> {e.decision.category_title} · нужен пересмотр
      </span>
    )
  if (e.decision)
    return (
      <span className="status status-ok">
        <i /> {e.decision.category_title}
      </span>
    )
  if (e.review_status === 'needs_clarification')
    return (
      <span className="status status-warn">
        <i /> Нужно уточнить
      </span>
    )
  return (
    <span className="status status-pending">
      <i /> На проверке
    </span>
  )
}
