/**
 * Сквозные тесты в браузере (Playwright): собранный фронтенд + настоящий API на отдельной базе.
 *
 * - Браузер — установленный в системе Microsoft Edge (`channel: 'msedge'`): браузеры Playwright
 *   не скачиваются.
 * - Сервер поднимает `e2e/server.mjs`: сборка фронтенда, временная SQLite, миграции, seed и uvicorn
 *   на :8010. Демо-база `backend/raduga.db` и сервер жюри на :8000 не затрагиваются.
 * - `reuseExistingServer: false` — каждый прогон с чистой базой, остатки прошлого запуска не влияют.
 *   Только для отладки тестов можно задать `E2E_REUSE=1` и держать `node e2e/server.mjs` запущенным
 *   отдельно: прогоны пойдут быстрее, но уже на общей, не очищенной базе.
 * - Файлы тестов — `e2e/*.e2e.ts`: такой суффикс не подхватывает Vitest (он ищет `*.test` / `*.spec`).
 * - Пояс и язык фиксированы, как в Vitest: интерфейс обязан показывать время завода (ADR-0012).
 */
import { defineConfig } from '@playwright/test'

const PORT = Number(process.env.E2E_PORT ?? 8010)
const BASE_URL = `http://127.0.0.1:${PORT}`

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.e2e.ts',
  outputDir: './test-results',
  // тесты работают с разными объектами одной базы (см. e2e/fixtures.ts), поэтому параллельны по файлам
  fullyParallel: false,
  workers: process.env.CI ? 2 : 3,
  retries: 0,
  forbidOnly: !!process.env.CI,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [['list'], ['html', { outputFolder: 'playwright-report', open: 'never' }]],
  use: {
    baseURL: BASE_URL,
    channel: 'msedge',
    locale: 'ru-RU',
    timezoneId: 'Asia/Almaty',
    viewport: { width: 1440, height: 900 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  /*
   * Живые прогоны (эмулятор, сценарий) пишут в базу фоновым движком и длинными транзакциями
   * («Следующая смена»). На SQLite параллельная запись другого теста может получить
   * «database is locked» (500, известная проблема бэкенда), поэтому прогоны идут после остальных
   * тестов и друг за другом: ui → emulator → scenario.
   */
  projects: [
    { name: 'ui', testIgnore: ['**/emulator.e2e.ts', '**/scenario.e2e.ts'] },
    { name: 'emulator', testMatch: '**/emulator.e2e.ts', dependencies: ['ui'] },
    { name: 'scenario', testMatch: '**/scenario.e2e.ts', dependencies: ['emulator'] },
  ],
  webServer: {
    command: 'node e2e/server.mjs',
    url: `${BASE_URL}/api/health`,
    env: { E2E_PORT: String(PORT) },
    reuseExistingServer: process.env.E2E_REUSE === '1',
    // сборка фронтенда + seed с импортом ~8 тыс. строк и хешированием паролей
    timeout: 240_000,
    stdout: 'pipe',
    stderr: 'pipe',
  },
})
