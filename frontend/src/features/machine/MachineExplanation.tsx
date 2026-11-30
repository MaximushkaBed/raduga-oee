/** Консультация по выбранному станку. Запрос идёт только по кнопке; проверки открывают учтённые смены. */
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useSession } from '../../app/session'
import { canExplain, explanationErrorText } from '../../shared/aiExplanation'
import { api, orgUrl, qs } from '../../shared/api'
import { int, minutes } from '../../shared/format'
import { IconSpark } from '../../shared/icons'
import { plural } from '../../shared/plural'
import type { HistoryShift } from './history'

const ACTIONS = {
  signal: 'Проверить интервалы без связи',
  stops: 'Разобрать остановки по записям смены',
  output: 'Сверить выпуск и брак с заданием',
  timeline: 'Посмотреть ход смены',
}

type CheckBasis = Pick<
  HistoryShift,
  'open' | 'complete' | 'good' | 'target_good' | 'stop_seconds' | 'no_signal_seconds'
> & {
  pending_events: number
  rejected: number | null
}
type Check = { action: keyof typeof ACTIONS; shift: string; shift_id: string; basis: CheckBasis }
type Explanation = { explanation: string; checks: Check[]; shifts_considered: number; model: string }
type State = { kind: 'idle' | 'loading' } | { kind: 'ready'; data: Explanation } | { kind: 'error'; message: string }

function checkUrl(check: Check, source: string) {
  if (check.action === 'stops') return `/events${qs({ source, shift: check.shift_id, status: 'all' })}`
  return `/shifts/${encodeURIComponent(check.shift_id)}${qs({ source, tab: check.action === 'output' ? 'output' : 'states' })}`
}

/** Числа берём из снимка сервера, на котором модель выбрала эту проверку. */
function checkBasis({ action, basis }: Check) {
  switch (action) {
    case 'signal':
      return `Без связи ${minutes(basis.no_signal_seconds)}`
    case 'stops':
      return `Простой ${minutes(basis.stop_seconds)} · на проверке ${int(basis.pending_events)}`
    case 'output':
      return `${basis.complete ? 'Годные' : 'Годные по учтённой части'} ${int(basis.good)} из ${int(basis.target_good)} · брак ${int(basis.rejected)} шт`
    case 'timeline':
      return basis.open ? 'Смена идёт' : basis.complete ? 'Смена завершена' : 'Неполные данные'
  }
}

function Observation({ text }: { text: string }) {
  const end = text.length > 220 ? text.search(/[.!?]\s+\S/u) : -1
  if (end < 0) return <p>{text}</p>
  return (
    <>
      <p>{text.slice(0, end + 1)}</p>
      <details>
        <summary>Подробнее о наблюдении</summary>
        <p>{text.slice(end + 1).trimStart()}</p>
      </details>
    </>
  )
}

export function MachineExplanation({
  machine,
  source,
  latest,
}: {
  machine: string
  source: string
  latest: HistoryShift
}) {
  const { org, caps } = useSession()
  const [state, setState] = useState<State>({ kind: 'idle' })
  if (!org || !canExplain(caps, machine)) return null

  async function ask() {
    setState({ kind: 'loading' })
    try {
      const data = await api.post<Explanation>(
        orgUrl(org!, `/machines/${encodeURIComponent(machine)}/explanation${qs({ source })}`),
      )
      setState({ kind: 'ready', data })
    } catch (e) {
      setState({ kind: 'error', message: explanationErrorText(e) })
    }
  }

  return (
    <section className="machine-explanation" aria-label={`Пояснение ИИ по ${machine}`}>
      <button type="button" className="btn btn-ghost" onClick={() => void ask()} disabled={state.kind === 'loading'}>
        <IconSpark width={18} height={18} aria-hidden="true" />
        {state.kind === 'loading'
          ? 'ИИ изучает смены…'
          : state.kind === 'ready'
            ? 'Обновить пояснение'
            : 'Объяснить работу станка с ИИ'}
      </button>
      <div aria-live="polite">
        {state.kind === 'ready' && (
          <div className="machine-advice">
            <Observation text={state.data.explanation} />
            <h3>Что проверить</h3>
            <ul>
              {state.data.checks.map((check) => (
                <li key={check.shift_id + ':' + check.action}>
                  <Link to={checkUrl(check, source)}>
                    {ACTIONS[check.action]} · {check.shift}
                  </Link>
                  <small className="muted machine-check-basis">{checkBasis(check)}</small>
                </li>
              ))}
            </ul>
            <small className="muted">
              По данным {state.data.shifts_considered} {plural(state.data.shifts_considered, 'смены', 'смен', 'смен')} ·{' '}
              {state.data.model}
            </small>
          </div>
        )}
        {state.kind === 'error' && (
          <div className="machine-advice">
            <p role="alert">{state.message}</p>
            <Link to={`/shifts/${latest.shift_id}${qs({ source })}`}>Открыть смену {latest.shift}</Link>
          </div>
        )}
      </div>
    </section>
  )
}
