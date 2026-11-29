import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api, ApiError, orgUrl } from '../../shared/api'
import { retryOnConflict } from '../../shared/retryOnConflict'
import type { RunInfo } from '../../shared/types'

/**
 * Команды живого прогона эмулятора: `POST /runs/{id}/commands` и «новый прогон с теми же условиями».
 * Управлять может только тот, кто запустил прогон (`can_control` от сервера); сервер проверяет это сам.
 *
 * @param setRun кладёт ответ команды в состояние экрана без лишнего GET
 * @param reloadAnalysis тихо перечитывает анализ воспроизводимой смены после команды
 */
export function useRunCommands(
  org: string,
  runId: string | undefined,
  run: RunInfo | null,
  setRun: (r: RunInfo) => void,
  reloadAnalysis: () => Promise<void>,
) {
  const navigate = useNavigate()
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  /** Команда прогону (`pause`, `resume`, `finish`, `speed`); сервер возвращает новое состояние прогона. */
  async function cmd(action: string, speed?: number) {
    setBusy(true)
    setErr(null)
    try {
      // при гонке с фоновым движком сервер просит повторить команду — см. retryOnConflict
      setRun(await retryOnConflict(() => api.post<RunInfo>(orgUrl(org, `/runs/${runId}/commands`), { action, speed })))
      await reloadAnalysis()
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'Команда не выполнена.')
    } finally {
      setBusy(false)
    }
  }

  /** Новый прогон с тем же шаблоном и скоростью; старый остаётся в списке прогонов. */
  async function restart() {
    if (!run?.template) return
    setBusy(true)
    try {
      const r = await api.post<RunInfo>(orgUrl(org, '/runs'), {
        template_shift_id: run.template.shift_id,
        speed: run.speed,
      })
      navigate(`/scenarios/runs/${r.id}`)
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'Не удалось запустить.')
    } finally {
      setBusy(false)
    }
  }

  return { busy, err, cmd, restart }
}
