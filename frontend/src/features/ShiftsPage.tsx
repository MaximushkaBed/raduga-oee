/**
 * Экран 02 «Смены» — `/shifts?source=…[&until=…][&cmp=…]`.
 * Строки собраны по дням (`shifts/days.ts`): строка — смена одного станка, поэтому в ней сначала станок,
 * а номер смены мелко — иначе «10 смен» читались как 10 рабочих дней.
 * Итог смены — плашкой и цветной кромкой (`shifts/cells.tsx`, как на обзоре); неполная смена — «нет итога»,
 * годные «по учтённой части», а не 0 и не «*».
 * `until` — отсечка истории для ссылки «Исходные наблюдения» с экрана 07. От двух до четырёх смен можно отметить
 * флажками и сравнить в окне (`shifts/selection.ts`, `shifts/ShiftCompareDialog.tsx`); клик по строке
 * по-прежнему открывает смену.
 */
import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { Shell } from '../app/Shell'
import { useSession, useSourceParam } from '../app/session'
import { api, orgUrl, qs } from '../shared/api'
import { date, minutes, pct } from '../shared/format'
import { plural } from '../shared/plural'
import type { ShiftSummary } from '../shared/types'
import { useAsync } from '../shared/useAsync'
import { ErrorBox, Loading } from './common'
import { OutputBar, StopsCell, TonePill } from './shifts/cells'
import { hasResult, shiftTone } from './shifts/tone'
import { ShiftCompareDialog } from './shifts/ShiftCompareDialog'
import { dayNote, groupByDay } from './shifts/days'
import { ShiftFilters } from './shifts/ShiftFilters'
import { clearShiftFilters, filterShifts, hasShiftFilters, type ShiftFilter } from './shifts/filters'
import { COMPARE_MAX, COMPARE_MIN, parseSelection, toggleSelection, withSelection } from './shifts/selection'

/** Таблица смен источника; строка ведёт на обзор смены (экран 01) с тем же источником. */
export function ShiftsPage() {
  const { org, caps } = useSession()
  const [search, setSearch] = useSearchParams()
  const source = useSourceParam(search)
  const navigate = useNavigate()
  const until = search.get('until')
  const machine = search.get('machine')
  const from = search.get('from')
  const to = search.get('to')
  const listUrl = orgUrl(org!, `/shifts${qs({ source, machine, until })}`)
  const { data, error, loading, reload } = useAsync(async () => {
    const response = await api.get<{ data: ShiftSummary[] }>(listUrl)
    return { url: listUrl, rows: response.data }
  }, [listUrl])
  const current = data?.url === listUrl && !error ? data.rows : null
  const rows = filterShifts(current ?? [], search)
  const machineOptions = [
    ...new Set([...(caps?.permissions['production.read']?.machines ?? []), ...(current ?? []).map((r) => r.machine)]),
  ].sort()
  const machines = new Set(rows.map((r) => r.machine))
  const days = groupByDay(rows)
  const incomplete = rows.filter((r) => !r.complete).length
  const selected = parseSelection(search)
  // окно сравнения открывается кнопкой; при смене выбора закрывается, чтобы не подписывать старый результат
  const [comparing, setComparing] = useState<string | null>(null)
  const selectionKey = selected.join(',')
  // последний записанный адрес: при двух быстрых кликах второй видел бы `search` до первого и терял его отметку
  // (функциональный setSearchParams не спасает — react-router передаёт в него тот же устаревший search)
  const latest = useRef(search)
  useEffect(() => {
    latest.current = search
  }, [search])
  const update = (next: URLSearchParams) => {
    latest.current = next
    setSearch(next, { replace: true })
  }
  const select = (id: string) =>
    update(withSelection(latest.current, toggleSelection(parseSelection(latest.current), id)))
  const setFilter = (key: ShiftFilter, value: string) => {
    const next = new URLSearchParams(latest.current)
    if (value) next.set(key, value)
    else next.delete(key)
    update(next)
  }
  const openShift = (id: string) => navigate(`/shifts/${id}${qs({ source })}`)

  return (
    <Shell crumbs={['Смены']}>
      <div className="page-head">
        <div>
          <h1>Смены</h1>
          <div className="subtitle">
            {/* подпись и итог «10 смен · 2 станка» — из ТЗ (screens_and_copy.md); пояснение дописано к ним */}
            Производственные смены и их результаты · строка — смена одного станка
            {/* ДД.ММ ЧЧ:ММ прямо из ISO: сервер отдаёт отсечку уже в местном смещении +05:00 */}
            {until ? ` · история с отсечкой ${until.slice(8, 10)}.${until.slice(5, 7)} ${until.slice(11, 16)}` : ''}
          </div>
        </div>
        {!!caps?.sources.length && (
          <label className="select">
            <span className="sr-only">Источник данных</span>
            <select value={source} onChange={(e) => update(new URLSearchParams({ source: e.target.value }))}>
              {!caps.sources.some((s) => s.slug === source) && <option value={source}>{source}</option>}
              {caps.sources.map((s) => (
                <option key={s.slug} value={s.slug}>
                  {s.title}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      <ShiftFilters
        params={search}
        machines={machineOptions}
        onChange={setFilter}
        onReset={() => update(clearShiftFilters(latest.current))}
      />
      {error && !loading && <ErrorBox error={error} onRetry={() => void reload()} />}
      {!current && (!error || loading) && <Loading />}
      {current && (
        <section className="panel shift-list">
          <div className="panel-head">
            <div className="muted small summary-line" aria-live="polite">
              {rows.length} {plural(rows.length, 'смена', 'смены', 'смен')} · {machines.size}{' '}
              {plural(machines.size, 'станок', 'станка', 'станков')} · {days.length}{' '}
              {plural(days.length, 'день', 'дня', 'дней')} · {incomplete} с неполными данными
            </div>
            <div className="compare-bar">
              <span className="muted small">
                {/* «от 2 до 4» — чтобы было видно, что кнопка ждёт ещё одну отметку, а не сломана */}
                Для сравнения выбрано {selected.length} · от {COMPARE_MIN} до {COMPARE_MAX}
              </span>
              <button
                type="button"
                className="btn btn-primary"
                disabled={selected.length < COMPARE_MIN}
                onClick={() => setComparing(selectionKey)}
              >
                Сравнить
              </button>
            </div>
          </div>
          {rows.length === 0 && (
            <p className="state-box muted" role="status">
              {from && to && from > to
                ? 'Начало периода позже окончания. Проверьте даты.'
                : hasShiftFilters(search)
                  ? 'По выбранным условиям смен нет.'
                  : 'В этом источнике нет доступных смен.'}
            </p>
          )}
          <div className="summary-scroll" hidden={!rows.length}>
            <table className="table clickable shift-table">
              <thead>
                <tr>
                  <th>
                    <span className="sr-only">Выбор для сравнения</span>
                  </th>
                  <th>Станок и смена</th>
                  <th>Выпуск к заданию</th>
                  <th className="num">OEE</th>
                  <th>Данные</th>
                  <th>Остановки</th>
                </tr>
              </thead>
              {days.map((day) => (
                <tbody key={day.date}>
                  {/* заголовок дня: дата и итог — две смены ниже задания в один день видны без подсчёта строк */}
                  <tr className="day-row">
                    <th colSpan={6} scope="rowgroup">
                      {date(day.date)}
                      <span className="muted small"> · {dayNote(day.shifts)}</span>
                    </th>
                  </tr>
                  {day.shifts.map((s) => {
                    const tone = shiftTone(s)
                    return (
                      <tr key={s.id} className={`tone-row ${tone}`} onClick={() => openShift(s.id)}>
                        {/* отметка для сравнения не открывает смену: клик по флажку не всплывает до строки */}
                        <td className="pick" onClick={(e) => e.stopPropagation()}>
                          {/* label на всю ячейку — зона клика больше самого флажка */}
                          <label>
                            <input
                              type="checkbox"
                              aria-label={`Сравнить ${s.external_id} · ${s.machine}`}
                              checked={selected.includes(s.id)}
                              disabled={!selected.includes(s.id) && selected.length >= COMPARE_MAX}
                              onChange={() => select(s.id)}
                            />
                          </label>
                        </td>
                        <td>
                          <Link
                            className="nowrap shift-machine"
                            to={`/machines/${encodeURIComponent(s.machine)}${qs({ source })}`}
                            onClick={(e) => e.stopPropagation()}
                            title="История станка"
                          >
                            {s.machine}
                          </Link>
                          <div className="muted small nowrap">
                            {s.product} · смена{' '}
                            {/* настоящая ссылка — для клавиатуры и «открыть в новой вкладке»; клик обрабатывает строка */}
                            <a href={`/shifts/${s.id}${qs({ source })}`} onClick={(e) => e.preventDefault()}>
                              {s.external_id}
                            </a>
                          </div>
                          <TonePill tone={tone} />
                        </td>
                        <td className="output-cell">
                          <OutputBar good={s.good} target={s.target_good} fulfillment={s.fulfillment} tone={tone} />
                        </td>
                        <td className={`num${hasResult(tone) ? '' : ' muted'}`}>
                          {hasResult(tone) ? pct(s.oee, 1) : 'нет итога'}
                        </td>
                        <td>
                          {s.complete ? (
                            <span className="data-pill ok">Полные</span>
                          ) : s.no_signal_seconds > 0 ? (
                            <span className="data-pill none">Без связи {minutes(s.no_signal_seconds)}</span>
                          ) : (
                            <span className="data-pill none">Частичные</span>
                          )}
                        </td>
                        <td>
                          <StopsCell
                            pending={s.pending_events}
                            to={`/events${qs({ source, shift: s.id, status: 'pending' })}`}
                          />
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              ))}
            </table>
          </div>
        </section>
      )}
      {comparing && comparing === selectionKey && selected.length >= COMPARE_MIN && (
        <ShiftCompareDialog
          org={org!}
          ids={selected}
          source={source}
          onOpen={openShift}
          onClose={() => setComparing(null)}
        />
      )}
    </Shell>
  )
}
