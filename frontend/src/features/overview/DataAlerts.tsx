/**
 * Предупреждения о полноте данных на экране 01: «смена идёт» (показатели за прошедшую часть) или
 * «неполные данные» (полный OEE и выполнение неизвестны — числа ниже относятся к наблюдаемой части).
 */
import { minutes, pct, timeSec } from '../../shared/format'
import type { Analysis } from '../../shared/types'

const observedReason = {
  quality_missing: 'Нет сводки ОТК.',
  quality_scope: 'Сводка ОТК охватывает всю смену. Выпуск за известное время отдельно не указан.',
  state_coverage: 'По ленте состояний нельзя установить наблюдаемое плановое время.',
  cycle_coverage: 'Интервалы циклов не подтверждают всё зарегистрированное время работы.',
  quality_mismatch: 'Количество изделий в записях циклов и ОТК не согласовано.',
}

export function DataAlerts({ analysis }: { analysis: Analysis }) {
  const mt = analysis.metrics
  const period = analysis.observed_period
  return (
    <>
      {mt.open && mt.live && (
        <div className="alert alert-info" role="status">
          <strong>Смена идёт.</strong> Данные на {timeSec(mt.live.as_of)} ({analysis.context.source_title}); показатели
          за прошедшую часть: доступность {pct(mt.live.availability, 1)}, производительность{' '}
          {pct(mt.live.performance, 1)}. Брак, OEE и выполнение задания станут известны в конце смены.
        </div>
      )}
      {!mt.complete && !mt.open && (
        <div className="alert alert-warn" role="status">
          <strong>Неполные данные.</strong>{' '}
          {mt.no_signal_seconds > 0 && (
            <>
              Нет связи {minutes(mt.no_signal_seconds)}, покрытие {pct(mt.coverage, 1)}.{' '}
            </>
          )}
          {mt.quality_scope === 'observed_cycles_only' && (
            <>Сводка качества относится только к зарегистрированным циклам. </>
          )}
          Полный OEE и выполнение задания неизвестны.
          {/* observed_period.oee — годные из ОТК × идеальное время изделия / секунды RUN и STOP из ленты станка. */}
          {period && (
            <div>
              {period.oee === null
                ? `OEE за наблюдаемое время неизвестен. ${observedReason[period.reason]}`
                : `OEE за наблюдаемое время — ${pct(period.oee, 1)} за ${minutes(period.observed_seconds)}.`}
            </div>
          )}
        </div>
      )}
    </>
  )
}
