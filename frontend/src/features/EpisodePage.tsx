/**
 * Экран 04 «Замедление цикла» — `/shifts/:shiftId/cycles?source=…&episode=N`.
 * Данные: `GET /shifts/{id}/episodes/{N}` (эпизод, циклы, окно графика ±10 мин, записи об интервале);
 * наблюдения — `POST /notes`, правка своего наблюдения — `POST /notes/{id}/revisions`.
 *
 * Правила экрана:
 * - причина замедления не классифицируется автоматически: показываем сообщения станка и записи людей;
 * - норматив, изделие и гнёзда закрытой смены — контекст только для чтения;
 * - добавить наблюдение можно, только если сервер разрешил `notes_create` для этого станка;
 * - номер эпизода хранится в адресе, «К обзору смены» и «Все эпизоды» возвращают тот же источник;
 * - окно графика (`?win=30|60|shift`, по умолчанию ±10 мин) тоже в адресе и сохраняется при листании;
 *   циклы шире окна карточки — из ленты `GET /shifts/{id}/cycles` страницами, соседние замедления —
 *   `GET /shifts/{id}/episodes` (`episode/useCycleWindow.ts`).
 *
 * Части экрана — в `episode/`: шапка, сводка, циклы, записи и форма наблюдения, чистые правила.
 */
import { useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { Shell } from '../app/Shell'
import { useSession, useSourceParam } from '../app/session'
import { api, orgUrl, qs } from '../shared/api'
import { IconBack } from '../shared/icons'
import { useAsync } from '../shared/useAsync'
import { ErrorBox, Loading } from './common'
import { parseWindow, windowParam, type WindowKey } from './episode/cycleWindow'
import { EpisodeCyclesPanel } from './episode/EpisodeCyclesPanel'
import { EpisodeHeader } from './episode/EpisodeHeader'
import { EpisodeSide } from './episode/EpisodeSide'
import { EpisodeStats } from './episode/EpisodeStats'
import type { EpisodeDetail } from './episode/types'

/** Разбор одного эпизода замедления с листанием «предыдущий / следующий». */
export function EpisodePage() {
  const { shiftId } = useParams()
  const { org } = useSession()
  const [search] = useSearchParams()
  const source = useSourceParam(search)
  const navigate = useNavigate()
  const index = Number(search.get('episode') ?? '1')
  const win = parseWindow(search.get('win'))
  const {
    data: d,
    error,
    reload,
  } = useAsync(
    () => api.get<EpisodeDetail>(orgUrl(org!, `/shifts/${shiftId}/episodes/${index}`)),
    [org, shiftId, index],
  )
  const [showAll, setShowAll] = useState(false)
  const [formOpen, setFormOpen] = useState(false)

  // replace: листание эпизодов — одна запись в истории, «назад» сразу ведёт к обзору
  const to = (i: number, w: WindowKey) =>
    navigate(`/shifts/${shiftId}/cycles${qs({ source, episode: String(i), win: windowParam(w) })}`, { replace: true })
  const go = (i: number) => {
    setShowAll(false)
    setFormOpen(false)
    to(i, win)
  }
  const overview = `/shifts/${shiftId}${qs({ source })}`
  const crumbs = [
    <Link key="s" to={overview}>
      Смена {d?.context.shift ?? ''}
    </Link>,
    'Циклы',
  ]

  if (error)
    return (
      <Shell crumbs={crumbs}>
        <ErrorBox error={error} />
      </Shell>
    )
  if (!d)
    return (
      <Shell crumbs={crumbs}>
        <Loading />
      </Shell>
    )

  return (
    <Shell crumbs={crumbs}>
      <Link className="back" to={overview}>
        <IconBack /> К обзору смены
      </Link>
      <EpisodeHeader d={d} onGo={go} />
      <EpisodeStats ep={d.episode} />

      <section className="grid-2 ep-grid">
        <EpisodeCyclesPanel
          d={d}
          org={org!}
          shiftId={shiftId!}
          win={win}
          onWindow={(w) => to(d.episode.index, w)}
          onGo={go}
          showAll={showAll}
          onToggleAll={() => setShowAll((v) => !v)}
        />
        <EpisodeSide
          d={d}
          org={org!}
          shiftId={shiftId}
          source={source}
          formOpen={formOpen}
          onFormOpen={setFormOpen}
          onReload={() => reload(true)}
        />
      </section>
    </Shell>
  )
}
