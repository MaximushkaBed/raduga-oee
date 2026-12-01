/** Сервер группирует длительности циклов в RUN одной смены, включая учебную копию. */
import { cycleSeconds, int } from '../../shared/format'
import { plural } from '../../shared/plural'
import type { CycleModes } from '../../shared/types'

const cycleCount = (n: number) => `${int(n)} ${plural(n, 'цикл', 'цикла', 'циклов')}`

export function CycleModesPanel({ modes }: { modes?: CycleModes | null }) {
  if (!modes) return null
  return (
    <section aria-labelledby="cycle-modes-title">
      <h3 id="cycle-modes-title">Режимы работы по длительности цикла</h3>
      {modes.status === 'available' ? (
        <>
          <p>
            Локальная модель k-means разделила {cycleCount(modes.sample_size)} в состоянии RUN на две группы по
            длительности.
          </p>
          {/* cycle_modes.fast/slow: центр группы — средняя длительность завершённых циклов из cycles, отобранных по интервалам RUN из state_observations. */}
          <dl className="accounting-facts">
            <div>
              <dt>Быстрый режим</dt>
              <dd>
                {cycleSeconds(modes.fast.mean_s)} в среднем · {cycleCount(modes.fast.count)}
              </dd>
            </div>
            <div>
              <dt>Медленный режим</dt>
              <dd>
                {cycleSeconds(modes.slow.mean_s)} в среднем · {cycleCount(modes.slow.count)}
              </dd>
            </div>
          </dl>
          <p className="muted small">
            Группы показывают, с какой скоростью шёл выпуск. Причину замедления мастер проверяет по записям смены.
          </p>
        </>
      ) : (
        <p className="muted">
          {modes.reason === 'insufficient_cycles'
            ? `Для сравнения режимов пока мало наблюдений. Завершённых циклов в RUN — ${int(modes.sample_size)}.`
            : `Два различимых режима выделить не удалось. Завершённых циклов в RUN — ${int(modes.sample_size)}.`}
        </p>
      )}
    </section>
  )
}
