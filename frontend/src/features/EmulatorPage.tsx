/**
 * Раздел «Сценарии»: `/scenarios` — список сценариев и запуск эмулятора ТПА; `/scenarios/runs/:runId` —
 * живой экран прогона. Прогон сценария (`kind = 'scenario'`) показывает экран 06 (`ScenarioRunView`),
 * воспроизведение исторической смены (`kind = 'replay'`) — экран эмулятора (`emulator/ReplayRunView`).
 *
 * Данные: `GET /shifts?source=training-01` (шаблоны), `GET /runs`, `GET /scenarios`, `POST /runs`,
 * `POST /scenarios/{id}/runs`; на экране прогона — `GET /runs/{id}`, `POST /runs/{id}/commands`
 * и `GET /shifts/{id}/analysis` воспроизводимой смены.
 *
 * Правила: эмулятор пишет события в отдельный источник через обычный приём событий — учебные данные
 * не меняются; управлять прогоном может только тот, кто его запустил (`can_control` от сервера);
 * кнопки запуска — по `/capabilities` (`runs.control_own`, `scenarios.create`).
 *
 * Части экранов — в `emulator/`: панели, таблицы, команды прогона и их чистые подписи.
 */
import { useParams } from 'react-router-dom'
import { Shell } from '../app/Shell'
import { useSession } from '../app/session'
import { api, orgUrl, qs } from '../shared/api'
import type { Analysis, RunInfo, ShiftSummary } from '../shared/types'
import { useAsync } from '../shared/useAsync'
import { useLiveUpdates } from '../shared/useLiveUpdates'
import { PageState } from './common'
import { TEMPLATE_SOURCE } from './emulator/constants'
import { EmulatorLauncher } from './emulator/EmulatorLauncher'
import { ReplayRunView } from './emulator/ReplayRunView'
import { RunsTable } from './emulator/RunsTable'
import { ScenarioList } from './emulator/ScenarioList'
import { useRunCommands } from './emulator/useRunCommands'
import { ScenarioRunView } from './emulator/ScenarioRunView'

/** Опрос живого прогона: при ×600 и выше события идут потоком, график должен успевать за ними. */
const RUN_POLL_MS = 800

/** `/scenarios` — сценарии на несколько дней, запуск эмулятора ТПА и список прогонов. */
export function ScenariosPage() {
  const { org } = useSession()
  const shifts = useAsync(
    () => api.get<{ data: ShiftSummary[] }>(orgUrl(org!, `/shifts${qs({ source: TEMPLATE_SOURCE })}`)),
    [org],
  )
  const runs = useAsync(() => api.get<{ data: RunInfo[] }>(orgUrl(org!, '/runs')), [org])

  return (
    <Shell crumbs={['Сценарии']}>
      <div className="page-head">
        <div>
          <h1>Сценарии</h1>
          <div className="subtitle">
            Эмулятор термопластавтомата: смена воспроизводится ускоренно, события поступают в систему по мере «работы»
            станка
          </div>
        </div>
      </div>
      <ScenarioList />
      <EmulatorLauncher templates={shifts.data?.data} />
      <RunsTable runs={runs.data?.data ?? null} error={runs.error} />
    </Shell>
  )
}

/**
 * `/scenarios/runs/:runId` — живой экран прогона. Пока прогон идёт, прогон и анализ смены перечитываются
 * по уведомлениям SSE (без потока — опрос каждые 0,8 с); на паузе и после завершения подписка закрывается.
 */
export function RunPage() {
  const { runId } = useParams()
  const { org } = useSession()
  const run = useAsync(() => api.get<RunInfo>(orgUrl(org!, `/runs/${runId}`)), [org, runId])
  const shiftId = run.data?.replay_shift_id
  const analysis = useAsync(
    () => (shiftId ? api.get<Analysis>(orgUrl(org!, `/shifts/${shiftId}/analysis`)) : Promise.resolve(null)),
    [org, shiftId],
  )
  const live = run.data?.status === 'running'
  // `run.changed` приходит, когда двигаются виртуальные часы или меняется статус: перечитываем прогон и смену
  useLiveUpdates(org, { run_id: runId! }, live, RUN_POLL_MS, () =>
    Promise.all([run.reload(true), analysis.reload(true)]),
  )
  const tpl = run.data?.template
  const { busy, err, cmd, restart } = useRunCommands(
    org!,
    runId,
    run.setData,
    // тот же шаблон и скорость; у прогона по сценарию свой перезапуск — в ScenarioRunView
    tpl ? { path: '/runs', body: { template_shift_id: tpl.shift_id, speed: run.data!.speed } } : null,
    () => analysis.reload(true),
  )

  if (run.error || !run.data) return <PageState crumbs={['Сценарии']} error={run.error} />
  const r = run.data
  if (r.kind === 'scenario') return <ScenarioRunView r={r} org={org!} setRun={run.setData} />
  return (
    <ReplayRunView
      r={r}
      a={analysis.data}
      shiftId={shiftId ?? null}
      busy={busy}
      err={err}
      onCmd={(action, speed) => void cmd(action, speed)}
      onRestart={() => void restart()}
    />
  )
}
