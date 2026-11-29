/**
 * Данные графика экрана 04 для выбранного окна: циклы и замедления, попадающие в окно.
 *
 * - Окно по умолчанию (±10 мин) берёт циклы из карточки эпизода — без запроса ленты.
 * - Окно шире читается лентой `GET /shifts/{id}/cycles` по страницам (`cycleWindow.loadWindowCycles`).
 * - Соседние замедления — `GET /shifts/{id}/episodes`; если список недоступен (нет `production.read`
 *   или сбой), на графике остаётся только текущий эпизод — разбор эпизода от этого не ломается.
 * - Границы окна приходят вместе с циклами: пока грузится новое окно, график показывает прежнее целиком,
 *   а не новые границы со старыми циклами.
 */
import { api, orgUrl, qs } from '../../shared/api'
import { useAsync } from '../../shared/useAsync'
import type { CycleRow } from '../charts'
import {
  CYCLE_PAGE,
  DEFAULT_WINDOW,
  loadWindowCycles,
  windowBounds,
  type CyclePage,
  type EpisodeList,
  type WindowEpisode,
  type WindowKey,
} from './cycleWindow'
import type { EpisodeDetail } from './types'

export interface WindowCycles {
  key: WindowKey
  start: string
  end: string
  cycles: CycleRow[]
  truncated: boolean
}

export function useCycleWindow(org: string, shiftId: string, d: EpisodeDetail, key: WindowKey) {
  const { start, end } = windowBounds(d, key)
  const base = `/shifts/${encodeURIComponent(shiftId)}`

  const isDefault = key === DEFAULT_WINDOW
  const cycles = useAsync<WindowCycles | null>(async () => {
    if (isDefault) return null
    const r = await loadWindowCycles((cursor) =>
      api.get<CyclePage>(
        orgUrl(
          org,
          `${base}/cycles${qs({ start, end, limit: String(CYCLE_PAGE), cursor: cursor === null ? null : String(cursor) })}`,
        ),
      ),
    )
    return { key, start, end, ...r }
    // окно задают только границы: при листании эпизодов с окном «вся смена» ленту не перечитываем
  }, [org, shiftId, key, start, end])

  const episodes = useAsync<WindowEpisode[] | null>(
    () =>
      api
        .get<EpisodeList>(orgUrl(org, `${base}/episodes${qs({ start, end })}`))
        .then((r) => r.data)
        .catch(() => null),
    [org, shiftId, start, end],
  )

  // окно карточки — сразу из ответа эпизода; пока широкое окно не пришло, показываем прежнее
  const card: WindowCycles = {
    key: DEFAULT_WINDOW,
    start: d.window.start,
    end: d.window.end,
    cycles: d.window_cycles,
    truncated: false,
  }
  const shown = isDefault ? card : (cycles.data ?? card)
  return {
    shown,
    episodes: episodes.data ?? null,
    loading: !isDefault && (cycles.loading || (!cycles.error && shown.key !== key)),
    error: isDefault ? null : cycles.error,
    retry: () => void cycles.reload(),
  }
}
