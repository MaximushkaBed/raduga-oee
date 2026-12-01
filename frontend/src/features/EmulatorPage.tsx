/**
 * Раздел «Сценарии»: `/scenarios` — сценарии и запуск эмулятора ТПА, `/scenarios/runs/:runId` — прогон:
 * по сценарию (`kind = 'scenario'`) — экран 06, воспроизведение смены (`replay`) — экран эмулятора.
 * Эмулятор пишет в отдельный источник, учебные данные не меняются; управляет прогоном только
 * тот, кто его запустил (`can_control`). Части экранов — в `emulator/`.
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

/** Запасной опрос живого прогона: при ×600 и выше события идут потоком, график должен успевать за ними. */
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
            Проверьте, что будет при других условиях: сценарий на несколько дней с прогнозом или повтор одной смены
          </div>
        </div>
      </div>
      <ScenarioList />
      <EmulatorLauncher templates={shifts.data?.data} error={shifts.error} onRetry={() => void shifts.reload()} />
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

  if (run.error || !run.data)
    return (
      <Shell crumbs={['Сценарии']}>
        <PageState error={run.error} onRetry={() => void run.reload()} />
      </Shell>
    )
  const r = run.data
  if (r.kind === 'scenario') return <ScenarioRunView run={r} org={org!} setRun={run.setData} />
  return (
    <ReplayRunView
      run={r}
      analysis={analysis.data}
      shiftId={shiftId ?? null}
      busy={busy}
      err={err}
      onCmd={(action, speed) => void cmd(action, speed)}
      onRestart={() => void restart()}
    />
  )
}
