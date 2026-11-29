/** Сквозные тесты по собранному интерфейсу и API на отдельной PostgreSQL 16. */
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
    channel: process.env.E2E_BROWSER_CHANNEL || (process.platform === 'win32' ? 'msedge' : undefined),
    locale: 'ru-RU',
    timezoneId: 'Asia/Almaty',
    viewport: { width: 1440, height: 900 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'ui', testIgnore: ['**/emulator.e2e.ts', '**/scenario.e2e.ts'] },
    { name: 'emulator', testMatch: '**/emulator.e2e.ts', dependencies: ['ui'] },
    { name: 'scenario', testMatch: '**/scenario.e2e.ts', dependencies: ['emulator'] },
  ],
  globalSetup: './e2e/setup.ts',
})
