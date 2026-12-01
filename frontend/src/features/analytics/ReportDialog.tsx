/**
 * Отчёт ИИ по аналитике — модальное окно и Word. `POST analytics/report` возвращает факты сервера и текст
 * модели, где каждое число сверено с фактами (docs/architecture/README.md, «Отчёт ИИ по аналитике»).
 * Графики в окне — те же блоки дашборда (DashboardBlocks), поэтому картинка и текст об одних данных.
 * «Скачать Word» отправляет этот же текст на `POST analytics/report.docx`: модель второй раз не вызывается,
 * а сервер сверяет числа текста с текущими данными (изменились — 409, отчёт надо собрать заново).
 */
import { useEffect, useRef, useState } from 'react'
import { api, errorText, orgUrl, qs } from '../../shared/api'
import { explanationErrorText } from '../../shared/aiExplanation'
import { dateTime } from '../../shared/format'
import { CausePareto, DashboardKpis, MachineCards, ShiftTrend, StopHeatmap } from './DashboardBlocks'
import type { AnalyticsDashboard } from './dashboard'

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'

export interface ReportNarrative {
  summary: string
  totals: string
  causes: string
  timing: string
  trend: string
  machines: { machine: string; text: string }[]
  actions: string[]
}

export interface AnalyticsReport {
  source: string
  machine: string | null
  generated_at: string
  model: string
  facts: { period: { source: string; machine: string; from: string | null; to: string | null; shifts: number } }
  narrative: ReportNarrative
}

type State = { kind: 'loading' } | { kind: 'ready'; report: AnalyticsReport } | { kind: 'error'; message: string }

/** Абзац текста ИИ под заголовком раздела — с пометкой, чтобы текст модели не путали с данными системы. */
function AiText({ text }: { text: string }) {
  return (
    <p className="report-ai-text">
      <span className="ai-badge">ИИ</span> {text}
    </p>
  )
}

export function ReportDialog({
  org,
  source,
  machine,
  board,
  onClose,
}: {
  org: string
  source: string
  machine: string | null
  board: AnalyticsDashboard
  onClose: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [state, setState] = useState<State>({ kind: 'loading' })
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const close = useRef(onClose)
  useEffect(() => {
    close.current = onClose
  }, [onClose])

  useEffect(() => {
    // showModal — фокус внутри окна, Esc закрывает, страница под окном недоступна
    const d = dialog.current
    // без showModal (старые браузеры, jsdom) окно просто открыто поверх страницы
    if (d && !d.open) {
      if (typeof d.showModal === 'function') d.showModal()
      else d.setAttribute('open', '')
    }
    const onCancel = () => close.current()
    d?.addEventListener('close', onCancel)
    return () => d?.removeEventListener('close', onCancel)
  }, [])

  useEffect(() => {
    let alive = true
    api
      .post<AnalyticsReport>(orgUrl(org, `/analytics/report${qs({ source, machine })}`))
      .then((report) => alive && setState({ kind: 'ready', report }))
      .catch((e) => alive && setState({ kind: 'error', message: explanationErrorText(e) }))
    return () => {
      alive = false
    }
  }, [org, source, machine])

  async function downloadWord(report: AnalyticsReport) {
    setSaving(true)
    setSaveError('')
    try {
      const blob = await api.postFile(
        orgUrl(org, `/analytics/report.docx${qs({ source, machine, model: report.model })}`),
        report.narrative,
        DOCX,
      )
      const url = URL.createObjectURL(blob)
      try {
        const link = document.createElement('a')
        link.href = url
        link.download = `Отчёт аналитики ${report.facts.period.source}${machine ? ` · ${machine}` : ''}.docx`
        link.click()
      } finally {
        window.setTimeout(() => URL.revokeObjectURL(url), 1000)
      }
    } catch (e) {
      setSaveError(errorText(e, 'Не удалось собрать документ Word.'))
    } finally {
      setSaving(false)
    }
  }

  const report = state.kind === 'ready' ? state.report : null
  return (
    <dialog ref={dialog} className="modal" aria-labelledby="report-title">
      <header className="modal-head">
        <div>
          <h2 id="report-title">Отчёт ИИ по аналитике</h2>
          {report && (
            <p className="muted small">
              {report.facts.period.source} · {report.facts.period.machine} · смен: {report.facts.period.shifts} ·
              подготовлен {dateTime(report.generated_at)} · {report.model}
            </p>
          )}
        </div>
        <div className="modal-actions">
          {report && (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void downloadWord(report)}
              disabled={saving}
            >
              {saving ? 'Собираем документ…' : 'Скачать Word'}
            </button>
          )}
          <button type="button" className="btn" onClick={() => dialog.current?.close()}>
            Закрыть
          </button>
        </div>
      </header>
      {saveError && (
        <p className="alert alert-error" role="alert">
          {saveError}
        </p>
      )}
      <div className="modal-body" aria-live="polite">
        {state.kind === 'loading' && (
          <p className="report-loading">ИИ изучает данные и пишет отчёт — обычно 10–20 секунд…</p>
        )}
        {state.kind === 'error' && (
          <p className="alert alert-error" role="alert">
            {state.message}
          </p>
        )}
        {report && (
          <>
            <p className="muted small report-note">
              Текст подготовил ИИ по данным системы; каждое число в тексте сервер сверил с данными. Таблицы и графики
              построены системой. Причина, предложенная ИИ, — предположение до решения мастера.
            </p>
            <section className="report-section">
              <h3>Главное</h3>
              <AiText text={report.narrative.summary} />
            </section>
            <section className="report-section">
              <h3>Итоги периода</h3>
              <AiText text={report.narrative.totals} />
              <DashboardKpis totals={board.totals} />
            </section>
            <section className="report-section">
              <h3>Причины остановок</h3>
              <AiText text={report.narrative.causes} />
              <CausePareto machine={machine} items={board.pareto.items} source={source} />
            </section>
            <section className="report-section">
              <h3>Когда случаются остановки</h3>
              <AiText text={report.narrative.timing} />
              <StopHeatmap board={board} source={source} />
            </section>
            <section className="report-section">
              <h3>Как менялись смены</h3>
              <AiText text={report.narrative.trend} />
              <ShiftTrend shifts={board.shifts} />
            </section>
            <section className="report-section">
              <h3>Станки</h3>
              {report.narrative.machines.map((m) => (
                <div key={m.machine}>
                  <h4>{m.machine}</h4>
                  <AiText text={m.text} />
                </div>
              ))}
              <MachineCards cards={board.machine_cards} source={source} />
            </section>
            <section className="report-section">
              <h3>Что сделать</h3>
              <ol className="report-actions-list">
                {report.narrative.actions.map((a) => (
                  <li key={a}>{a}</li>
                ))}
              </ol>
            </section>
          </>
        )}
      </div>
    </dialog>
  )
}
