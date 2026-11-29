/**
 * Лента поступивших событий прогона: сообщения, состояния, записи мастера в порядке доставки.
 * Циклы показаны счётчиком и на графике, чтобы лента не тонула в сотнях строк.
 */
import { timeSec } from '../../shared/format'
import type { RunInfo } from '../../shared/types'
import { feedCounts } from './labels'

/** Боковая панель со счётчиками и лентой событий. */
export function RunFeed({ run }: { run: RunInfo }) {
  return (
    <aside className="panel side feed-panel">
      <h3>Поступившие события</h3>
      <div className="feed-counts small muted">{feedCounts(run.counts)}</div>
      <ol className="feed">
        {run.feed?.map((f) => (
          <li key={f.seq} className={`feed-${f.type}`}>
            <span className="feed-time">{timeSec(f.available_at)}</span>
            <span>
              <b>{f.title}</b> {f.text}
            </span>
          </li>
        ))}
      </ol>
      <p className="muted small">Циклы показаны счётчиком и на графике, чтобы лента не тонула в 720 строках.</p>
    </aside>
  )
}
