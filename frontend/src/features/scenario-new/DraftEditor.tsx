/**
 * Редактор сформированного черновика сценария на экране 05: условия, проверка сервером,
 * повторное формирование по описанию и запуск (`publish` → `POST /scenarios/{version}/runs`).
 * ИИ только предлагает условия; если модель недоступна, условия задаются вручную и так и помечаются.
 */
import { useEffect, useState } from 'react'
import { api, ApiError, orgUrl } from '../../shared/api'
import { IconSpark } from '../../shared/icons'
import type { Draft, RunInfo } from '../../shared/types'
import { SCENARIO_SPEED } from '../emulator/constants'
import { DraftConditions } from './DraftConditions'
import { DraftValidation } from './DraftValidation'
import { buildDraftPatch, canLaunch, isDraftDirty, parseSeed, sanitizeSeed } from './draft'

/**
 * Редактор сформированного черновика. Несохранённые правки (`dirty`) сохраняются перед проверкой,
 * повторным формированием и запуском. `expected_revision` — оптимистичная блокировка: если черновик
 * изменили в другой вкладке, сервер ответит 409 и правка не затрёт чужую.
 */
export function DraftEditor({
  d,
  org,
  onChange,
  onStarted,
  onReset,
}: {
  d: Draft
  org: string
  onChange: (d: Draft) => void
  onStarted: (r: RunInfo) => void
  onReset: () => void
}) {
  const [eff, setEff] = useState(d.spec.effects)
  const [target, setTarget] = useState(d.spec.baseline.target_good)
  const [desc, setDesc] = useState(d.description)
  const [seed, setSeed] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  // новый ответ сервера (сохранение, формирование заново) заменяет локальные значения полей
  useEffect(() => {
    setEff(d.spec.effects)
    setTarget(d.spec.baseline.target_good)
    setDesc(d.description)
  }, [d])

  const edits = { effects: eff, target, description: desc }
  const dirty = isDraftDirty(d, edits)

  /** Сохраняет правки; возвращает новый черновик с результатом проверки или `null` при ошибке. */
  async function save(): Promise<Draft | null> {
    try {
      const nd = await api.patch<Draft>(orgUrl(org, `/scenario-drafts/${d.id}`), buildDraftPatch(d, edits))
      onChange(nd)
      return nd
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Не удалось сохранить.')
      return null
    }
  }

  /** «Проверить условия»: сохранение с блокировкой кнопок, чтобы повторное нажатие не ушло со старой ревизией. */
  async function check() {
    setBusy('save')
    setError(null)
    try {
      await save()
    } finally {
      setBusy(null)
    }
  }

  /** Формирует условия заново по описанию (несохранённые правки сначала сохраняются). */
  async function regenerate() {
    setBusy('gen')
    setError(null)
    try {
      const cur = dirty ? await save() : d
      if (!cur) return
      onChange(await api.post<Draft>(orgUrl(org, `/scenario-drafts/${d.id}/generate`)))
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Не удалось сформировать заново.')
    } finally {
      setBusy(null)
    }
  }

  /** Сохранить → убедиться, что проверка пройдена → опубликовать версию → запустить прогон. */
  async function launch() {
    setBusy('run')
    setError(null)
    try {
      const cur = dirty ? await save() : d
      if (!cur) return
      if (!cur.validation.ok) {
        setError('Запуск заблокирован: исправьте условия.')
        return
      }
      const published = await api.post<{ version_id: string }>(orgUrl(org, `/scenario-drafts/${d.id}/publish`))
      const run = await api.post<RunInfo>(orgUrl(org, `/scenarios/${published.version_id}/runs`), {
        speed: SCENARIO_SPEED,
        // пустой seed — сервер выберет случайный и сохранит его для воспроизведения
        seed: parseSeed(seed),
      })
      onStarted(run)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Не удалось запустить.')
    } finally {
      setBusy(null)
    }
  }

  return (
    <section className="panel">
      <div className="panel-head">
        <h2>{d.spec.name}</h2>
        {d.effects_origin === 'ai' && (
          <span className="badge-ai">
            <IconSpark width={14} height={14} /> Составлено с ИИ
          </span>
        )}
      </div>
      <div className="muted">
        {d.spec.machine_id} · {d.spec.duration_days} дней · 1 смена в день {d.spec.schedule.start_local},{' '}
        {d.spec.schedule.duration_minutes / 60} ч · цикл {d.spec.baseline.ideal_cycle_s} с ×{' '}
        {d.spec.baseline.active_cavities}
      </div>
      {d.ai_error && (
        <div className="alert alert-warn">
          ИИ не сформировал условия: {d.ai_error} Задайте их ниже — это ручные условия, а не ответ модели.
        </div>
      )}
      {d.ai_explanation && d.effects_origin === 'ai' && (
        <div className="alert alert-info">ИИ понял описание так: {d.ai_explanation}</div>
      )}

      <label className="field">
        Что моделируем
        <textarea
          className="big-text"
          rows={2}
          value={desc}
          onChange={(ev) => setDesc(ev.target.value)}
          maxLength={2000}
        />
      </label>

      <h3>Условия сценария</h3>
      <DraftConditions
        idealCycleS={d.spec.baseline.ideal_cycle_s}
        eff={eff}
        onEff={setEff}
        target={target}
        onTarget={setTarget}
      />

      <details className="history">
        <summary>Дополнительные параметры</summary>
        <label className="field narrow">
          Seed (воспроизводимость; пусто — случайный, будет сохранён)
          <input value={seed} onChange={(ev) => setSeed(sanitizeSeed(ev.target.value))} placeholder="например 42" />
        </label>
        <p className="muted small">Один и тот же seed и версия условий дают одинаковые события при любой скорости.</p>
      </details>

      {dirty && <div className="muted small">Изменения не сохранены — сохранятся при запуске или проверке.</div>}
      <DraftValidation validation={d.validation} stale={dirty} />
      {error && <div className="alert alert-error">{error}</div>}
      <div className="actions">
        {dirty && (
          <button type="button" className="btn btn-ghost" onClick={() => void check()} disabled={!!busy}>
            {busy === 'save' ? 'Сохраняем…' : 'Проверить условия'}
          </button>
        )}
        <button type="button" className="btn btn-ghost" onClick={regenerate} disabled={!!busy}>
          {busy === 'gen' ? 'Формирование…' : 'Сформировать заново по описанию'}
        </button>
        {/* с несохранёнными правками запуск доступен: сначала сохранение, затем проверка сервера */}
        <button type="button" className="btn btn-dark" onClick={launch} disabled={!canLaunch(d, dirty, !!busy)}>
          {busy === 'run' ? 'Запуск…' : '▶ Запустить'}
        </button>
        <button type="button" className="btn btn-ghost" onClick={onReset}>
          Новый черновик
        </button>
      </div>
    </section>
  )
}
