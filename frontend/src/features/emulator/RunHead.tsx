/**
 * Шапка прогона по сценарию «День N из M · статус · виртуальное время» — общая для экранов 06
 * (симуляция) и 07 (прогноз). Ссылки по краям у экранов разные, поэтому приходят слотами.
 */
import type { ReactNode } from 'react'
import { date, timeSec } from '../../shared/format'
import type { RunInfo } from '../../shared/types'
import { SCENARIO_RUN_STATUS } from './labels'

/** `start`/`end` — что стоит до и после блока дня, статуса и времени. */
export function RunHead({ run, start, end }: { run: RunInfo; start?: ReactNode; end?: ReactNode }) {
  // шапка только у прогона по сценарию, поэтому scenario здесь всегда есть
  const s = run.scenario!
  return (
    <div className="run-head">
      {start}
      <b>
        День {s.day_now} из {s.days_total}
      </b>
      <span className={`run-status run-${run.status}`}>
        <i /> {SCENARIO_RUN_STATUS[run.status]}
      </span>
      <span className="muted">
        {date(run.virtual_now)} · {timeSec(run.virtual_now)}
      </span>
      {end}
    </div>
  )
}
