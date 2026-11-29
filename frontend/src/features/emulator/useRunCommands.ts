import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api, ApiError, orgUrl } from '../../shared/api'
import { retryOnConflict } from '../../shared/retryOnConflict'
import type { RunInfo } from '../../shared/types'

/** Запрос «нового прогона с теми же условиями»: адрес в организации и тело. */
export interface RestartRequest {
  path: string
  body: Record<string, unknown>
}

/**
 * Команды прогона (воспроизведение смены и сценарий): `POST /runs/{id}/commands` и «новый прогон
 * с теми же условиями». Управлять может только тот, кто запустил прогон (`can_control` от сервера);
 * сервер проверяет это сам.
 *
 * @param setRun кладёт ответ команды в состояние экрана без лишнего GET
 * @param restartRequest как запустить такой же прогон; `null` — повторить нечем
 * @param afterCommand тихо перечитывает зависимые данные после команды (анализ воспроизводимой смены)
 */
export function useRunCommands(
  org: string,
  runId: string | undefined,
  setRun: (r: RunInfo) => void,
  restartRequest: RestartRequest | null,
  afterCommand?: () => Promise<void>,
) {
  const navigate = useNavigate()
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  /** Команда прогону (`pause`, `resume`, `finish`, `next_shift`, `speed`); сервер возвращает новое состояние. */
  async function cmd(action: string, speed?: number) {
    setBusy(true)
    setErr(null)
    try {
      // при гонке с фоновым движком сервер просит повторить команду — см. retryOnConflict
      setRun(await retryOnConflict(() => api.post<RunInfo>(orgUrl(org, `/runs/${runId}/commands`), { action, speed })))
      await afterCommand?.()
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'Команда не выполнена.')
    } finally {
      setBusy(false)
    }
  }

  /** Новый прогон с теми же условиями; старый остаётся в списке прогонов. */
  async function restart() {
    if (!restartRequest) return
    setBusy(true)
    setErr(null)
    try {
      const r = await api.post<RunInfo>(orgUrl(org, restartRequest.path), restartRequest.body)
      navigate(`/scenarios/runs/${r.id}`)
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'Не удалось запустить.')
    } finally {
      setBusy(false)
    }
  }

  return { busy, err, cmd, restart }
}
