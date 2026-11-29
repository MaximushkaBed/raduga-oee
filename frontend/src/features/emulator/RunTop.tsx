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
  r,
  busy,
  err,
  onCmd,
  onRestart,
}: {
  r: RunInfo
  busy: boolean
  err: string | null
  onCmd: (action: string, speed?: number) => void
  onRestart: () => void
}) {
  const finished = isRunFinished(r.status)
  return (
    <section className="emu-top">
      <div className="clock">
        <span className="muted small">Время смены (виртуальное)</span>
        <b>{timeSec(r.virtual_now)}</b>
        <div className="progress" aria-label={`Прогресс ${pct(r.progress)}`}>
          <span style={{ width: `${Math.min(100, r.progress * 100)}%` }} />
        </div>
        <div className="progress-scale small muted">
          <span>{time(r.virtual_start)}</span>
          <span>
            событий {int(r.events_delivered)} из {int(r.events_total)}
          </span>
          <span>{time(r.virtual_end)}</span>
        </div>
      </div>
      <div className="emu-controls">
        {r.can_control && !finished && (
          <>
            <div className="segmented" role="radiogroup" aria-label="Скорость">
              {r.speeds.map((v) => (
                <button
                  type="button"
                  key={v}
                  role="radio"
                  aria-checked={r.speed === v}
                  className={r.speed === v ? 'active' : ''}
                  disabled={busy}
                  onClick={() => onCmd('speed', v)}
                >
                  ×{v}
                </button>
              ))}
            </div>
            <div className="actions">
              {r.status === 'running' ? (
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
        {r.can_control && finished && (
          <button type="button" className="btn btn-primary" onClick={onRestart} disabled={busy}>
            Новый прогон с теми же условиями
          </button>
        )}
        {!r.can_control && <p className="muted small">Управляет прогоном только тот, кто его запустил.</p>}
        {err && <div className="alert alert-error">{err}</div>}
        {r.error && <div className="alert alert-error">{r.error}</div>}
      </div>
    </section>
  )
}
