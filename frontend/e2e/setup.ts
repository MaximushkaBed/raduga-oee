/** Изолированный стек e2e. Те же образы, миграции и учебные CSV, что на стенде жюри. */
import { execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { FullConfig } from '@playwright/test'

export default async function setup(config: FullConfig) {
  if (process.env.E2E_REUSE === '1') {
    const base = config.projects[0].use.baseURL
    const response = await fetch(new URL('/api/health', base), { signal: AbortSignal.timeout(5000) })
    if (!response.ok || (await response.json()).ok !== true) throw new Error('Тестовый API недоступен')
    return
  }

  const repo = fileURLToPath(new URL('../../', import.meta.url))
  const project = 'raduga-e2e-' + randomUUID()
  console.log(`[e2e] Compose-проект: ${project}`)
  // Playwright передаёт окружение globalSetup в тестовые воркеры.
  process.env.DEMO_PASSWORD = randomUUID()
  const env = {
    ...process.env,
    POSTGRES_PASSWORD: randomUUID(),
    RADUGA_BACKEND_IMAGE: 'raduga-e2e-backend:local',
    RADUGA_API_PORT: process.env.E2E_PORT ?? '8010',
    AI_PROVIDER: 'disabled',
    OPENAI_API_KEY: '',
    DEMO_MODE: 'off',
    COOKIE_SECURE: 'false',
  }
  // На Windows Docker часто стоит только внутри WSL (без Docker Desktop): E2E_DOCKER=wsl запускает
  // `wsl docker …`. wsl.exe сам переводит текущую папку в /mnt/<диск>/…, а переменные окружения
  // передаёт в Linux только перечисленные в WSLENV — поэтому список переменных Compose ниже.
  const viaWsl = process.env.E2E_DOCKER === 'wsl'
  const composeVars = [
    'POSTGRES_PASSWORD',
    'RADUGA_BACKEND_IMAGE',
    'RADUGA_API_PORT',
    'AI_PROVIDER',
    'AI_MODEL',
    'AI_EFFORT',
    'OPENAI_API_KEY',
    'DEMO_MODE',
    'DEMO_PASSWORD',
    'COOKIE_SECURE',
    'RELEASE',
  ]
  const runEnv = viaWsl
    ? { ...env, WSLENV: [process.env.WSLENV, ...composeVars.map((v) => `${v}/u`)].filter(Boolean).join(':') }
    : env
  function compose(args: string[], input?: Buffer) {
    const dockerArgs = ['compose', '-f', 'compose.yaml', '-p', project, ...args]
    execFileSync(viaWsl ? 'wsl' : 'docker', viaWsl ? ['docker', ...dockerArgs] : dockerArgs, {
      cwd: repo,
      env: runEnv,
      input,
      stdio: [input ? 'pipe' : 'ignore', 'inherit', 'inherit'],
    })
  }
  // WSL выключает дистрибутив примерно через 10 с после завершения последней команды `wsl` — вместе
  // с Docker и контейнерами стенда, и тесты посреди прогона получают ECONNREFUSED. Держим в WSL
  // фоновый процесс до конца прогона.
  const keepAlive = viaWsl ? spawn('wsl', ['sleep', 'infinity'], { stdio: 'ignore', windowsHide: true }) : null
  const cleanup = () => {
    try {
      compose(['down', '--volumes'])
    } finally {
      keepAlive?.kill()
    }
  }
  try {
    compose(['up', process.env.E2E_SKIP_BUILD === '1' ? '--no-build' : '--build', '-d', '--wait', 'api'])
    compose(['exec', '-T', 'api', 'python', '-m', 'app.demo.seed', 'demo', '--import-fixtures'])
    // Утилита тестов приходит по stdin и остаётся вне образа приложения.
    compose(
      ['exec', '-T', 'api', 'python', '-'],
      readFileSync(new URL('../../backend/tools/seed_test_org.py', import.meta.url)),
    )
    return cleanup
  } catch (err) {
    try {
      cleanup()
    } catch (cleanupError) {
      throw new AggregateError([err, cleanupError], `Не удалось запустить и удалить стенд ${project}`)
    }
    throw err
  }
}
