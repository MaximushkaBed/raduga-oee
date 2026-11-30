/**
 * Панель «Эмулятор ТПА» в разделе «Сценарии»: выбор смены-шаблона и скорости, запуск
 * воспроизведения (`POST /runs`). Кнопка — по `runs.control_own` из `/capabilities`.
 */
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useSession } from '../../app/session'
import { api, errorText, orgUrl } from '../../shared/api'
import type { RunInfo, ShiftSummary } from '../../shared/types'
import { DEFAULT_SPEED, DEFAULT_TEMPLATE, START_SPEEDS } from './constants'
import { speedHint } from './labels'

/** Пояснение, что делает эмулятор, и форма запуска; без права — подсказка, кто может запускать. */
export function EmulatorLauncher({ templates }: { templates: ShiftSummary[] | undefined }) {
  const { org, caps } = useSession()
  const navigate = useNavigate()
  const [template, setTemplate] = useState<string>('')
  const [speed, setSpeed] = useState(DEFAULT_SPEED)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const canRun = caps?.permissions['runs.control_own']?.any

  // пока пользователь ничего не выбрал — S01 (после загрузки списка шаблонов); без S01 — первая смена,
  // которую и так показывает список: иначе кнопка была бы выключена при видимом выборе
  const defaultTemplate = templates?.find((s) => s.external_id === DEFAULT_TEMPLATE) ?? templates?.[0]
  const chosen = template || defaultTemplate?.id || ''

  async function start() {
    setBusy(true)
    setErr(null)
    try {
      const run = await api.post<RunInfo>(orgUrl(org!, '/runs'), { template_shift_id: chosen, speed })
      navigate(`/scenarios/runs/${run.id}`)
    } catch (e) {
      setErr(errorText(e, 'Не удалось запустить эмулятор.'))
      setBusy(false)
    }
  }

  return (
    <section className="panel emu-intro">
      <h2>Эмулятор ТПА</h2>
      <p>Повтор реальной смены: станок «работает» заново, чтобы убедиться, что расчёт совпадает с исходной сменой.</p>
      <p className="muted small">
        Эмулятор берёт исходные строки выбранной смены и отдаёт их системе в том порядке и в тот момент, когда станок
        сообщил бы о них: задание — в начале смены, смену состояния — в момент перехода, цикл — когда он закончился,
        запись мастера — по окончании её интервала, сводку брака — в конце смены. Всё попадает в отдельный источник
        через обычный приём событий, учебные данные не меняются.
      </p>
      {canRun ? (
        <div className="import-row">
          <label className="select">
            <span className="sr-only">Смена-шаблон</span>
            <select value={chosen} onChange={(e) => setTemplate(e.target.value)}>
              {templates?.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.external_id} · {s.machine} · {s.product}
                </option>
              ))}
            </select>
          </label>
          <div className="segmented" role="radiogroup" aria-label="Скорость">
            {START_SPEEDS.map((v) => (
              <button
                type="button"
                key={v}
                role="radio"
                aria-checked={speed === v}
                className={speed === v ? 'active' : ''}
                onClick={() => setSpeed(v)}
              >
                ×{v}
              </button>
            ))}
          </div>
          <span className="muted small">{speedHint(speed)}</span>
          <button type="button" className="btn btn-primary" onClick={start} disabled={busy || !chosen}>
            {busy ? 'Запуск…' : 'Запустить эмулятор'}
          </button>
        </div>
      ) : (
        <p className="muted">Запускать прогоны могут мастер, руководитель и технолог.</p>
      )}
      {err && <div className="alert alert-error">{err}</div>}
    </section>
  )
}
