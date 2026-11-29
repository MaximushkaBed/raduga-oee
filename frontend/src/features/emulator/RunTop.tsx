/**
 * Верх живого экрана эмулятора: виртуальные часы смены с прогрессом и управление прогоном.
 * Кнопки показываются только владельцу прогона (`can_control`), а после завершения остаётся
 * лишь «Новый прогон с теми же условиями».
 */
import { int, pct, time, timeSec } from '../../shared/format'
import type { RunInfo } from '../../shared/types'
import { isRunFinished } from './labels'

/** Часы и управление прогоном воспроизведения смены. */
export function RunTop({
  run,
  busy,
  err,
  onCmd,
  onRestart,
}: {
  run: RunInfo
  busy: boolean
  err: string | null
  onCmd: (action: string, speed?: number) => void
  onRestart: () => void
}) {
  const finished = isRunFinished(run.status)
  return (
    <section className="emu-top">
      <div className="clock">
        <span className="muted small">Время смены (виртуальное)</span>
        <b>{timeSec(run.virtual_now)}</b>
        <div className="progress" aria-label={`Прогресс ${pct(run.progress)}`}>
          <span style={{ width: `${Math.min(100, run.progress * 100)}%` }} />
        </div>
        <div className="progress-scale small muted">
          <span>{time(run.virtual_start)}</span>
          <span>
            событий {int(run.events_delivered)} из {int(run.events_total)}
          </span>
          <span>{time(run.virtual_end)}</span>
        </div>
      </div>
      <div className="emu-controls">
        {run.can_control && !finished && (
          <>
            <div className="segmented" role="radiogroup" aria-label="Скорость">
              {run.speeds.map((v) => (
                <button
                  type="button"
                  key={v}
                  role="radio"
                  aria-checked={run.speed === v}
                  className={run.speed === v ? 'active' : ''}
                  disabled={busy}
                  onClick={() => onCmd('speed', v)}
                >
                  ×{v}
                </button>
              ))}
            </div>
            <div className="actions">
              {run.status === 'running' ? (
                <button type="button" className="btn btn-ghost" onClick={() => onCmd('pause')} disabled={busy}>
                  Пауза
                </button>
              ) : (
                <button type="button" className="btn btn-primary" onClick={() => onCmd('resume')} disabled={busy}>
                  Продолжить
                </button>
              )}
              <button type="button" className="btn btn-ghost" onClick={() => onCmd('finish')} disabled={busy}>
                До конца смены
              </button>
            </div>
          </>
        )}
        {run.can_control && finished && (
          <button type="button" className="btn btn-primary" onClick={onRestart} disabled={busy}>
            Новый прогон с теми же условиями
          </button>
        )}
        {!run.can_control && <p className="muted small">Управляет прогоном только тот, кто его запустил.</p>}
        {err && <div className="alert alert-error">{err}</div>}
        {run.error && <div className="alert alert-error">{run.error}</div>}
      </div>
    </section>
  )
}
