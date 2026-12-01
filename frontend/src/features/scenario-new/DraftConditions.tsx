/**
 * Поля «Условия сценария» в редакторе черновика: рост цикла, доля брака, задание и события.
 * Границы полей — подсказка для ввода; окончательную проверку делает сервер (`validation`).
 */
import { STOP_PROFILE_LABELS } from '../../shared/stopProfiles'
import type { ScenarioSpec, StopProfile } from '../../shared/types'
import { cycleGrowthHint, rejectRateHint } from './draft'

type Effects = ScenarioSpec['effects']

/** Сетка условий; значения и их изменения держит `DraftEditor`. */
export function DraftConditions({
  idealCycleS,
  eff,
  onEff,
  target,
  onTarget,
}: {
  idealCycleS: number
  eff: Effects
  onEff: (eff: Effects) => void
  target: number
  onTarget: (target: number) => void
}) {
  return (
    <div className="cond-grid">
      <label className="field">
        Рост цикла к последнему дню, ×
        <input
          type="number"
          step={0.05}
          min={1}
          max={4}
          value={eff.cycle_multiplier_end}
          onChange={(ev) => onEff({ ...eff, cycle_multiplier_end: Number(ev.target.value) })}
        />
        <span className="muted small">{cycleGrowthHint(idealCycleS, eff.cycle_multiplier_end)}</span>
      </label>
      <label className="field">
        Доля брака
        <input
          type="number"
          step={0.01}
          min={0}
          max={1}
          value={eff.reject_rate}
          onChange={(ev) => onEff({ ...eff, reject_rate: Number(ev.target.value) })}
        />
        <span className="muted small">{rejectRateHint(eff.reject_rate)}</span>
      </label>
      <label className="field">
        Задание на смену, годных
        <input type="number" min={0} value={target} onChange={(ev) => onTarget(Number(ev.target.value))} />
      </label>
      <label className="field">
        Фоновые остановки
        <select
          value={eff.stop_profile ?? 'mixed'}
          onChange={(ev) => onEff({ ...eff, stop_profile: ev.target.value as StopProfile })}
        >
          {Object.entries(STOP_PROFILE_LABELS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <div className="field">
        События
        <label className="check">
          <input
            type="checkbox"
            checked={eff.raw_material_delays}
            onChange={(ev) => onEff({ ...eff, raw_material_delays: ev.target.checked })}
          />{' '}
          Задержки сырья
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={eff.signal_gaps}
            onChange={(ev) => onEff({ ...eff, signal_gaps: ev.target.checked })}
          />{' '}
          Пропуски связи
        </label>
      </div>
    </div>
  )
}
