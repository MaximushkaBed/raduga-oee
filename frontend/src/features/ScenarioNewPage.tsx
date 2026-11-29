/**
 * Экран 05 «Новый сценарий» — `/scenarios/new[?draft=…]` или с предзаполнением `?machine=&name=&description=`
 * (переход с экрана 11).
 * Данные: `GET /machines/{id}/baseline` (норматив станка), `POST /scenario-drafts` + `POST …/generate`
 * (ИИ составляет условия по описанию), `PATCH /scenario-drafts/{id}` (правка), `POST …/publish`
 * и `POST /scenarios/{version}/runs` (запуск).
 *
 * Правила экрана:
 * - базовые параметры (цикл, гнёзда, задание) наследуются из действующего норматива станка, а не вводятся;
 * - ИИ только предлагает условия; если модель недоступна, условия задаются вручную и так и помечаются;
 * - запуск заблокирован, пока сервер не подтвердил условия (`validation.ok`);
 * - id черновика хранится в адресе, поэтому перезагрузка не теряет сформированный сценарий;
 * - станки в списке — те, где у пользователя есть `scenarios.create`; решение всё равно за сервером.
 */
import { useEffect, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { Shell } from '../app/Shell'
import { useSession } from '../app/session'
import { api, ApiError, orgUrl } from '../shared/api'
import { IconBack, IconSpark } from '../shared/icons'
import type { Draft, RunInfo } from '../shared/types'
import { useAsync } from '../shared/useAsync'

/** Скорость прогона сценария, как и при запуске из списка сценариев. */
const SCENARIO_SPEED = 5000

/** Действующий норматив станка (по последней его смене); `null` — смен станка ещё нет. */
interface Baseline {
  machine_id: string
  ideal_cycle_s: number | null
  active_cavities: number | null
  target_good: number | null
  product: string | null
  from_shift: string | null
  from_date?: string
}

/** Подписи полей для ошибок проверки условий (сервер возвращает путь поля в спецификации). */
const FIELD_TITLES: Record<string, string> = {
  'effects.cycle_multiplier_end': 'Рост цикла',
  'effects.reject_rate': 'Доля брака',
  'baseline.target_good': 'Задание',
  'schedule.break_offset_minutes': 'Перерыв',
}

/** `/scenarios/new` — экран 05: описание → (ИИ) условия → проверка → запуск. */
export function ScenarioNewPage() {
  const { org, caps } = useSession()
  const [search, setSearch] = useSearchParams()
  const navigate = useNavigate()
  const draftId = search.get('draft')
  const machines = caps?.permissions['scenarios.create']?.machines ?? []

  const [name, setName] = useState(search.get('name') ?? 'Постепенное замедление')
  const [machine, setMachine] = useState(search.get('machine') ?? machines[0] ?? 'TPA-01')
  const [days, setDays] = useState(21)
  const [description, setDescription] = useState(
    search.get('description') ?? 'Постепенное увеличение времени цикла. Периодические задержки сырья и пропуски связи.',
  )
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const baseline = useAsync(() => api.get<Baseline>(orgUrl(org!, `/machines/${machine}/baseline`)), [org, machine])
  const draft = useAsync(
    () => (draftId ? api.get<Draft>(orgUrl(org!, `/scenario-drafts/${draftId}`)) : Promise.resolve(null)),
    [org, draftId],
  )

  /** Создаёт черновик и сразу просит ИИ составить по описанию условия. */
  async function form() {
    setBusy('form')
    setError(null)
    try {
      const created = await api.post<Draft>(orgUrl(org!, '/scenario-drafts'), {
        name,
        machine_id: machine,
        duration_days: days,
        schedule: 'day',
        description,
      })
      const generated = await api.post<Draft>(orgUrl(org!, `/scenario-drafts/${created.id}/generate`))
      draft.setData(generated)
      setSearch({ draft: created.id }, { replace: true })
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Не удалось сформировать сценарий.')
    } finally {
      setBusy(null)
    }
  }

  const b = baseline.data
  const crumbs = [
    <Link key="s" to="/scenarios">
      Сценарии
    </Link>,
    'Новый сценарий',
  ]

  return (
    <Shell crumbs={crumbs}>
      <Link className="back" to="/scenarios">
        <IconBack /> К сценариям
      </Link>
      <h1>Новый сценарий</h1>
      <div className="scen-layout">
        <div>
          {draft.data ? (
            <DraftEditor
              d={draft.data}
              org={org!}
              onChange={(d) => draft.setData(d)}
              onStarted={(r) => navigate(`/scenarios/runs/${r.id}`)}
              onReset={() => setSearch({}, { replace: true })}
            />
          ) : (
            <section className="panel">
              <h2>Основные параметры</h2>
              <label className="field">
                Название
                <input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />
              </label>
              <div className="two-cols">
                <label className="field">
                  Оборудование
                  <select value={machine} onChange={(e) => setMachine(e.target.value)}>
                    {machines.map((mc) => (
                      <option key={mc}>{mc}</option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  Длительность
                  <select value={days} onChange={(e) => setDays(Number(e.target.value))}>
                    {[7, 14, 21, 28].map((d) => (
                      <option key={d} value={d}>
                        {d} {d === 21 ? 'день' : 'дней'}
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
                    {baseline.loading ? 'Загрузка…' : 'У станка нет норматива — сначала импортируйте его смены.'}
                  </div>
                )}
              </div>
              <h2 className="mt">Что моделируем?</h2>
              <textarea
                className="big-text"
                rows={3}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                maxLength={2000}
              />
              <div className="muted small ai-hint">
                <IconSpark width={16} height={16} /> ИИ подготовит условия по этому описанию; если модель недоступна, вы
                зададите их вручную.
              </div>
              {error && <div className="alert alert-error">{error}</div>}
              <div className="actions">
                <button className="btn btn-dark" onClick={form} disabled={!!busy || !machine || !b?.ideal_cycle_s}>
                  {busy ? 'Формирование…' : '▶ Сформировать сценарий'}
                </button>
                <Link className="btn btn-ghost" to="/scenarios">
                  Отмена
                </Link>
              </div>
            </section>
          )}
        </div>
        <aside className="steps-card">
          <h2>После формирования</h2>
          <p className="muted">
            Сначала проверьте условия, затем запустите симуляцию. Прогноз можно будет сравнить с результатом.
          </p>
          <ol className="steps">
            <li>
              <b>Проверить условия</b>
              <span>Убедиться, что параметры и описание соответствуют задаче.</span>
            </li>
            <li>
              <b>Запустить</b>
              <span>
                Начать симуляцию: события пойдут по виртуальным часам, после каждой смены выйдет прогноз на следующую.
              </span>
            </li>
            <li>
              <b>Сравнить прогноз с результатом</b>
              <span>Проверка выполняется, когда целевая смена закончится.</span>
            </li>
          </ol>
          <div className="info-box small">Перед запуском сформированный сценарий будет проверен вами.</div>
        </aside>
      </div>
    </Shell>
  )
}

/**
 * Редактор сформированного черновика. Несохранённые правки (`dirty`) сохраняются перед проверкой,
 * повторным формированием и запуском. `expected_revision` — оптимистичная блокировка: если черновик
 * изменили в другой вкладке, сервер ответит 409 и правка не затрёт чужую.
 */
function DraftEditor({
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

  // effects — плоский объект с постоянным порядком ключей, поэтому сравнение через JSON корректно
  const dirty =
    JSON.stringify(eff) !== JSON.stringify(d.spec.effects) ||
    target !== d.spec.baseline.target_good ||
    desc !== d.description

  /** Сохраняет правки; возвращает новый черновик с результатом проверки или `null` при ошибке. */
  async function save(): Promise<Draft | null> {
    try {
      const nd = await api.patch<Draft>(orgUrl(org, `/scenario-drafts/${d.id}`), {
        expected_revision: d.revision,
        effects: eff,
        baseline: { target_good: target },
        description: desc,
      })
      onChange(nd)
      return nd
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Не удалось сохранить.')
      return null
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
        seed: seed ? Number(seed) : null,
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
      <div className="cond-grid">
        <label className="field">
          Рост цикла к последнему дню, ×
          <input
            type="number"
            step={0.05}
            min={1}
            max={4}
            value={eff.cycle_multiplier_end}
            onChange={(ev) => setEff({ ...eff, cycle_multiplier_end: Number(ev.target.value) })}
          />
          <span className="muted small">
            {eff.cycle_multiplier_end > 1
              ? `цикл ${d.spec.baseline.ideal_cycle_s} → ${(d.spec.baseline.ideal_cycle_s * eff.cycle_multiplier_end).toFixed(1)} с`
              : 'без постепенного замедления'}
          </span>
        </label>
        <label className="field">
          Доля брака
          <input
            type="number"
            step={0.01}
            min={0}
            max={1}
            value={eff.reject_rate}
            onChange={(ev) => setEff({ ...eff, reject_rate: Number(ev.target.value) })}
          />
          <span className="muted small">{(eff.reject_rate * 100).toFixed(1)}% выпуска</span>
        </label>
        <label className="field">
          Задание на смену, годных
          <input type="number" min={0} value={target} onChange={(ev) => setTarget(Number(ev.target.value))} />
        </label>
        <div className="field">
          События
          <label className="check">
            <input
              type="checkbox"
              checked={eff.raw_material_delays}
              onChange={(ev) => setEff({ ...eff, raw_material_delays: ev.target.checked })}
            />{' '}
            Задержки сырья
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={eff.signal_gaps}
              onChange={(ev) => setEff({ ...eff, signal_gaps: ev.target.checked })}
            />{' '}
            Пропуски связи
          </label>
        </div>
      </div>

      <details className="history">
        <summary>Дополнительные параметры</summary>
        <label className="field narrow">
          Seed (воспроизводимость; пусто — случайный, будет сохранён)
          <input
            value={seed}
            onChange={(ev) => setSeed(ev.target.value.replace(/\D/g, ''))}
            placeholder="например 42"
          />
        </label>
        <p className="muted small">Один и тот же seed и версия условий дают одинаковые события при любой скорости.</p>
      </details>

      {dirty && <div className="muted small">Изменения не сохранены — сохранятся при запуске или проверке.</div>}
      <div className={`validation ${d.validation.ok ? 'ok' : 'bad'}`} aria-live="polite">
        {d.validation.ok ? (
          <b>✓ Условия проверены</b>
        ) : (
          <>
            <b>Условия не прошли проверку — запуск заблокирован</b>
            <ul>
              {d.validation.errors.map((x, i) => (
                <li key={i}>
                  {FIELD_TITLES[x.field] ?? x.field}: {x.message}
                </li>
              ))}
            </ul>
          </>
        )}
        {d.validation.warnings.map((w, i) => (
          <div key={i} className="muted small">
            ⚠ {w.message}
          </div>
        ))}
      </div>
      {error && <div className="alert alert-error">{error}</div>}
      <div className="actions">
        {dirty && (
          <button className="btn btn-ghost" onClick={() => void save()} disabled={!!busy}>
            Проверить условия
          </button>
        )}
        <button className="btn btn-ghost" onClick={regenerate} disabled={!!busy}>
          {busy === 'gen' ? 'Формирование…' : 'Сформировать заново по описанию'}
        </button>
        {/* с несохранёнными правками запуск доступен: сначала сохранение, затем проверка сервера */}
        <button className="btn btn-dark" onClick={launch} disabled={!!busy || (!d.validation.ok && !dirty)}>
          {busy === 'run' ? 'Запуск…' : '▶ Запустить'}
        </button>
        <button className="btn btn-ghost" onClick={onReset}>
          Новый черновик
        </button>
      </div>
    </section>
  )
}
