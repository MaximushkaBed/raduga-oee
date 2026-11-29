/**
 * Панель «Смена по мере поступления событий» на живом экране эмулятора: графики циклов и состояний
 * строятся по уже поступившим событиям (анализ воспроизводимой смены), будущих данных на них нет.
 */
import { Link } from 'react-router-dom'
import { qs } from '../../shared/api'
import { IconArrow } from '../../shared/icons'
import type { Analysis, RunInfo } from '../../shared/types'
import { CyclesChart, StateBar, StateLegend } from '../charts'
import { shiftChartProps } from '../chartProps'
import { RunComparison } from './RunComparison'

/** Графики смены, счётчики остановок и эпизодов, после завершения — сверка с исходной сменой. */
export function RunShiftPanel({ r, a, shiftId }: { r: RunInfo; a: Analysis | null; shiftId: string | null }) {
  return (
    <div className="panel">
      <div className="panel-head">
        <h2>Смена по мере поступления событий</h2>
        {shiftId && (
          <Link className="link" to={`/shifts/${shiftId}${qs({ source: r.source.slug })}`}>
            Открыть обзор смены <IconArrow />
          </Link>
        )}
      </div>
      {!a && <p className="muted">Ожидание первых событий…</p>}
      {a && (
        <>
          <CyclesChart {...shiftChartProps(a)} />
          <div className="statebar-wrap">
            <StateBar states={a.states} start={a.context.start} end={a.context.end} />
            <StateLegend withUnknown={false} />
          </div>
          <div className="footnote">
            Остановок закрыто: {a.events.length}
            {a.events.length > 0 && (
              <>
                {' · '}
                <Link to={`/events${qs({ source: r.source.slug, shift: shiftId, status: 'all' })}`}>
                  разобрать в «Событиях»
                </Link>
              </>
            )}
            {' · '}эпизодов замедления: {a.episodes.length}
          </div>
        </>
      )}
      {r.comparison && <RunComparison comparison={r.comparison} templateShift={r.template?.shift} />}
    </div>
  )
}
