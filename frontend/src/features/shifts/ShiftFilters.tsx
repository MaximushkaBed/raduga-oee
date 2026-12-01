/** Отбор смен на экране мастера. Значения хранятся в адресе, поэтому работают прямая ссылка и возврат. */
import { IconSearch } from '../../shared/icons'
import { hasShiftFilters, type ShiftFilter } from './filters'

export function ShiftFilters({
  params,
  machines,
  onChange,
  onReset,
}: {
  params: URLSearchParams
  machines: string[]
  onChange: (key: ShiftFilter, value: string) => void
  onReset: () => void
}) {
  const from = params.get('from') ?? ''
  const to = params.get('to') ?? ''
  const machine = params.get('machine') ?? ''
  return (
    <section className="shift-filters" aria-label="Фильтры смен">
      <label className="field shift-query">
        Поиск по списку
        <span className="search-input">
          <IconSearch />
          <input
            type="search"
            value={params.get('q') ?? ''}
            placeholder="Смена, станок, изделие"
            onChange={(e) => onChange('q', e.target.value)}
          />
        </span>
      </label>
      <label className="field">
        Станок
        <select value={machine} onChange={(e) => onChange('machine', e.target.value)}>
          <option value="">Все станки</option>
          {machine && !machines.includes(machine) && <option value={machine}>Из ссылки</option>}
          {machines.map((m) => (
            <option key={m}>{m}</option>
          ))}
        </select>
      </label>
      <label className="field">
        Итог смены
        <select value={params.get('result') ?? ''} onChange={(e) => onChange('result', e.target.value)}>
          <option value="">Все итоги</option>
          <option value="below">Не выполнено</option>
          <option value="ok">Выполнено</option>
          <option value="none">Нет итога</option>
          <option value="open">Идёт</option>
        </select>
      </label>
      <label className="field">
        Дата с
        <input type="date" value={from} max={to || undefined} onChange={(e) => onChange('from', e.target.value)} />
      </label>
      <label className="field">
        Дата по
        <input type="date" value={to} min={from || undefined} onChange={(e) => onChange('to', e.target.value)} />
      </label>
      {hasShiftFilters(params) && (
        <button type="button" className="btn btn-ghost" onClick={onReset}>
          Сбросить фильтры
        </button>
      )}
    </section>
  )
}
