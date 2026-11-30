/** Консультация по выбранному станку. Запрос идёт только по кнопке; проверки открывают учтённые смены. */
import { Link } from 'react-router-dom'
import { useSession } from '../../app/session'
import { canExplain, type CheckView } from '../../shared/aiExplanation'
import { orgUrl, qs } from '../../shared/api'
import { int, minutes } from '../../shared/format'
import { plural } from '../../shared/plural'
import { AiExplain } from '../ai/AiExplain'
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

const describe =
  (source: string) =>
  (check: Check): CheckView => ({
    key: check.shift_id + ':' + check.action,
    href: checkUrl(check, source),
    text: `${ACTIONS[check.action]} · ${check.shift}`,
    basis: checkBasis(check),
  })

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
  if (!org || !canExplain(caps, machine)) return null

  return (
    <AiExplain<Check, Explanation>
      key={`${machine}|${source}`}
      url={orgUrl(org, `/machines/${encodeURIComponent(machine)}/explanation${qs({ source })}`)}
      ariaLabel={`Пояснение ИИ по ${machine}`}
      label="Объяснить работу станка с ИИ"
      busyLabel="ИИ изучает смены…"
      describe={describe(source)}
      fallback={<Link to={`/shifts/${latest.shift_id}${qs({ source })}`}>Открыть смену {latest.shift}</Link>}
      footer={(data) => (
        <small className="muted">
          По данным {data.shifts_considered} {plural(data.shifts_considered, 'смены', 'смен', 'смен')} · {data.model}
        </small>
      )}
    />
  )
}
