/**
 * Переход между сменами на разборе остановок. Очередь показывает остановки одной смены, а из «Аналитики»
 * мастер приходит разбирать простой всего периода: без переключателя дальше первой смены было не уйти.
 * Список — `GET /shifts?source=` (поле `pending_events` считает сервер); «Следующая на проверке» ведёт
 * к ближайшей по времени смене после текущей, где остались неразобранные остановки.
 */
import { listContext } from './scope'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { api, orgUrl, qs } from '../../shared/api'
import { date } from '../../shared/format'
import type { ShiftSummary } from '../../shared/types'
import { useAsync } from '../../shared/useAsync'

/** Ближайшая смена после текущей (по порядку списка), где остались остановки на проверке; затем — с начала. */
export function nextPending(shifts: ShiftSummary[], current: string | null): ShiftSummary | null {
  const i = shifts.findIndex((s) => s.id === current)
  const after = [...shifts.slice(i + 1), ...shifts.slice(0, Math.max(i, 0))]
  return after.find((s) => s.pending_events > 0 && s.id !== current) ?? null
}

export function ShiftSwitcher({ org, source, shiftId }: { org: string; source: string; shiftId: string | null }) {
  const [search] = useSearchParams()
  const navigate = useNavigate()
  const { data } = useAsync(
    () => api.get<{ data: ShiftSummary[] }>(orgUrl(org, `/shifts${qs({ source })}`)),
    [org, source],
  )
  const shifts = data?.data ?? []
  if (shifts.length < 2) return null
  const open = (id: string) =>
    navigate(`/events${qs({ source, shift: id, status: 'pending', ...listContext(search) })}`)
  const next = nextPending(shifts, shiftId)
  return (
    <div className="shift-switcher">
      <label className="select">
        <span className="sr-only">Смена для разбора</span>
        <select value={shiftId ?? ''} onChange={(e) => open(e.target.value)}>
          {shifts.map((s) => (
            <option key={s.id} value={s.id}>
              {s.external_id} · {s.machine} · {date(s.date)}
              {s.pending_events > 0 ? ` — ${s.pending_events} на проверке` : ' — разобрана'}
            </option>
          ))}
        </select>
      </label>
      {next ? (
        <button type="button" className="btn" onClick={() => open(next.id)}>
          Следующая смена на проверке: {next.external_id} →
        </button>
      ) : (
        <span className="muted small">Других смен с остановками на проверке нет</span>
      )}
    </div>
  )
}
