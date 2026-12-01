/**
 * Редактор сформированного черновика сценария на экране 05: условия, проверка сервером,
 * повторное формирование по описанию и запуск (`publish` → `POST /scenarios/{version}/runs`).
 * ИИ только предлагает условия; если модель недоступна, условия задаются вручную и так и помечаются.
 */
import { useEffect, useState } from 'react'
import { api, errorText, orgUrl } from '../../shared/api'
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
  draft,
  org,
  onChange,
  onStarted,
  onReset,
}: {
  draft: Draft
  org: string
  onChange: (d: Draft) => void
  onStarted: (r: RunInfo) => void
  onReset: () => void
}) {
  const [eff, setEff] = useState(draft.spec.effects)
  const [target, setTarget] = useState(draft.spec.baseline.target_good)
  const [desc, setDesc] = useState(draft.description)
  const [seed, setSeed] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  // новый ответ сервера (сохранение, формирование заново) заменяет локальные значения полей
  useEffect(() => {
    setEff(draft.spec.effects)
    setTarget(draft.spec.baseline.target_good)
    setDesc(draft.description)
  }, [draft])

  const edits = { effects: eff, target, description: desc }
  const dirty = isDraftDirty(draft, edits)

  /** Сохраняет правки; возвращает новый черновик с результатом проверки или `null` при ошибке. */
  async function save(): Promise<Draft | null> {
    try {
      const nd = await api.patch<Draft>(orgUrl(org, `/scenario-drafts/${draft.id}`), buildDraftPatch(draft, edits))
      onChange(nd)
      return nd
    } catch (err) {
      setError(errorText(err, 'Не удалось сохранить.'))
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

  /** Модель получает сохранённые условия, в том числе ручные правки перед запросом варианта. */
  async function generate(intent: 'interpret' | 'suggest') {
    setBusy(intent)
    setError(null)
    try {
      const cur = dirty ? await save() : draft
      if (!cur) return
      const query = intent === 'suggest' ? '?intent=suggest' : ''
      onChange(await api.post<Draft>(orgUrl(org, `/scenario-drafts/${cur.id}/generate${query}`)))
    } catch (err) {
      setError(errorText(err, 'Не удалось получить условия от ИИ.'))
    } finally {
      setBusy(null)
    }
  }

  /** Сохранить → убедиться, что проверка пройдена → опубликовать версию → запустить прогон. */
  async function launch() {
    setBusy('run')
    setError(null)
    try {
      const cur = dirty ? await save() : draft
      if (!cur) return
      if (!cur.validation.ok) {
        setError('Запуск заблокирован: исправьте условия.')
        return
      }
      const published = await api.post<{ version_id: string }>(orgUrl(org, `/scenario-drafts/${draft.id}/publish`))
      const run = await api.post<RunInfo>(orgUrl(org, `/scenarios/${published.version_id}/runs`), {
        speed: SCENARIO_SPEED,
        // пустой seed — сервер выберет случайный и сохранит его для воспроизведения
        seed: parseSeed(seed),
      })
      onStarted(run)
    } catch (err) {
      setError(errorText(err, 'Не удалось запустить.'))
    } finally {
      setBusy(null)
    }
  }

  return (
    <section className="panel">
      <div className="panel-head">
        <h2>{draft.spec.name}</h2>
        {draft.effects_origin === 'ai' && (
          <span className="badge-ai">
            <IconSpark width={14} height={14} /> Составлено с ИИ
          </span>
        )}
      </div>
      <div className="muted">
        {draft.spec.machine_id} · {draft.spec.duration_days} дней · 1 смена в день {draft.spec.schedule.start_local},{' '}
        {draft.spec.schedule.duration_minutes / 60} ч · цикл {draft.spec.baseline.ideal_cycle_s} с ×{' '}
        {draft.spec.baseline.active_cavities}
      </div>
      {draft.ai_error && (
        <div className="alert alert-warn">
          ИИ не сформировал условия. {draft.ai_error} Текущие условия можно изменить вручную.
        </div>
      )}
      {draft.ai_explanation && draft.effects_origin === 'ai' && (
        <div className="alert alert-info">
          <strong>Пояснение ИИ</strong>
          <div>{draft.ai_explanation}</div>
        </div>
      )}

      <fieldset className="draft-fields" disabled={!!busy}>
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
          idealCycleS={draft.spec.baseline.ideal_cycle_s}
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
      </fieldset>

      {dirty && <div className="muted small">Изменения не сохранены — сохранятся при запуске или проверке.</div>}
      <DraftValidation validation={draft.validation} stale={dirty} />
      {error && <div className="alert alert-error">{error}</div>}
      <div className="actions">
        {dirty && (
          <button type="button" className="btn btn-ghost" onClick={() => void check()} disabled={!!busy}>
            {busy === 'save' ? 'Сохраняем…' : 'Проверить условия'}
          </button>
        )}
        <button type="button" className="btn btn-ghost" onClick={() => void generate('interpret')} disabled={!!busy}>
          {busy === 'interpret' ? 'Формирование…' : 'Сформировать заново по описанию'}
        </button>
        <button type="button" className="btn btn-ghost" onClick={() => void generate('suggest')} disabled={!!busy}>
          {busy === 'suggest' ? 'ИИ подбирает вариант…' : 'Предложить другой вариант'}
        </button>
        {/* с несохранёнными правками запуск доступен: сначала сохранение, затем проверка сервера */}
        <button type="button" className="btn btn-dark" onClick={launch} disabled={!canLaunch(draft, dirty, !!busy)}>
          {busy === 'run' ? 'Запуск…' : '▶ Запустить'}
        </button>
        <button type="button" className="btn btn-ghost" onClick={onReset} disabled={!!busy}>
          Новый черновик
        </button>
      </div>
    </section>
  )
}
