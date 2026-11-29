/**
 * Панель «Смена по мере поступления событий» на живом экране эмулятора: графики циклов и состояний
 * строятся по уже поступившим событиям (анализ воспроизводимой смены), будущих данных на них нет.
 */
import { Link } from 'react-router-dom'
import { qs } from '../../shared/api'
import { IconArrow } from '../../shared/icons'
import type { Analysis, RunInfo } from '../../shared/types'
import { CyclesChart, shiftChartProps, StateBar, StateLegend } from '../charts'
import { RunComparison } from './RunComparison'

/** Графики смены, счётчики остановок и эпизодов, после завершения — сверка с исходной сменой. */
export function RunShiftPanel({
  run,
  analysis,
  shiftId,
}: {
  run: RunInfo
  analysis: Analysis | null
  shiftId: string | null
}) {
  return (
    <div className="panel">
      <div className="panel-head">
        <h2>Смена по мере поступления событий</h2>
        {shiftId && (
          <Link className="link" to={`/shifts/${shiftId}${qs({ source: run.source.slug })}`}>
            Открыть обзор смены <IconArrow />
          </Link>
        )}
      </div>
      {!analysis && <p className="muted">Ожидание первых событий…</p>}
      {analysis && (
        <>
          <CyclesChart {...shiftChartProps(analysis)} />
          <div className="statebar-wrap">
            <StateBar states={analysis.states} start={analysis.context.start} end={analysis.context.end} aligned />
            <StateLegend withUnknown={false} />
          </div>
          <div className="footnote">
            Остановок закрыто: {analysis.events.length}
            {analysis.events.length > 0 && (
              <>
                {' · '}
                <Link to={`/events${qs({ source: run.source.slug, shift: shiftId, status: 'all' })}`}>
                  разобрать в «Событиях»
                </Link>
              </>
            )}
            {' · '}эпизодов замедления: {analysis.episodes.length}
          </div>
        </>
      )}
      {run.comparison && <RunComparison comparison={run.comparison} templateShift={run.template?.shift} />}
    </div>
  )
}
