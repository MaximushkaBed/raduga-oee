/**
 * Предупреждения о полноте данных на экране 01: «смена идёт» (показатели за прошедшую часть) или
 * «неполные данные» (полный OEE и выполнение неизвестны — числа ниже относятся к наблюдаемой части).
 */
import { minutes, pct, timeSec } from '../../shared/format'
import type { Analysis } from '../../shared/types'

export function DataAlerts({ analysis }: { analysis: Analysis }) {
  const mt = analysis.metrics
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
          Полный OEE и выполнение задания неизвестны; числа ниже относятся к наблюдаемой части.
        </div>
      )}
    </>
  )
}
