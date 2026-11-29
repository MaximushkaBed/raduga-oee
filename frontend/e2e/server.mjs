/**
 * Отдельный экземпляр приложения для сквозных тестов Playwright (запускается из `webServer`
 * в `playwright.config.ts`).
 *
 * Зачем отдельный: демо-база `backend/raduga.db` и сервер на :8000 показываются жюри, тесты не должны
 * менять их данные. Поэтому здесь:
 *   1. собирается фронтенд (`npm run build`) — сервер раздаёт тот же `dist`, что увидит жюри (ADR-0012);
 *   2. во временной папке создаётся пустая SQLite, на ней — `alembic upgrade head` и та же seed-команда,
 *      что в README (`python -m app.seed demo --import-fixtures`);
 *   3. добавляется вторая организация `org-b` для проверок изоляции (R08) — в seed её нет, а API
 *      создавать организации не умеет (см. `seed_org_b.py`);
 *   4. запускается uvicorn на отдельном порту (по умолчанию 8010).
 *
 * Каждый прогон начинается с новой базы, поэтому тесты не зависят от остатков прошлого запуска.
 * Бэкенд не меняется: всё задаётся переменными окружения из `backend/app/config.py`
 * (`DATABASE_URL`, `FRONTEND_DIST`). `DEMO_PASSWORD` бэкенд и seed сами читают из `.env` в корне;
 * скрипт его не читает и не печатает.
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const FRONTEND = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const REPO = resolve(FRONTEND, '..')
const BACKEND = join(REPO, 'backend')
const PORT = process.env.E2E_PORT ?? '8010'
const isWin = process.platform === 'win32'
const PYTHON = join(BACKEND, '.venv', isWin ? 'Scripts' : 'bin', isWin ? 'python.exe' : 'python')

if (!existsSync(PYTHON)) {
  console.error(`[e2e] Не найден Python бэкенда: ${PYTHON}. Создайте venv по README.`)
  process.exit(1)
}

// Playwright на Windows завершает сервер через taskkill /T /F, и папка прошлого прогона остаётся.
// Поэтому старые папки чистим при старте (занятые файлы пропускаем — их держит чужой процесс).
const TMP_ROOT = join(tmpdir(), 'raduga-e2e')
mkdirSync(TMP_ROOT, { recursive: true })
for (const old of readdirSync(TMP_ROOT)) {
  try {
    rmSync(join(TMP_ROOT, old), { recursive: true, force: true })
  } catch {
    /* папку держит ещё не завершённый процесс — не мешает новому прогону */
  }
}
const RUN_DIR = mkdtempSync(join(TMP_ROOT, 'run-'))
const DB_FILE = join(RUN_DIR, 'e2e.db').replaceAll('\\', '/')

const env = {
  ...process.env,
  DATABASE_URL: `sqlite:///${DB_FILE}`,
  FRONTEND_DIST: join(FRONTEND, 'dist'),
  // Модель в e2e не вызывается: честная ошибка «не настроено» (приёмка A08), без сети и без расходов.
  // Ключи из окружения разработчика убираем, чтобы тест не ушёл к настоящему провайдеру.
  AI_PROVIDER: 'disabled',
  ANTHROPIC_API_KEY: '',
  ANTHROPIC_AUTH_TOKEN: '',
  // Движок эмулятора нужен: e2e проверяет живой прогон (ADR-0009, ADR-0014).
  REPLAY_ENGINE: 'on',
  LOG_LEVEL: 'WARNING',
  PYTHONIOENCODING: 'utf-8',
}

/** Выполняет шаг подготовки и останавливает запуск, если шаг упал. */
function step(title, cmd, args, cwd) {
  console.log(`[e2e] ${title}`)
  // shell нужен только для npm (на Windows это npm.cmd); аргументы — константы этого файла
  const r = spawnSync(cmd, args, { cwd, env, stdio: 'inherit', shell: cmd === 'npm' })
  if (r.status !== 0) {
    console.error(`[e2e] Шаг «${title}» завершился с кодом ${r.status}`)
    process.exit(r.status ?? 1)
  }
}

if (process.env.E2E_SKIP_BUILD !== '1') step('сборка фронтенда', 'npm', ['run', 'build'], FRONTEND)
step('миграции Alembic', PYTHON, ['-m', 'alembic', 'upgrade', 'head'], BACKEND)
step('демо-организация и учебные CSV', PYTHON, ['-m', 'app.seed', 'demo', '--import-fixtures'], BACKEND)
step('вторая организация org-b', PYTHON, [join(FRONTEND, 'e2e', 'seed_org_b.py')], BACKEND)

console.log(`[e2e] сервер на http://127.0.0.1:${PORT}, база ${DB_FILE}`)
const server = spawn(
  PYTHON,
  ['-m', 'uvicorn', 'app.main:app', '--app-dir', BACKEND, '--host', '127.0.0.1', '--port', PORT],
  { cwd: BACKEND, env, stdio: 'inherit' },
)

// Корректное завершение (Ctrl+C, обычный SIGTERM): гасим uvicorn и удаляем временную базу.
let stopping = false
function stop() {
  if (stopping) return
  stopping = true
  server.kill()
}
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, stop)
server.on('exit', (code) => {
  try {
    rmSync(RUN_DIR, { recursive: true, force: true })
  } catch {
    /* SQLite ещё держит файл — уберёт следующий запуск */
  }
  process.exit(stopping ? 0 : (code ?? 1))
})
