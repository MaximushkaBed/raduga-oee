/** Окно ленты состояний вокруг остановки на экране 03. */

/** Окно вокруг остановки: видно, что было до и после неё. */
export const WINDOW_BEFORE_MS = 40 * 60_000
export const WINDOW_AFTER_MS = 50 * 60_000

/** Границы ленты состояний (ISO): 40 минут до начала остановки и 50 минут после конца. */
export function stopWindow(start: string, end: string): { start: string; end: string } {
  return {
    start: new Date(new Date(start).getTime() - WINDOW_BEFORE_MS).toISOString(),
    end: new Date(new Date(end).getTime() + WINDOW_AFTER_MS).toISOString(),
  }
}
