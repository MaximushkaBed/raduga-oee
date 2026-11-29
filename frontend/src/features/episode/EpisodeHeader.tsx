/**
 * Шапка экрана 04: интервал эпизода, контекст закрытой смены (только для чтения — норматив,
 * изделие и гнёзда здесь не меняются) и листание «предыдущий / следующий».
 */
import { date } from '../../shared/format'
import { IconBack, IconChevron } from '../../shared/icons'
import { cavitiesLabel, hms } from './notes'
import type { EpisodeDetail } from './types'

/** Заголовок с интервалом, чипами контекста и пейджером эпизодов. */
export function EpisodeHeader({ d, onGo }: { d: EpisodeDetail; onGo: (index: number) => void }) {
  const ep = d.episode
  return (
    <div className="page-head">
      <div>
        <div className="title-row">
          <h1>Замедление цикла</h1>
          <span className="badge-warn">
            <i /> Замедление во время работы
          </span>
        </div>
        <div className="subtitle">
          Интервал:{' '}
          <b className="ink">
            {hms(ep.start)}–{hms(ep.end)}
          </b>
        </div>
      </div>
      <div className="episode-head-right">
        <div className="pickers" aria-label="Контекст смены (только просмотр)">
          <span className="chip-ro">{d.context.machine}</span>
          <span className="chip-ro">{d.context.product}</span>
          <span className="chip-ro">{cavitiesLabel(d.context.active_cavities)}</span>
          <span className="chip-ro">{date(d.context.date)}</span>
        </div>
        <div className="pager">
          <button
            type="button"
            className="btn btn-ghost icon-btn"
            disabled={d.prev === null}
            onClick={() => d.prev && onGo(d.prev)}
            aria-label="Предыдущий эпизод"
          >
            <IconBack />
          </button>
          <span>
            {ep.index} из {d.total}
          </span>
          <button
            type="button"
            className="btn btn-ghost icon-btn"
            disabled={d.next === null}
            onClick={() => d.next && onGo(d.next)}
            aria-label="Следующий эпизод"
          >
            <IconChevron />
          </button>
        </div>
      </div>
    </div>
  )
}
