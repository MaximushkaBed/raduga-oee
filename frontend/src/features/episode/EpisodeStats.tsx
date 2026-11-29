/**
 * Сводка эпизода замедления: фактический и идеальный цикл, выпуск и потери. Числа считает сервер
 * (`metrics.py`), интерфейс только округляет для показа.
 */
import { int } from '../../shared/format'
import type { EpisodeDetail } from './types'

/** Шесть показателей эпизода. */
export function EpisodeStats({ episode }: { episode: EpisodeDetail['episode'] }) {
  return (
    <section className="ep-stats">
      <div>
        <b>{Math.round(episode.avg_duration_s)} с</b>
        <span>Фактический цикл</span>
      </div>
      <div>
        <b>{episode.ideal_cycle_s} с</b>
        <span>Идеальный цикл</span>
      </div>
      <div>
        <b>{episode.cycles}</b>
        <span>Циклов</span>
      </div>
      <div>
        <b>{int(episode.produced)} шт</b>
        <span>Произведено</span>
      </div>
      <div>
        <b>{int(episode.loss_seconds / 60)} мин</b>
        <span>Потери идеального времени</span>
      </div>
      <div>
        <b>{int(episode.loss_units)} шт</b>
        <span>Эквивалент потери темпа</span>
      </div>
    </section>
  )
}
