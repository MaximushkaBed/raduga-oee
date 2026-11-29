/**
 * Живой экран воспроизведения исторической смены (`kind = 'replay'`): шапка, часы и управление,
 * показатели, графики по поступившим событиям и лента. Данные и опрос — в `RunPage`.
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
  r,
  a,
  shiftId,
  busy,
  err,
  onCmd,
  onRestart,
}: {
  r: RunInfo
  a: Analysis | null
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
        r.source.title,
      ]}
    >
      <div className="page-head">
        <div>
          <h1>Эмулятор {r.machine}</h1>
          <div className="subtitle">
            Воспроизведение смены {r.template?.shift} в источник «{r.source.title}» · запустил {r.owner}
          </div>
        </div>
        <span className={`pill run-status run-${r.status}`}>
          <i /> {RUN_STATUS[r.status]}
        </span>
      </div>

      <RunTop r={r} busy={busy} err={err} onCmd={onCmd} onRestart={onRestart} />

      {a && <RunKpis r={r} a={a} />}

      <section className="grid-2">
        <RunShiftPanel r={r} a={a} shiftId={shiftId} />
        <RunFeed r={r} />
      </section>
    </Shell>
  )
}
