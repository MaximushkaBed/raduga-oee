/**
 * Форма «Основные параметры» экрана 05: название, станок, длительность и описание того, что
 * моделируем. Базовые параметры станка не вводятся, а наследуются из действующего норматива;
 * без норматива формировать сценарий нельзя.
 */
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { api, errorText, orgUrl } from '../../shared/api'
import { IconSpark } from '../../shared/icons'
import type { Draft } from '../../shared/types'
import {
  buildDraftCreate,
  canFormScenario,
  daysLabel,
  DURATION_OPTIONS,
  SCENARIO_EXAMPLES,
  type ScenarioFormValues,
} from './draft'
import type { Baseline } from './types'

/**
 * Значения формы хранит страница: после «Новый черновик» форма показывается снова с тем,
 * что пользователь уже ввёл.
 */
export function ScenarioForm({
  org,
  values,
  onValues,
  machines,
  baseline,
  baselineLoading,
  onFormed,
}: {
  org: string
  values: ScenarioFormValues
  onValues: (patch: Partial<ScenarioFormValues>) => void
  machines: string[]
  baseline: Baseline | null
  baselineLoading: boolean
  /** черновик создан и ИИ составил условия: страница кладёт его в состояние и в адрес */
  onFormed: (draftId: string, generated: Draft) => void
}) {
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const { name, machine, days, description } = values
  // норматив другого станка (пока грузится новый или его запрос упал) не показываем и не используем
  const b = baseline?.machine_id === machine ? baseline : null

  /** Создаёт черновик и сразу просит ИИ составить по описанию условия. */
  async function form() {
    setBusy('form')
    setError(null)
    try {
      const created = await api.post<Draft>(orgUrl(org, '/scenario-drafts'), buildDraftCreate(values))
      const generated = await api.post<Draft>(orgUrl(org, `/scenario-drafts/${created.id}/generate`))
      onFormed(created.id, generated)
    } catch (e) {
      setError(errorText(e, 'Не удалось сформировать сценарий.'))
    } finally {
      setBusy(null)
    }
  }

  return (
    <section className="panel">
      <h2>Основные параметры</h2>
      <label className="field">
        Пример сценария
        <select
          value={
            SCENARIO_EXAMPLES.find((example) => example.name === name && example.description === description)?.name ??
            ''
          }
          onChange={(e) => {
            const example = SCENARIO_EXAMPLES.find((item) => item.name === e.target.value)
            onValues(example ?? { name: '', description: '' })
          }}
        >
          <option value="">Своё описание</option>
          {SCENARIO_EXAMPLES.map((example) => (
            <option key={example.name}>{example.name}</option>
          ))}
        </select>
      </label>
      <label className="field">
        Название
        <input value={name} onChange={(e) => onValues({ name: e.target.value })} maxLength={120} />
      </label>
      <div className="two-cols">
        <label className="field">
          Оборудование
          <select value={machine} onChange={(e) => onValues({ machine: e.target.value })}>
            {machines.map((mc) => (
              <option key={mc}>{mc}</option>
            ))}
          </select>
        </label>
        <label className="field">
          Длительность
          <select value={days} onChange={(e) => onValues({ days: Number(e.target.value) })}>
            {DURATION_OPTIONS.map((d) => (
              <option key={d} value={d}>
                {daysLabel(d)}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label className="field">
        График
        <select value="day" disabled>
          <option value="day">1 смена в день · 08:00–16:00, перерыв 11:50–12:20</option>
        </select>
      </label>
      <div className="info-box">
        <b>Базовые параметры оборудования</b>
        {b?.ideal_cycle_s ? (
          <>
            <div className="muted small">
              Наследуются из действующего норматива станка {machine} (смена {b.from_shift}, {b.product}).
            </div>
            <div>
              Цикл {b.ideal_cycle_s} с · {b.active_cavities} гнезда · задание {b.target_good} шт
            </div>
          </>
        ) : (
          <div className="muted small">
            {baselineLoading ? 'Загрузка…' : 'У станка нет норматива — сначала импортируйте его смены.'}
          </div>
        )}
      </div>
      <h2 className="mt" id="scenario-description-heading">
        Что моделируем?
      </h2>
      <textarea
        aria-labelledby="scenario-description-heading"
        className="big-text"
        rows={3}
        value={description}
        onChange={(e) => onValues({ description: e.target.value })}
        maxLength={2000}
      />
      <div className="muted small ai-hint">
        <IconSpark width={16} height={16} /> ИИ подготовит условия по этому описанию; если модель недоступна, вы
        зададите их вручную.
      </div>
      {error && <div className="alert alert-error">{error}</div>}
      <div className="actions">
        <button type="button" className="btn btn-dark" onClick={form} disabled={!canFormScenario(!!busy, machine, b)}>
          {busy ? 'Формирование…' : '▶ Сформировать сценарий'}
        </button>
        <Link className="btn btn-ghost" to="/scenarios">
          Отмена
        </Link>
      </div>
    </section>
  )
}
