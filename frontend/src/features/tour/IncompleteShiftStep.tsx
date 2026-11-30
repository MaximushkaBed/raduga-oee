/** Три шага S10 показывают границы наблюдения, исходную запись и расходящиеся свидетельства. */
import { int, minutes, pct, range } from '../../shared/format'
import type { EventDetail } from '../../shared/types'
import { EvidenceList } from '../events/EvidenceList'
import type { QualityScope, TourOverview } from './tour'
import { TourEventFacts } from './TourParts'

export function IncompleteShiftStep({
  step,
  overview,
  event,
  completed,
  scope,
  onScope,
}: {
  step: number
  overview: TourOverview
  event: EventDetail
  completed: boolean
  scope: QualityScope | null
  onScope: (value: QualityScope) => void
}) {
  if (step === 1)
    return (
      <>
        <h1>Обзор неполной смены S10</h1>
        <p className="subtitle">{overview.machine} · данные за зарегистрированную часть смены</p>
        {/* observed_good берётся из quality_summaries. API возвращает oee=null при неполном покрытии плановых интервалов. */}
        <dl className="tour-facts">
          <div>
            <dt>Годные по зарегистрированным циклам</dt>
            <dd>{int(overview.observed_good)}</dd>
          </div>
          <div>
            <dt>Задание на смену</dt>
            <dd>{int(overview.target_good)}</dd>
          </div>
          <div>
            <dt>OEE за всю смену</dt>
            <dd>{pct(overview.oee)}</dd>
          </div>
          <div>
            <dt>Покрытие планового времени</dt>
            <dd>{pct(overview.coverage)}</dd>
          </div>
        </dl>
        <p>
          Связь отсутствовала {minutes(overview.no_signal_seconds)}. Выпуск и состояние станка в этот период неизвестны.
        </p>
      </>
    )
  if (step === 2) {
    const gap = overview.signal_gap
    return (
      <>
        <h1>Интервал без связи</h1>
        {gap ? (
          <>
            <p>
              {range(gap.payload.start, gap.payload.end)} · {minutes(overview.no_signal_seconds)} без связи
            </p>
            <details className="history" open>
              <summary>
                Исходная запись · {gap.filename}, строка {gap.row}
              </summary>
              <dl className="tour-facts">
                <div>
                  <dt>Идентификатор</dt>
                  <dd>{gap.payload.record_id}</dd>
                </div>
                <div>
                  <dt>Состояние</dt>
                  <dd>{gap.payload.state}</dd>
                </div>
                <div>
                  <dt>Станок</dt>
                  <dd>{gap.payload.machine_id}</dd>
                </div>
              </dl>
            </details>
            <p>Учтённый простой за смену — {minutes(overview.stop_seconds)}. Потеря связи учитывается отдельно.</p>
          </>
        ) : (
          <p role="alert">Исходная запись интервала недоступна. Обновите страницу, чтобы повторить загрузку.</p>
        )}
      </>
    )
  }
  return (
    <>
      <h1>Свидетельства остановки</h1>
      <TourEventFacts event={event} />
      <EvidenceList evidence={event.evidence} canReadRaw={false} onOpenRaw={() => undefined} />
      {completed ? (
        <p>Сводка ОТК охватывает зарегистрированные циклы. Причина остановки требует уточнения.</p>
      ) : (
        <fieldset>
          <legend>Какую часть смены охватывает сводка ОТК?</legend>
          <label>
            <input
              type="radio"
              name="quality-scope"
              checked={scope === 'whole_shift'}
              onChange={() => onScope('whole_shift')}
            />{' '}
            Всю смену
          </label>
          <label>
            <input
              type="radio"
              name="quality-scope"
              checked={scope === 'observed_cycles_only'}
              onChange={() => onScope('observed_cycles_only')}
            />{' '}
            Только зарегистрированные циклы
          </label>
        </fieldset>
      )}
    </>
  )
}
