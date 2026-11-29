/**
 * Боковая колонка экрана 01: «Требует внимания» (замедления со ссылками на 04 и 11) и структура потерь.
 */
import { Link } from 'react-router-dom'
import { qs } from '../../shared/api'
import { IconArrow } from '../../shared/icons'
import type { Analysis } from '../../shared/types'
import { LossesPanel } from './LossesPanel'
import { episodeSitesPhrase } from './shiftView'

/** Блок внимания есть только при эпизодах замедления; «Что, если…» (экран 11) — только при полных данных смены. */
export function OverviewAside({
  analysis,
  source,
  shiftId,
  onSelectEpisode,
}: {
  analysis: Analysis
  source: string
  shiftId: string | undefined
  onSelectEpisode: (i: number) => void
}) {
  const mt = analysis.metrics
  return (
    <aside className="panel side">
      {analysis.episodes.length > 0 && (
        <div className="attention">
          <div className="eyebrow">Требует внимания</div>
          <h3>{analysis.status === 'completed' ? 'В смене было замедление' : 'Станок работает. Темп снижается.'}</h3>
          <p>
            {Math.round(analysis.episodes[0].avg_duration_s)} с вместо {mt.ideal_cycle_s} с на{' '}
            {episodeSitesPhrase(analysis.episodes.length)} смены, пока станок работал.
          </p>
          <div className="attention-links">
            <button type="button" className="link" onClick={() => onSelectEpisode(analysis.episodes[0].index)}>
              Разобрать замедления <IconArrow />
            </button>
            {mt.complete && (
              <Link className="link" to={`/scenarios/compare${qs({ source, shift: shiftId })}`}>
                Что, если убрать замедления? <IconArrow />
              </Link>
            )}
          </div>
        </div>
      )}
      <LossesPanel losses={mt.losses} />
    </aside>
  )
}
