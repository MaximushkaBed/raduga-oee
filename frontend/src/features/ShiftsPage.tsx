/**
 * Экран 02 «Смены» — `/shifts?source=…[&until=…]`. Данные: `GET /shifts`.
 *
 * - Неполная смена (нет связи, неполная сводка качества) помечается «*»: её годные — только по
 *   зарегистрированной части, а выполнение и OEE с сервера приходят `null` и показываются «—».
 * - `until` — отсечка истории: сюда ведёт ссылка «Исходные наблюдения» с экрана 07, чтобы показать
 *   ровно те смены, по которым выпущен прогноз.
 * - Две смены можно отметить флажками и сравнить (`shifts/selection.ts`, `?cmp=`): отметка — не переход,
 *   клик по строке по-прежнему открывает смену.
 */
import { useEffect, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { Shell } from '../app/Shell'
import { useSession, useSourceParam } from '../app/session'
import { api, orgUrl, qs } from '../shared/api'
import { date, int, minutes, pct } from '../shared/format'
import { plural } from '../shared/plural'
import type { ShiftSummary } from '../shared/types'
import { useAsync } from '../shared/useAsync'
import { ErrorBox, Loading } from './common'
import { ShiftComparePanel } from './shifts/ShiftComparePanel'
import { COMPARE_MAX, parseSelection, toggleSelection, withSelection } from './shifts/selection'

/** Таблица смен источника; строка ведёт на обзор смены (экран 01) с тем же источником. */
export function ShiftsPage() {
  const { org } = useSession()
  const [search, setSearch] = useSearchParams()
  const source = useSourceParam(search)
  const navigate = useNavigate()
  const until = search.get('until')
  const { data, error } = useAsync(
    () => api.get<{ data: ShiftSummary[] }>(orgUrl(org!, `/shifts${qs({ source, until })}`)),
    [org, source, until],
  )
  const rows = data?.data ?? []
  const machines = new Set(rows.map((r) => r.machine))
  const incomplete = rows.filter((r) => !r.complete).length
  const selected = parseSelection(search)
  // панель сравнения открывается кнопкой; при смене выбора закрывается, чтобы не подписывать старый результат
  const [comparing, setComparing] = useState<string | null>(null)
  const pairKey = selected.join(',')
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
  const openShift = (id: string) => navigate(`/shifts/${id}${qs({ source })}`)

  return (
    <Shell crumbs={['Смены']}>
      <div className="page-head">
        <div>
          <h1>Смены</h1>
          <div className="subtitle">
            Производственные смены и их результаты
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
              {plural(machines.size, 'станок', 'станка', 'станков')} · {incomplete} с неполными данными
            </div>
            <div className="compare-bar">
              <span className="muted small">
                Для сравнения выбрано {selected.length} из {COMPARE_MAX}
              </span>
              <button
                type="button"
                className="btn btn-primary"
                disabled={selected.length !== COMPARE_MAX}
                onClick={() => setComparing(pairKey)}
              >
                Сравнить
              </button>
            </div>
          </div>
          <table className="table clickable">
            <thead>
              <tr>
                <th>
                  <span className="sr-only">Выбор для сравнения</span>
                </th>
                <th>Смена</th>
                <th>Дата</th>
                <th>Станок</th>
                <th>Изделие</th>
                <th className="num">Годные / задание</th>
                <th className="num">Выполнение</th>
                <th className="num">OEE</th>
                <th>Данные</th>
                <th>Остановки</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((s) => (
                <tr key={s.id} onClick={() => openShift(s.id)}>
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
                    {/* настоящая ссылка — для клавиатуры и «открыть в новой вкладке»; клик обрабатывает строка */}
                    <a href={`/shifts/${s.id}${qs({ source })}`} onClick={(e) => e.preventDefault()}>
                      {s.external_id}
                    </a>
                  </td>
                  <td className="nowrap">{date(s.date)}</td>
                  <td className="nowrap">{s.machine}</td>
                  <td>{s.product}</td>
                  <td className="num">
                    {int(s.good)}
                    {!s.complete && '*'} / {int(s.target_good)}
                  </td>
                  <td className="num">{pct(s.fulfillment, 1)}</td>
                  <td className="num">{pct(s.oee, 1)}</td>
                  <td>
                    {s.complete ? (
                      'Полные'
                    ) : (
                      <span className="text-warn">Частичные · {minutes(s.no_signal_seconds)} без связи</span>
                    )}
                  </td>
                  <td>
                    {s.pending_events > 0 ? (
                      `${s.pending_events} на проверке`
                    ) : (
                      <span className="muted">разобраны</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {incomplete > 0 && (
            <div className="footnote">
              * Годные только по зарегистрированной части смены; полный OEE и выполнение задания неизвестны.
            </div>
          )}
        </section>
      )}
      {comparing && comparing === pairKey && selected.length === COMPARE_MAX && (
        <ShiftComparePanel
          org={org!}
          ids={[selected[0], selected[1]]}
          source={source}
          onOpen={openShift}
          onClose={() => setComparing(null)}
        />
      )}
    </Shell>
  )
}
