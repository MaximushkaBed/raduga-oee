/**
 * Экран 16 «Обзор производства за день» — `/overview?source=…&date=…[&a=…&b=…]`.
 * Отвечает на вопрос: какие станки не выполнили задание, по каким ещё нет итога и куда идти разбираться.
 * Сверху вниз: итог дня → очередь проверки → схема участка с карточками станков → смены по станкам (+ сравнение).
 * Неполная смена — «нет итога», а не «плохо»; годные — в штуках своего изделия, общей суммы нет.
 * Пара для сравнения — в `?a=&b=`, чтобы «назад» со смены вернул раскрытое сравнение. Части — в `summary/`.
 */
import { useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { Shell } from '../app/Shell'
import { useSession, useSourceParam } from '../app/session'
import { api, orgUrl, qs } from '../shared/api'
import { useAsync } from '../shared/useAsync'
import { ScreenExplain } from './ai/AiExplain'
import { Empty, PageState } from './common'
import { AREA_CRUMB } from './overview/shiftView'
import { withDay } from './summary/compare'
import { Comparison } from './summary/Comparison'
import { FloorPlan } from './summary/FloorPlan'
import { MachinesTable } from './summary/MachinesTable'
import { PendingEventsPanel } from './summary/PendingEventsPanel'
import { SummaryHead } from './summary/SummaryHead'
import { SummaryKpis } from './summary/SummaryKpis'
import type { Summary } from './summary/types'

/** `/overview` — экран 16 за выбранный день. */
export function SummaryPage() {
  const { org, caps } = useSession()
  const [search, setSearch] = useSearchParams()
  const source = useSourceParam(search)
  const navigate = useNavigate()
  const day = search.get('date')
  const { data: o, error } = useAsync(
    () => api.get<Summary>(orgUrl(org!, `/overview${qs({ source, date: day })}`)),
    [org, source, day],
  )
  // сравнение раскрыто, если пара уже в адресе (вернулись «назад» со смены)
  const [comparing, setComparing] = useState(() => Boolean(search.get('a') && search.get('b')))

  // новый день — новые смены, поэтому выбор для сравнения сбрасываем
  const setDay = (day: string) => setSearch(withDay(search, day), { replace: true })
  // у другого источника свои дни и смены: день и пара для сравнения не переносятся
  const setSource = (slug: string) => setSearch({ source: slug })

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
      <SummaryHead
        context={o.context}
        day={o.context.date}
        onDay={setDay}
        sources={caps?.sources ?? []}
        onSource={setSource}
      />
      <SummaryKpis totals={o.totals} rows={o.machines} />
      <PendingEventsPanel pending={o.pending_events} source={source} canDecide={o.permissions?.decide ?? true} />
      {/* пояснение дня: снимок той же сводки (`overview_summary`) по станкам с ai.ask, числа — сервера */}
      <ScreenExplain
        url={orgUrl(org!, `/overview/explanation${qs({ source, date: o.context.date })}`)}
        source={source}
        ariaLabel="Пояснение ИИ по сводке дня"
      />
      <FloorPlan area={AREA_CRUMB} rows={o.machines} attention={o.attention} shiftUrl={open} source={source} />

      <section className="panel" aria-labelledby="summary-shifts">
        <div className="panel-head">
          <h2 id="summary-shifts">Смены по станкам</h2>
          <div className="summary-actions">
            <button type="button" className="link" aria-expanded={comparing} onClick={() => setComparing((v) => !v)}>
              Сравнить смены
            </button>
            <Link className="link" to={`/shifts${qs({ source })}`}>
              Все смены
            </Link>
          </div>
        </div>
        <MachinesTable rows={o.machines} source={source} shiftUrl={open} />
        {comparing && (
          // key по дате: при смене дня сравнение монтируется заново с выбором по умолчанию
          <Comparison
            key={o.context.date}
            summary={o}
            org={org!}
            source={source}
            search={search}
            setSearch={setSearch}
            onOpen={(id) => navigate(open(id))}
          />
        )}
      </section>
    </Shell>
  )
}
