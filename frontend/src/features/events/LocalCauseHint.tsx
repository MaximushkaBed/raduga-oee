/** Локальная классификация объясняет гипотезу по источникам, выбор мастера хранится в форме решения. */
import { CATEGORY_TITLES } from '../../shared/format'
import type { EventDetail } from '../../shared/types'

export function LocalCauseHint({ hint }: { hint: EventDetail['local_cause_hint'] }) {
  if (!hint) return null
  const category = hint.status === 'proposed' && hint.category ? CATEGORY_TITLES[hint.category] : null
  return (
    <section aria-label="Локальная гипотеза причины">
      <h3>Локальная гипотеза причины</h3>
      {category ? (
        <>
          <p>Байесовский классификатор предложил категорию «{category}».</p>
          {hint.evidence_ids.length > 0 && (
            <p className="muted small">Свидетельства модели — {hint.evidence_ids.join(', ')}.</p>
          )}
        </>
      ) : (
        <p className="muted">Данных для локальной гипотезы недостаточно.</p>
      )}
    </section>
  )
}
