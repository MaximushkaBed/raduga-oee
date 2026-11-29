/**
 * Экран 16 «Сводка руководителя» — `/overview?source=…&date=…[&a=…&b=…]`.
 * Годные — в штуках своего изделия: общей суммы деталей нет, сравниваются доли. Смены с неполными
 * данными помечены «*» и не попадают в «ниже задания». Выбранные для сравнения смены — в `?a=&b=`,
 * чтобы «назад» со смены вернул сравнение. Части экрана — в `summary/`.
 */
import { useNavigate, useSearchParams } from 'react-router-dom'
import { Shell } from '../app/Shell'
import { useSession, useSourceParam } from '../app/session'
import { api, orgUrl, qs } from '../shared/api'
import { useAsync } from '../shared/useAsync'
import { Empty, PageState } from './common'
import { AREA_CRUMB } from './overview/shiftView'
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

  if (error || !o)
    return (
      <Shell crumbs={[AREA_CRUMB]}>
        <PageState error={error} />
      </Shell>
    )
  if (!o.context.date)
    return (
      <Shell crumbs={[AREA_CRUMB]}>
        <Empty
          title="Нет доступных смен"
          text="Импортируйте данные в разделе «Источники» или проверьте свою область доступа."
        />
      </Shell>
    )

  // ссылка на обзор смены (экран 01) с тем же источником
  const open = (shiftId: string) => `/shifts/${shiftId}${qs({ source })}`

  return (
    <Shell crumbs={[AREA_CRUMB]}>
      <SummaryHead context={o.context} day={o.context.date} onDay={setDay} />
      <SummaryKpis totals={o.totals} />

      <section className="grid-2 summary-grid">
        <MachinesTable rows={o.machines} totals={o.totals} shiftUrl={open} />
        <AttentionAside items={o.attention} shiftUrl={open} />
      </section>

      <PendingEventsPanel pending={o.pending_events} source={source} />

      {/* key по дате: при смене дня сравнение монтируется заново с выбором по умолчанию */}
      <Comparison
        key={o.context.date}
        summary={o}
        org={org!}
        source={source}
        search={search}
        setSearch={setSearch}
        onOpen={(id) => navigate(open(id))}
      />
    </Shell>
  )
}
