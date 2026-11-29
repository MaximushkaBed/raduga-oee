/**
 * Шапка экрана 04: интервал эпизода, контекст закрытой смены (только для чтения — норматив,
 * изделие и гнёзда здесь не меняются) и листание «предыдущий / следующий».
 */
import { date } from '../../shared/format'
import { IconBack, IconChevron } from '../../shared/icons'
import { cavitiesLabel, hms } from './notes'
import type { EpisodeDetail } from './types'

/** Заголовок с интервалом, чипами контекста и пейджером эпизодов. */
export function EpisodeHeader({ detail, onGo }: { detail: EpisodeDetail; onGo: (index: number) => void }) {
  const ep = detail.episode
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
          <span className="chip-ro">{detail.context.machine}</span>
          <span className="chip-ro">{detail.context.product}</span>
          <span className="chip-ro">{cavitiesLabel(detail.context.active_cavities)}</span>
          <span className="chip-ro">{date(detail.context.date)}</span>
        </div>
        <div className="pager">
          <button
            type="button"
            className="btn btn-ghost icon-btn"
            disabled={detail.prev === null}
            onClick={() => detail.prev && onGo(detail.prev)}
            aria-label="Предыдущий эпизод"
          >
            <IconBack />
          </button>
          <span>
            {ep.index} из {detail.total}
          </span>
          <button
            type="button"
            className="btn btn-ghost icon-btn"
            disabled={detail.next === null}
            onClick={() => detail.next && onGo(detail.next)}
            aria-label="Следующий эпизод"
          >
            <IconChevron />
          </button>
        </div>
      </div>
    </div>
  )
}
