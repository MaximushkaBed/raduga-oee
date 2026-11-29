/**
 * Экран 05 «Новый сценарий» — `/scenarios/new[?draft=…]` или с предзаполнением `?machine=&name=&description=`
 * (переход с экрана 11).
 * Данные: `GET /machines/{id}/baseline` (норматив станка), `POST /scenario-drafts` + `POST …/generate`
 * (ИИ составляет условия по описанию), `PATCH /scenario-drafts/{id}` (правка), `POST …/publish`
 * и `POST /scenarios/{version}/runs` (запуск).
 *
 * Правила экрана:
 * - базовые параметры (цикл, гнёзда, задание) наследуются из действующего норматива станка, а не вводятся;
 * - ИИ только предлагает условия; если модель недоступна, условия задаются вручную и так и помечаются;
 * - запуск заблокирован, пока сервер не подтвердил условия (`validation.ok`);
 * - id черновика хранится в адресе, поэтому перезагрузка не теряет сформированный сценарий;
 * - станки в списке — те, где у пользователя есть `scenarios.create`; решение всё равно за сервером.
 *
 * Части экрана — в `scenario-new/`: форма параметров, редактор черновика, проверка и чистые правила.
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
              d={draft.data}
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
