/**
 * Сводка эпизода замедления: фактический и идеальный цикл, выпуск и потери. Числа считает сервер
 * (`metrics.py`), интерфейс только округляет для показа.
 */
import { int } from '../../shared/format'
import type { EpisodeDetail } from './types'

/** Шесть показателей эпизода. */
export function EpisodeStats({ ep }: { ep: EpisodeDetail['episode'] }) {
  return (
    <section className="ep-stats">
      <div>
        <b>{Math.round(ep.avg_duration_s)} с</b>
        <span>Фактический цикл</span>
      </div>
      <div>
        <b>{ep.ideal_cycle_s} с</b>
        <span>Идеальный цикл</span>
      </div>
      <div>
        <b>{ep.cycles}</b>
        <span>Циклов</span>
      </div>
      <div>
        <b>{int(ep.produced)} шт</b>
        <span>Произведено</span>
      </div>
      <div>
        <b>{int(ep.loss_seconds / 60)} мин</b>
        <span>Потери идеального времени</span>
      </div>
      <div>
        <b>{int(ep.loss_units)} шт</b>
        <span>Эквивалент потери темпа</span>
      </div>
    </section>
  )
}
