/**
 * Локальный стенд без Docker: портативный PostgreSQL 16 (npm-пакет embedded-postgres) + API на :8000.
 *
 * Зачем: бэкенд работает только с PostgreSQL (backend/app/core/config.py), а ставить PostgreSQL
 * в систему или поднимать Compose ради разработки интерфейса не нужно. Бинарники лежат в
 * node_modules, данные — в `.local/postgres/` в корне репозитория (в git не попадают).
 *
 *   npm run stand            PostgreSQL → миграции → учебные данные, демо-участок и пример сценария
 *                            (каждое один раз) → API :8000 и два
 *                            фоновых процесса, как в compose.yaml: разбор остановок (очередь оценок
 *                            в PostgreSQL) и виртуальные часы симуляции (ADR-0015)
 *   npm run stand -- --db    только PostgreSQL: для `uv run pytest` (TEST_DATABASE_URL печатается)
 *
 * Сайт отдаётся из frontend/dist (`npm run build`), при разработке — `npm run dev` на :5173.
 * Пароль базы генерируется при первом запуске и хранится рядом с данными, в коде его нет.
 * Пароль демо-учёток бэкенд сам читает из `.env` (DEMO_PASSWORD). Учебный вход «Мастер / Админ»
 * включён (DEMO_MODE=on), если в окружении не задано иное.
 */
import EmbeddedPostgres from 'embedded-postgres'
import { spawn, spawnSync } from 'node:child_process'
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
// демо-участок появился позже учебного набора — свой признак, чтобы досеять уже существующий стенд
const SEEDED_FLOOR = join(HOME, '.seeded-floor')
// пример сценария с прогоном: без него вкладка «Прогноз» пуста — прогнозы выпускаются только в прогоне
const SEEDED_SCENARIO = join(HOME, '.seeded-scenario')
// 5433, а не 5432: не мешать системному PostgreSQL, если он появится
const PG_PORT = Number(process.env.STAND_PG_PORT ?? 5433)
const API_PORT = process.env.STAND_API_PORT ?? '8000'
const DB = 'raduga'
const TEST_DB = 'raduga_test'
const dbOnly = process.argv.includes('--db')

/**
 * Если прошлый стенд закрыли жёстко (закрыли окно терминала), на Windows его дочерние процессы живут
 * дальше: PostgreSQL держит данные и порт, и новый запуск упал бы. Останавливаем такой кластер штатно.
 */
function stopLeftoverCluster() {
  if (!existsSync(join(DATA, 'postmaster.pid'))) return
  const platform = { win32: 'windows', darwin: 'darwin', linux: 'linux' }[process.platform]
  const pgCtl = join(
    REPO,
    'frontend',
    'node_modules',
    '@embedded-postgres',
    `${platform}-${process.arch}`,
    'native',
    'bin',
    'pg_ctl',
  )
  const r = spawnSync(pgCtl, ['stop', '-D', DATA, '-m', 'fast'], { stdio: 'ignore' })
  if (r.status === 0) console.log('[stand] остановлен PostgreSQL от прошлого запуска')
}

/** Кластер, созданный до перехода на UTF-8, работает с ошибками на юникодных строках — сообщаем, как пересоздать. */
async function warnIfNotUtf8(pg) {
  const client = pg.getPgClient('postgres')
  try {
    await client.connect()
    const { rows } = await client.query('SHOW server_encoding')
    if (rows[0]?.server_encoding !== 'UTF8')
      console.warn(
        `[stand] кодировка базы ${rows[0]?.server_encoding}, нужна UTF8: остановите стенд и удалите ${HOME} — ` +
          'при следующем запуске база создастся заново с учебными данными',
      )
  } finally {
    await client.end().catch(() => undefined)
  }
}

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
    // Кодировка явно UTF-8: initdb на Windows иначе берёт системную (WIN1251), и запросы со строками
    // вне cp1251 (юникодные пробелы в очистке идентификаторов, значки в тексте) падают с UnicodeEncodeError.
    initdbFlags: ['--encoding=UTF8', '--locale=C'],
    onLog: () => {},
  })
  if (!fresh) stopLeftoverCluster()
  if (fresh) {
    console.log(`[stand] первый запуск: создаю кластер PostgreSQL в ${DATA}`)
    await pg.initialise()
  }
  await pg.start()
  if (!fresh) await warnIfNotUtf8(pg)
  /** Процессы бэкенда; при остановке стенда гасим их до базы, чтобы они не писали в закрытую базу. */
  const children = []
  let stopping = false
  const stop = async () => {
    if (stopping) return
    stopping = true
    for (const ch of children) ch.kill()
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
  if (!existsSync(SEEDED_FLOOR)) {
    await run('демо-участок на пяти станках', ['-m', 'app.demo.seed', 'floor'], env)
    writeFileSync(SEEDED_FLOOR, new Date().toISOString())
  }
  if (!existsSync(SEEDED_SCENARIO)) {
    // прогон двигают виртуальные часы, запущенные ниже: первые прогнозы — примерно через минуту
    await run('пример сценария на 21 день и его прогон', ['-m', 'app.demo.seed', 'scenario'], env)
    writeFileSync(SEEDED_SCENARIO, new Date().toISOString())
  }
  const processes = [
    ['API и сайт', ['-m', 'uvicorn', 'app.main:app', '--port', API_PORT]],
    ['разбор остановок', ['-m', 'app.investigations.worker']],
    ['виртуальные часы', ['-m', 'app.simulation.runner']],
  ]
  for (const [title, args] of processes) {
    const ch = spawn(PYTHON, args, { cwd: BACKEND, env, stdio: 'inherit' })
    // любой упавший процесс останавливает весь стенд: полуживой стенд хуже понятной ошибки
    ch.on('exit', (code) => {
      if (!stopping) console.error(`[stand] процесс «${title}» завершился (код ${code}) — останавливаю стенд`)
      void stop()
    })
    children.push(ch)
  }
  console.log(`[stand] API и сайт: http://localhost:${API_PORT}`)
}

main().catch(async (err) => {
  console.error(`[stand] ${err.message}`)
  process.exit(1)
})
