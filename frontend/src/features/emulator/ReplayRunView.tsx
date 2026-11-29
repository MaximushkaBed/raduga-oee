/**
 * Живой экран воспроизведения исторической смены (`kind = 'replay'`): шапка, часы и управление,
 * показатели, графики по поступившим событиям и лента. Данные и живые обновления — в `RunPage`.
 */
import { Link } from 'react-router-dom'
import { Shell } from '../../app/Shell'
import type { Analysis, RunInfo } from '../../shared/types'
import { RUN_STATUS } from './labels'
import { RunFeed } from './RunFeed'
import { RunKpis } from './RunKpis'
import { RunShiftPanel } from './RunShiftPanel'
import { RunTop } from './RunTop'

/** Экран прогона эмулятора ТПА. */
export function ReplayRunView({
  run,
  analysis,
  shiftId,
  busy,
  err,
  onCmd,
  onRestart,
}: {
  run: RunInfo
  analysis: Analysis | null
  shiftId: string | null
  busy: boolean
  err: string | null
  onCmd: (action: string, speed?: number) => void
  onRestart: () => void
}) {
  return (
    <Shell
      crumbs={[
        <Link key="s" to="/scenarios">
          Сценарии
        </Link>,
        run.source.title,
      ]}
    >
      <div className="page-head">
        <div>
          <h1>Эмулятор {run.machine}</h1>
          <div className="subtitle">
            Воспроизведение смены {run.template?.shift} в источник «{run.source.title}» · запустил {run.owner}
          </div>
        </div>
        <span className={`pill run-status run-${run.status}`}>
          <i /> {RUN_STATUS[run.status]}
        </span>
      </div>

      <RunTop run={run} busy={busy} err={err} onCmd={onCmd} onRestart={onRestart} />

      {analysis && <RunKpis run={run} analysis={analysis} />}

      <section className="grid-2">
        <RunShiftPanel run={run} analysis={analysis} shiftId={shiftId} />
        <RunFeed run={run} />
      </section>
    </Shell>
  )
}
