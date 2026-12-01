/**
 * Вкладка «Станки». У оператора и технолога это рабочий экран участка «Мои станки» (дневные отклонения и
 * история выбранного станка). У остальных ролей дневной обзор уже есть во вкладке «Обзор», поэтому вкладка
 * сразу открывает историю станка (`/machines/:machine`) — первого по имени из доступных в источнике.
 */
import { Navigate, useSearchParams } from 'react-router-dom'
import { Shell } from '../app/Shell'
import { machinesTitle } from '../app/landing'
import { useSession, useSourceParam } from '../app/session'
import { api, orgUrl, qs } from '../shared/api'
import type { ShiftSummary } from '../shared/types'
import { useAsync } from '../shared/useAsync'
import { Empty, PageState } from './common'
import { MachineWorkspace } from './machine/MachineWorkspace'

function MachineSource({ source, onChange }: { source: string; onChange: (slug: string) => void }) {
  const { caps } = useSession()
  return (
    <label className="select">
      <span className="sr-only">Источник данных</span>
      <select value={source} onChange={(e) => onChange(e.target.value)}>
        {caps?.sources.map((s) => (
          <option key={s.slug} value={s.slug}>
            {s.title}
          </option>
        ))}
      </select>
    </label>
  )
}

/** Без своего рабочего экрана: открыть историю первого доступного станка источника. */
function FirstMachine({ org, source, onSource }: { org: string; source: string; onSource: (slug: string) => void }) {
  // список смен уже отфильтрован сервером по области доступа (OrgContext) — станки из него можно открыть
  const { data, error, reload } = useAsync(
    () => api.get<{ data: ShiftSummary[] }>(orgUrl(org, `/shifts${qs({ source })}`)),
    [org, source],
  )
  const first = data?.data.map((s) => s.machine).sort((a, b) => a.localeCompare(b))[0]
  if (!first || error)
    return (
      <Shell crumbs={['Станки']}>
        <div className="page-head">
          <h1>Станки</h1>
          <MachineSource source={source} onChange={onSource} />
        </div>
        {error || !data ? (
          <PageState error={error} onRetry={() => void reload()} />
        ) : (
          <Empty title="В источнике нет доступных смен" text="Выберите другой источник данных." />
        )}
      </Shell>
    )
  return <Navigate to={`/machines/${encodeURIComponent(first)}${qs({ source })}`} replace />
}

export function MachinesPage() {
  const { org, caps } = useSession()
  const [search, setSearch] = useSearchParams()
  const source = useSourceParam(search)
  const title = machinesTitle(caps?.roles)
  const pickSource = (slug: string) => setSearch({ source: slug })
  if (org && caps && title !== 'Мои станки')
    return <FirstMachine key={org + ':' + source} org={org} source={source} onSource={pickSource} />
  return (
    <Shell crumbs={[title]}>
      <div className="page-head">
        <h1>{title}</h1>
        <MachineSource source={source} onChange={pickSource} />
      </div>
      {org && (
        <MachineWorkspace
          key={org + ':' + source}
          org={org}
          source={source}
          selected={search.get('machine')}
          onSelect={(machine) => setSearch({ source, machine })}
        />
      )}
    </Shell>
  )
}
