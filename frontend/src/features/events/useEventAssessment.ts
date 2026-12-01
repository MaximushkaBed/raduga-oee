/** Показ сохранённого разбора остановки и ожидание результата запущенного задания в той же карточке. */
import { useCallback, useEffect, useRef, useState } from 'react'
import { api, errorText, orgUrl } from '../../shared/api'
import type { EventDetail } from '../../shared/types'
import { useLiveUpdates } from '../../shared/useLiveUpdates'

export type PanelAssessmentMode = 'observe' | 'request'

export function useEventAssessment(
  org: string,
  event: EventDetail,
  panelAssessment: PanelAssessmentMode | undefined,
  onChanged: () => Promise<void>,
  refreshAssessment: () => unknown,
) {
  const [asking, setAsking] = useState(false)
  const [askError, setAskError] = useState<string | null>(null)
  const attempted = useRef(false)
  const url = orgUrl(org, `/events/${event.id}/assessments`)
  const running = event.assessment?.status === 'running'
  // В боковой панели читатель также получает результат разбора, запущенного исполнителем.
  const waiting = panelAssessment === 'observe' && !event.assessment && !event.decision && event.evidence.length > 0
  useLiveUpdates(org, { event_id: event.id }, running || waiting, running ? 1500 : 10000, refreshAssessment)

  const ask = useCallback(
    async (onlyMissing = false) => {
      setAsking(true)
      setAskError(null)
      try {
        await api.post(onlyMissing ? url + '?if_missing=true' : url)
        await onChanged()
      } catch (err) {
        setAskError(errorText(err, 'Не удалось запустить анализ.'))
      } finally {
        setAsking(false)
      }
    },
    [url, onChanged],
  )

  useEffect(() => {
    if (panelAssessment !== 'request' || !event.permissions.ask_ai || event.assessment || attempted.current) return
    attempted.current = true
    void ask(true)
  }, [panelAssessment, event.permissions.ask_ai, event.assessment, ask])
  return { asking, askError, onAsk: () => void ask() }
}
