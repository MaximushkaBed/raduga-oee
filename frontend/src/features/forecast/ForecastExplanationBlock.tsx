/**
 * Блок «Пояснение ИИ» на экране 07: по кнопке просит модель коротко объяснить уже выпущенный прогноз
 * (`features/forecast/explanation.ts`). Кнопка видна только при праве `ai.ask` на станок прогона.
 * Ответ живёт до ухода со страницы: это текст модели, а не сохранённый результат.
 */
import { useState } from 'react'
import { useSession } from '../../app/session'
import { api, orgUrl } from '../../shared/api'
import { IconSpark } from '../../shared/icons'
import { canExplain, explanationErrorText } from '../../shared/aiExplanation'
import type { ForecastExplanation } from './explanation'

export function ForecastExplanationBlock({ forecastId, machine }: { forecastId: string; machine: string }) {
  const { org, caps } = useSession()
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<ForecastExplanation | null>(null)
  const [error, setError] = useState<string | null>(null)
  if (!org || !canExplain(caps, machine)) return null

  const ask = async () => {
    setBusy(true)
    setError(null)
    try {
      setResult(await api.post<ForecastExplanation>(orgUrl(org, `/forecasts/${forecastId}/explanation`)))
    } catch (e) {
      setError(explanationErrorText(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="ai-block fc-explain" aria-label="Пояснение ИИ" aria-live="polite">
      <IconSpark width={22} height={22} className="ai-icon" />
      <div>
        <div className="ai-title small-title">Пояснение ИИ</div>
        {result ? (
          <>
            <p>{result.explanation}</p>
            <div className="muted small">
              Основание: смены {result.source_shifts.join(', ')} · модель {result.model}. Текст модели по данным на
              момент выпуска; число и диапазон посчитаны без ИИ.
            </div>
          </>
        ) : (
          <p className="muted small">
            Коротко объяснит тренд и ограничения этого прогноза по сменам, вошедшим в расчёт.
          </p>
        )}
        {error && (
          <div className="alert alert-error" role="alert">
            {error}
          </div>
        )}
        <button type="button" className="btn btn-ghost" onClick={() => void ask()} disabled={busy}>
          {busy ? 'Модель отвечает…' : result ? 'Пояснить ещё раз' : 'Пояснить прогноз'}
        </button>
      </div>
    </section>
  )
}
