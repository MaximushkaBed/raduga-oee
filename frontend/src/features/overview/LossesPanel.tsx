/**
 * Блок «Структура потерь» экрана 01: полоса и разбивка потерь в штуках (остановки, замедления, брак).
 * Без `losses` от сервера (неизвестные интервалы или неполная сводка качества) потери не выводятся.
 */
import { int } from '../../shared/format'
import { type Losses, lossShares } from './shiftView'

/** Полоса структуры потерь: доли остановок, замедлений и брака от суммы потерь. */
function LossBar({ losses }: { losses: Losses }) {
  const w = lossShares(losses)
  return (
    <div
      className="lossbar"
      role="img"
      aria-label={`Остановки ${int(losses.stops_units)}, замедления ${int(losses.slowdown_units)}, брак ${int(losses.scrap_units)} шт`}
    >
      <span className="dot-stop" style={{ width: w.stops }} />
      <span className="dot-slow" style={{ width: w.slowdown }} />
      <span className="dot-scrap" style={{ width: w.scrap }} />
    </div>
  )
}

export function LossesPanel({ losses }: { losses: Losses | null }) {
  if (!losses)
    return (
      <div className="losses">
        <h3>Структура потерь</h3>
        <p className="muted">Не рассчитывается: в смене есть неизвестные интервалы или неполная сводка качества.</p>
      </div>
    )
  return (
    <div className="losses">
      <h3>Структура потерь</h3>
      {/* metrics.losses (metrics.py::compute), база — теоретический максимум planned_seconds / t_изд (shifts):
          остановки = STOP / t_изд (state_observations), замедления = RUN / t_изд − produced, брак = rejected
          (quality_summaries); это другая база, чем недовыпуск к заданию */}
      <div className="muted small">К максимуму {int(losses.max_units)} шт</div>
      <LossBar losses={losses} />
      <dl>
        <div>
          <dt>
            <i className="dot dot-stop" /> Остановки
          </dt>
          <dd>{int(losses.stops_units)} шт</dd>
        </div>
        <div>
          <dt>
            <i className="dot dot-slow" /> Замедления
          </dt>
          <dd>{int(losses.slowdown_units)} шт</dd>
        </div>
        <div>
          <dt>
            <i className="dot dot-scrap" /> Брак
          </dt>
          <dd>{int(losses.scrap_units)} шт</dd>
        </div>
        <div className="total">
          <dt>Всего</dt>
          <dd>{int(losses.total_units)} шт</dd>
        </div>
      </dl>
    </div>
  )
}
