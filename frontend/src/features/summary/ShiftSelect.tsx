/** Выпадающий список смены для сравнения на экране 16 (с иконкой станка и скрытой подписью для чтецов). */
import { IconMachine } from '../../shared/icons'
import { shiftOptionLabel } from './compare'
import type { ShiftOption } from './types'

export function ShiftSelect({
  label,
  value,
  options,
  onChange,
}: {
  label: string
  value: string
  options: ShiftOption[]
  onChange: (shiftId: string) => void
}) {
  return (
    <label className="select select-icon">
      <span className="sr-only">{label}</span>
      <IconMachine width={18} height={18} />
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map((s) => (
          <option key={s.shift_id} value={s.shift_id}>
            {shiftOptionLabel(s)}
          </option>
        ))}
      </select>
    </label>
  )
}
