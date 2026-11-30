/** Итог принятого решения из PUT. На проверке остаются минуты без вердикта мастера. */
import { useEffect, useRef } from 'react'
import { CATEGORY_TITLES, minutes, pct } from '../../shared/format'
import type { Assessment } from '../../shared/types'
import type { DecisionResult } from './decision'

export function DecisionReceipt({
  result,
  currentRevision,
  assessment,
}: {
  result: DecisionResult
  currentRevision: number
  assessment?: Assessment
}) {
  const region = useRef<HTMLElement>(null)
  // После сохранения кнопка исчезает. Фокус остаётся у результата, в том числе в прокручиваемой панели.
  useEffect(() => {
    region.current?.focus()
  }, [result])
  const { allocation, invariants } = result
  const before = allocation.from_category === 'pending' ? 'На проверке' : CATEGORY_TITLES[allocation.from_category]
  const after = CATEGORY_TITLES[allocation.to_category]
  return (
    <section className="decision-receipt" aria-label="Результат сохранения" ref={region} tabIndex={-1}>
      <strong role="status">Решение сохранено</strong>
      <p>
        <b>{minutes(allocation.seconds)}</b> ·{' '}
        {allocation.from_category === allocation.to_category
          ? `Остаются в категории «${after}»`
          : `${before} → ${after}`}
      </p>
      {allocation.from_category === 'pending' &&
        assessment?.category_title &&
        assessment.category !== allocation.to_category && (
          <p>
            ИИ предлагал «{assessment.category_title}». Мастер выбрал «{after}».
          </p>
        )}
      {currentRevision > result.applied_revision && (
        <p>
          Это результат версии {result.applied_revision}. Сейчас действует версия {currentRevision}.
        </p>
      )}
      {/* invariants из PUT: STOP в плановом окне по состояниям, OEE по годным ОТК, идеальному темпу и плану. */}
      <dl>
        <div>
          <dt>Общий простой</dt>
          <dd>{minutes(invariants.stop_seconds)}</dd>
        </div>
        <div>
          <dt>OEE</dt>
          <dd>{invariants.oee == null ? '— · нет расчёта' : pct(invariants.oee)}</dd>
        </div>
      </dl>
    </section>
  )
}
