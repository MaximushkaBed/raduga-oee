/**
 * Экран 02 «Смены» — `/shifts?source=…[&until=…][&cmp=…]`.
 * Строки собраны по дням (`shifts/days.ts`): строка — смена одного станка.
 * Итог смены — плашкой и цветной кромкой (`shifts/cells.tsx`, как на обзоре); неполная смена — «нет итога»,
 * годные «по учтённой части», а не 0 и не «*».
 * От двух до четырёх смен можно сравнить в окне. Ссылки на смену и историю станка подписаны отдельно.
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
import { COMPARE_MAX, COMPARE_MIN, parseSelection, toggleSelection, withSelection } from './shifts/selection'

/** Таблица смен источника; ссылка смены ведёт на обзор (экран 01) с тем же источником. */
export function ShiftsPage() {
  const { org } = useSession()
  const [search, setSearch] = useSearchParams()
  const source = useSourceParam(search)
  const navigate = useNavigate()
  const until = search.get('until')
  const machine = search.get('machine')
  const { data, error } = useAsync(
    () => api.get<{ data: ShiftSummary[] }>(orgUrl(org!, `/shifts${qs({ source, machine, until })}`)),
    [org, source, machine, until],
  )
  const rows = data?.data ?? []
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
  const select = (id: string) => {
    const next = withSelection(latest.current, toggleSelection(parseSelection(latest.current), id))
    latest.current = next
    setSearch(next, { replace: true })
  }

  return (
    <Shell crumbs={['Смены']}>
      <div className="page-head">
        <div>
          <h1>Смены</h1>
          <div className="subtitle">
            {/* подпись и итог «10 смен · 2 станка» — из ТЗ (screens_and_copy.md); пояснение дописано к ним */}
            Производственные смены и их результаты · строка — смена одного станка{machine && ` · ${machine}`}
            {/* ДД.ММ ЧЧ:ММ прямо из ISO: сервер отдаёт отсечку уже в местном смещении +05:00 */}
            {until ? ` · история с отсечкой ${until.slice(8, 10)}.${until.slice(5, 7)} ${until.slice(11, 16)}` : ''}
          </div>
        </div>
      </div>
      {error && <ErrorBox error={error} />}
      {!data && !error && <Loading />}
      {data && (
        <section className="panel">
          <div className="panel-head">
            <div className="muted small summary-line">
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
          <div className="summary-scroll">
            <table className="table shift-table">
              <thead>
                <tr>
                  <th>
                    <span className="sr-only">Выбор для сравнения</span>
                  </th>
                  <th>Смена</th>
                  <th>Станок</th>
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
                    <th colSpan={7} scope="rowgroup">
                      {date(day.date)}
                      <span className="muted small"> · {dayNote(day.shifts)}</span>
                    </th>
                  </tr>
                  {day.shifts.map((s) => {
                    const tone = shiftTone(s)
                    return (
                      <tr key={s.id} className={`tone-row ${tone}`}>
                        <td className="pick">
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
                          <Link className="link nowrap" to={`/shifts/${s.id}${qs({ source })}`}>
                            Открыть смену {s.external_id}
                          </Link>
                          <div className="muted small">{s.product}</div>
                          <TonePill tone={tone} />
                        </td>
                        <td>
                          <b>{s.machine}</b>
                          <div>
                            <Link
                              className="link small nowrap"
                              to={`/machines/${encodeURIComponent(s.machine)}${qs({ source })}`}
                            >
                              История станка
                            </Link>
                          </div>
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
          onOpen={(id) => navigate(`/shifts/${id}${qs({ source })}`)}
          onClose={() => setComparing(null)}
        />
      )}
    </Shell>
  )
}
