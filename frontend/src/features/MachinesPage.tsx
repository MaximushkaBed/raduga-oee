/** Рабочий экран участка. Дневные отклонения и история выбранного станка приходят из отчётов с серверной областью доступа. */
import { useSearchParams } from 'react-router-dom'
import { Shell } from '../app/Shell'
import { machinesTitle } from '../app/landing'
import { useSession, useSourceParam } from '../app/session'
import { MachineWorkspace } from './machine/MachineWorkspace'

export function MachinesPage() {
  const { org, caps } = useSession()
  const [search, setSearch] = useSearchParams()
  const source = useSourceParam(search)
  const title = machinesTitle(caps?.roles)
  return (
    <Shell crumbs={[title]}>
      <div className="page-head">
        <h1>{title}</h1>
        <label className="select">
          <span className="sr-only">Источник данных</span>
          <select value={source} onChange={(e) => setSearch({ source: e.target.value })}>
            {caps?.sources.map((s) => (
              <option key={s.slug} value={s.slug}>
                {s.title}
              </option>
            ))}
          </select>
        </label>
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
