/**
 * Экран 16 «Сводка руководителя» — `/overview?source=…&date=…[&a=…&b=…]`.
 * Данные: `GET /overview?source&date` (станки за день, итоги, «требует внимания», очередь на проверке);
 * сравнение двух смен — два `GET /shifts/{id}/analysis` параллельно.
 *
 * Правила экрана:
 * - годные считаются в штуках своего изделия: у разных изделий общей суммы деталей нет, сравниваются доли;
 * - смены с неполными данными помечены «*» и не попадают в «ниже задания»; неизвестное — «—», не 0;
 * - выбранные для сравнения смены сохраняются в `?a=&b=`, чтобы «назад» со смены вернул сравнение.
 *
 * Здесь только загрузка данных и раскладка; панели и логика сравнения — в `summary/`.
 */
import { useNavigate, useSearchParams } from 'react-router-dom'
import { Shell } from '../app/Shell'
import { useSession, useSourceParam } from '../app/session'
import { api, orgUrl, qs } from '../shared/api'
import { useAsync } from '../shared/useAsync'
import { Empty, ErrorBox, Loading } from './common'
import { AttentionAside } from './summary/AttentionAside'
import { withDay } from './summary/compare'
import { Comparison } from './summary/Comparison'
import { MachinesTable } from './summary/MachinesTable'
import { PendingEventsPanel } from './summary/PendingEventsPanel'
import { SummaryHead } from './summary/SummaryHead'
import { SummaryKpis } from './summary/SummaryKpis'
import type { Summary } from './summary/types'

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
  const setDay = (day: string) => setSearch(withDay(search, day), { replace: true })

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

  // ссылка на обзор смены (экран 01) с тем же источником
  const open = (shiftId: string) => `/shifts/${shiftId}${qs({ source })}`

  return (
    <Shell crumbs={['Пластмассы']}>
      <SummaryHead context={o.context} day={o.context.date} onDay={setDay} />
      <SummaryKpis t={o.totals} />

      <section className="grid-2 summary-grid">
        <MachinesTable rows={o.machines} t={o.totals} shiftUrl={open} />
        <AttentionAside items={o.attention} shiftUrl={open} />
      </section>

      <PendingEventsPanel pending={o.pending_events} source={source} />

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
