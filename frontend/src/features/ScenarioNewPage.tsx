/**
 * Экран 05 «Новый сценарий» — `/scenarios/new[?draft=…]`, с экрана 11 — с `?machine=&name=&description=`.
 * Норматив (цикл, гнёзда, задание) наследуется от станка; ИИ только предлагает условия, без модели
 * они задаются вручную. Запуск заблокирован, пока сервер не подтвердил условия (`validation.ok`);
 * id черновика — в адресе, перезагрузка его не теряет. Части экрана — в `scenario-new/`.
 */
import { useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { Shell } from '../app/Shell'
import { useSession } from '../app/session'
import { api, orgUrl } from '../shared/api'
import { IconBack } from '../shared/icons'
import type { Draft } from '../shared/types'
import { useAsync } from '../shared/useAsync'
import { ErrorBox } from './common'
import { initialFormValues, type ScenarioFormValues } from './scenario-new/draft'
import { DraftEditor } from './scenario-new/DraftEditor'
import { ScenarioForm } from './scenario-new/ScenarioForm'
import { StepsCard } from './scenario-new/StepsCard'
import type { Baseline } from './scenario-new/types'

/** `/scenarios/new` — экран 05: описание → (ИИ) условия → проверка → запуск. */
export function ScenarioNewPage() {
  const { org, caps } = useSession()
  const [search, setSearch] = useSearchParams()
  const navigate = useNavigate()
  const draftId = search.get('draft')
  const machines = caps?.permissions['scenarios.create']?.machines ?? []

  const [values, setValues] = useState<ScenarioFormValues>(() => initialFormValues(search, machines))
  const machine = values.machine

  const baseline = useAsync(() => api.get<Baseline>(orgUrl(org!, `/machines/${machine}/baseline`)), [org, machine])
  const draft = useAsync(
    () => (draftId ? api.get<Draft>(orgUrl(org!, `/scenario-drafts/${draftId}`)) : Promise.resolve(null)),
    [org, draftId],
  )

  const crumbs = [
    <Link key="s" to="/scenarios">
      Сценарии
    </Link>,
    'Новый сценарий',
  ]

  return (
    <Shell crumbs={crumbs}>
      <Link className="back" to="/scenarios">
        <IconBack /> К сценариям
      </Link>
      <h1>Новый сценарий</h1>
      <div className="scen-layout">
        <div>
          {/* черновик из адреса не открылся — говорим об этом, а не показываем молча пустую форму */}
          {draftId && draft.error && <ErrorBox error={draft.error} />}
          {draft.data ? (
            <DraftEditor
              draft={draft.data}
              org={org!}
              onChange={(d) => draft.setData(d)}
              onStarted={(r) => navigate(`/scenarios/runs/${r.id}`)}
              onReset={() => setSearch({}, { replace: true })}
            />
          ) : (
            <ScenarioForm
              org={org!}
              values={values}
              onValues={(patch) => setValues((v) => ({ ...v, ...patch }))}
              machines={machines}
              baseline={baseline.data}
              baselineLoading={baseline.loading}
              onFormed={(id, generated) => {
                draft.setData(generated)
                setSearch({ draft: id }, { replace: true })
              }}
            />
          )}
        </div>
        <StepsCard />
      </div>
    </Shell>
  )
}
