/**
 * Показатели живого прогона. Пока смена идёт (`metrics.live`), брак и OEE ещё неизвестны —
 * показываем доступность и производительность «на сейчас»; после закрытия смены — итоговые OEE и годные.
 *
 * Происхождение: `metrics.live` ответа `GET /shifts/{id}/analysis` воспроизводимой смены (`metrics.py::_live`) — только прошедшая
 * часть смены по событиям, уже опубликованным виртуальными часами (ADR-0009): A = RUN / прошедшее плановое
 * время, P = выпуск по cycles × t_изд / RUN. Итоговые поля — те же, что на экране 01 (`metrics.py::compute`),
 * брак и годные — из quality_summaries после закрытия смены.
 */
import { int, minutes, pct, timeSec } from '../../shared/format'
import type { Analysis, RunInfo } from '../../shared/types'
import { lastCycleHint, machineStateLabel } from './labels'

/** Четыре плитки: состояние станка, выпуск, доступность/OEE, производительность/годные. */
export function RunKpis({ run, analysis }: { run: RunInfo; analysis: Analysis }) {
  // live есть только у идущей смены: до её конца брак и OEE неизвестны, показываем A и P на сейчас
  const lm = analysis.metrics.live
  const mt = analysis.metrics
  return (
    <section className="kpis">
      <div className="kpi">
        <span className="kpi-label">Состояние станка</span>
        <b className={`kpi-value small-value ${lm?.current_state === 'STOP' ? 'text-stop' : ''}`}>
          {machineStateLabel(lm, run.status)}
        </b>
        <span className="kpi-sub">{lm?.current_state_since ? `с ${timeSec(lm.current_state_since)}` : ' '}</span>
      </div>
      <div className="kpi">
        <span className="kpi-label">Произведено (по циклам)</span>
        <b className="kpi-value">{int(lm ? lm.produced_cycles : mt.produced)}</b>
        <span className="kpi-sub">{lastCycleHint(run.last_cycle)}</span>
      </div>
      <div className="kpi">
        <span className="kpi-label">{lm ? 'Доступность на сейчас' : 'OEE'}</span>
        <b className="kpi-value">{lm ? pct(lm.availability, 1) : pct(mt.oee)}</b>
        <span className="kpi-sub">
          {lm
            ? `работа ${minutes(mt.run_seconds)} из ${minutes(lm.planned_elapsed_seconds)}`
            : `${pct(mt.availability, 1)} × ${pct(mt.performance)} × ${pct(mt.quality)}`}
        </span>
      </div>
      <div className="kpi">
        <span className="kpi-label">{lm ? 'Производительность' : 'Годные'}</span>
        <b className="kpi-value">{lm ? pct(lm.performance, 1) : int(mt.good)}</b>
        <span className="kpi-sub">
          {lm ? 'брак станет известен в конце смены' : `брак ${int(mt.rejected)} · недовыпуск ${int(mt.shortfall)}`}
        </span>
      </div>
    </section>
  )
}
