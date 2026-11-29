/**
 * Локальный стенд без Docker: портативный PostgreSQL 16 (npm-пакет embedded-postgres) + API на :8000.
 *
 * Зачем: бэкенд работает только с PostgreSQL (backend/app/core/config.py), а ставить PostgreSQL
 * в систему или поднимать Compose ради разработки интерфейса не нужно. Бинарники лежат в
 * node_modules, данные — в `.local/postgres/` в корне репозитория (в git не попадают).
 *
 *   npm run stand            PostgreSQL → миграции → учебные данные (один раз) → uvicorn :8000
 *   npm run stand -- --db    только PostgreSQL: для `uv run pytest` (TEST_DATABASE_URL печатается)
 *
 * Сайт отдаётся из frontend/dist (`npm run build`), при разработке — `npm run dev` на :5173.
 * Пароль базы генерируется при первом запуске и хранится рядом с данными, в коде его нет.
 * Пароль демо-учёток бэкенд сам читает из `.env` (DEMO_PASSWORD). Учебный вход «Мастер / Админ»
 * включён (DEMO_MODE=on), если в окружении не задано иное.
 */
import EmbeddedPostgres from 'embedded-postgres'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = fileURLToPath(new URL('../../', import.meta.url))
const BACKEND = join(REPO, 'backend')
const PYTHON = join(BACKEND, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
const HOME = join(REPO, '.local', 'postgres')
const DATA = join(HOME, 'data')
const CREDENTIALS = join(HOME, 'credentials.json')
const SEEDED = join(HOME, '.seeded')
// 5433, а не 5432: не мешать системному PostgreSQL, если он появится
const PG_PORT = Number(process.env.STAND_PG_PORT ?? 5433)
const API_PORT = process.env.STAND_API_PORT ?? '8000'
const DB = 'raduga'
const TEST_DB = 'raduga_test'
const dbOnly = process.argv.includes('--db')

function credentials() {
  if (existsSync(CREDENTIALS)) return JSON.parse(readFileSync(CREDENTIALS, 'utf8'))
  mkdirSync(HOME, { recursive: true })
  const c = { user: 'raduga', password: randomBytes(18).toString('base64url') }
  writeFileSync(CREDENTIALS, JSON.stringify(c, null, 2))
  return c
}

const url = (c, db) => `postgresql+psycopg://${c.user}:${c.password}@127.0.0.1:${PG_PORT}/${db}`

/** Запускает процесс бэкенда и ждёт его завершения; ненулевой код — ошибка шага. */
function run(title, args, env) {
  console.log(`[stand] ${title}`)
  return new Promise((resolve, reject) => {
    const p = spawn(PYTHON, args, { cwd: BACKEND, env, stdio: 'inherit' })
    p.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${title}: код ${code}`))))
  })
}

async function main() {
  if (!existsSync(PYTHON)) throw new Error(`Нет окружения бэкенда: ${PYTHON}. Выполните в backend/: uv sync --locked`)
  const c = credentials()
  const fresh = !existsSync(join(DATA, 'PG_VERSION'))
  const pg = new EmbeddedPostgres({
    databaseDir: DATA,
    user: c.user,
    password: c.password,
    port: PG_PORT,
    persistent: true,
    autoRehydrateSymlinks: true,
    onLog: () => {},
  })
  if (fresh) {
    console.log(`[stand] первый запуск: создаю кластер PostgreSQL в ${DATA}`)
    await pg.initialise()
  }
  await pg.start()
  const stop = async () => {
    await pg.stop().catch(() => undefined)
    process.exit(0)
  }
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
  if (fresh) {
    await pg.createDatabase(DB)
    await pg.createDatabase(TEST_DB)
  }
  console.log(`[stand] PostgreSQL 16 на 127.0.0.1:${PG_PORT}`)
  console.log(`[stand] для тестов бэкенда: TEST_DATABASE_URL=${url(c, TEST_DB)}`)
  if (dbOnly) return // держим процесс: база работает до Ctrl+C

  const env = {
    ...process.env,
    DATABASE_URL: url(c, DB),
    DEMO_MODE: process.env.DEMO_MODE ?? 'on',
    COOKIE_SECURE: 'false',
  }
  await run('миграции Alembic', ['-m', 'alembic', 'upgrade', 'head'], env)
  if (!existsSync(SEEDED)) {
    await run('учебные данные и импорт CSV', ['-m', 'app.demo.seed', 'demo', '--import-fixtures'], env)
    writeFileSync(SEEDED, new Date().toISOString())
  }
  console.log(`[stand] API и сайт: http://localhost:${API_PORT}`)
  const api = spawn(PYTHON, ['-m', 'uvicorn', 'app.main:app', '--port', API_PORT], {
    cwd: BACKEND,
    env,
    stdio: 'inherit',
  })
  api.on('exit', stop)
}

main().catch(async (err) => {
  console.error(`[stand] ${err.message}`)
  process.exit(1)
})
