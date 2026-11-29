/**
 * Выбор станка и даты в шапке экрана 01. Загружает `GET /shifts?source=…` и переходит на
 * существующую смену, а не собирает адрес из выбранных значений.
 */
import { api, orgUrl, qs } from '../../shared/api'
import { date } from '../../shared/format'
import type { Analysis, ShiftSummary } from '../../shared/types'
import { useAsync } from '../../shared/useAsync'
import { useSession } from '../../app/session'

/**
 * Выбор станка и даты выбирает существующую доступную смену; источник не переключается молча —
 * он показан отдельной плашкой только для чтения.
 * @param current контекст открытой смены (станок и дата — текущие значения списков).
 * @param onPick вызывается с id найденной смены.
 */
export function ShiftPicker({
  org,
  source,
  current,
  onPick,
}: {
  org: string
  source: string
  current: Analysis['context']
  onPick: (shiftId: string) => void
}) {
  const { caps } = useSession()
  const { data } = useAsync(
    () => api.get<{ data: ShiftSummary[] }>(orgUrl(org, `/shifts${qs({ source })}`)),
    [org, source],
  )
  const shifts = data?.data ?? []
  const machines = Array.from(new Set(shifts.map((s) => s.machine))).sort()
  const dates = Array.from(new Set(shifts.filter((s) => s.machine === current.machine).map((s) => s.date))).sort()
  const sourceTitle = caps?.sources.find((s) => s.slug === source)?.title ?? source

  // при смене станка пытаемся сохранить дату; если на этом станке её нет — берём его первую смену
  const pick = (machine: string, day: string | null) => {
    const sameMachine = shifts.filter((s) => s.machine === machine)
    const hit = sameMachine.find((s) => s.date === day) ?? sameMachine[0]
    if (hit) onPick(hit.id)
  }

  return (
    <div className="pickers">
      <label className="select">
        <span className="sr-only">Станок</span>
        <select value={current.machine} onChange={(e) => pick(e.target.value, current.date)}>
          {machines.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>
      </label>
      <label className="select">
        <span className="sr-only">Дата смены</span>
        <select value={current.date} onChange={(e) => pick(current.machine, e.target.value)}>
          {dates.map((d) => (
            <option key={d} value={d}>
              {date(d)}
            </option>
          ))}
        </select>
      </label>
      <span className="source-chip" title="Источник данных">
        <i /> {sourceTitle}
      </span>
    </div>
  )
}
