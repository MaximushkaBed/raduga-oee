/**
 * Экран 02 «Смены» — `/shifts?source=…[&until=…]`. Данные: `GET /shifts`.
 *
 * - Неполная смена (нет связи, неполная сводка качества) помечается «*»: её годные — только по
 *   зарегистрированной части, а выполнение и OEE с сервера приходят `null` и показываются «—».
 * - `until` — отсечка истории: сюда ведёт ссылка «Исходные наблюдения» с экрана 07, чтобы показать
 *   ровно те смены, по которым выпущен прогноз.
 */
import { useNavigate, useSearchParams } from 'react-router-dom'
import { Shell } from '../app/Shell'
import { useSession, useSourceParam } from '../app/session'
import { api, orgUrl, qs } from '../shared/api'
import { date, int, minutes, pct } from '../shared/format'
import type { ShiftSummary } from '../shared/types'
import { useAsync } from '../shared/useAsync'
import { ErrorBox, Loading } from './common'

/** Форма слова после числа по правилам русского языка: 1 станок, 2 станка, 5 станков, 11 станков, 21 станок. */
function plural(n: number, one: string, few: string, many: string) {
  const d10 = n % 10
  const d100 = n % 100
  if (d10 === 1 && d100 !== 11) return one
  if (d10 >= 2 && d10 <= 4 && (d100 < 12 || d100 > 14)) return few
  return many
}

/** Таблица смен источника; строка ведёт на обзор смены (экран 01) с тем же источником. */
export function ShiftsPage() {
  const { org } = useSession()
  const [search] = useSearchParams()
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
          <div className="muted small summary-line">
            {rows.length} {plural(rows.length, 'смена', 'смены', 'смен')} · {machines.size}{' '}
            {plural(machines.size, 'станок', 'станка', 'станков')} · {incomplete} с неполными данными
          </div>
          <table className="table clickable">
            <thead>
              <tr>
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
                <tr key={s.id} onClick={() => navigate(`/shifts/${s.id}${qs({ source })}`)}>
                  <td>
                    {/* настоящая ссылка — для клавиатуры и «открыть в новой вкладке»; клик обрабатывает строка */}
                    <a href={`/shifts/${s.id}${qs({ source })}`} onClick={(e) => e.preventDefault()}>
                      {s.external_id}
                    </a>
                  </td>
                  <td>{date(s.date)}</td>
                  <td>{s.machine}</td>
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
    </Shell>
  )
}
