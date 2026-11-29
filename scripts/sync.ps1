<#
.SYNOPSIS
    Подтягивает актуальную версию проекта из GitHub и обновляет то, что от неё зависит.

.DESCRIPTION
    Безопасная синхронизация для команды:
      1. git fetch — узнаём, что появилось в origin/main.
      2. Если локальная ветка просто отстаёт — перемотка вперёд (fast-forward).
         Если ветки разошлись (у нас есть свои незапушенные коммиты) или локальные
         правки мешают обновлению — ничего не трогаем, а пишем, что сделать вручную.
      3. После обновления по списку изменённых файлов:
           backend/uv.lock, pyproject -> uv sync --locked --inexact (uv стоит в backend/.venv)
           backend/migrations/**     -> alembic upgrade head
           frontend/package-lock.json-> npm ci
           frontend/**               -> npm run build (сайт отдаётся из frontend/dist)
      4. Итог пишется в .sync.log (в git не попадает); при обновлении или проблеме
         показывается всплывающее окно на 15 секунд.

    Запуск вручную:            pwsh -File scripts/sync.ps1
    Без всплывающих окон:      pwsh -File scripts/sync.ps1 -Quiet
    Регулярный запуск:         pwsh -File scripts/install-sync-task.ps1
#>
param(
    [switch]$Quiet
)

$ErrorActionPreference = 'Stop'
$Repo = Split-Path -Parent $PSScriptRoot
$Log = Join-Path $Repo '.sync.log'
$Branch = 'main'

function Write-Log([string]$Message) {
    $line = "{0:yyyy-MM-dd HH:mm:ss}  {1}" -f (Get-Date), $Message
    Add-Content -Path $Log -Value $line -Encoding utf8
    Write-Host $line
}

function Show-Popup([string]$Text) {
    if ($Quiet) { return }
    try {
        # Окно само закроется через 15 секунд и не блокирует следующий запуск.
        (New-Object -ComObject WScript.Shell).Popup($Text, 15, 'Радуга OEE — синхронизация', 64) | Out-Null
    } catch { }
}

function Invoke-Git([string[]]$GitArgs) {
    $out = & git -C $Repo @GitArgs 2>&1
    if ($LASTEXITCODE -ne 0) { throw "git $($GitArgs -join ' '): $out" }
    return $out
}

try {
    Invoke-Git @('fetch', '--quiet', 'origin', $Branch) | Out-Null

    $current = (Invoke-Git @('rev-parse', '--abbrev-ref', 'HEAD')).Trim()
    if ($current -ne $Branch) {
        Write-Log "Пропуск: открыта ветка '$current', а синхронизируется '$Branch'."
        exit 0
    }

    $counts = (Invoke-Git @('rev-list', '--left-right', '--count', "HEAD...origin/$Branch")).Trim() -split '\s+'
    $ahead = [int]$counts[0]
    $behind = [int]$counts[1]

    if ($behind -eq 0) {
        # Ничего нового: лог не засоряем, только при ручном запуске пишем в консоль.
        Write-Host "Актуально (своих незапушенных коммитов: $ahead)."
        exit 0
    }

    if ($ahead -gt 0) {
        $msg = "Ветки разошлись: у нас $ahead незапушенных коммитов, в GitHub $behind новых. Выполните вручную: git pull --rebase"
        Write-Log $msg
        Show-Popup $msg
        exit 1
    }

    $before = (Invoke-Git @('rev-parse', 'HEAD')).Trim()
    $incoming = Invoke-Git @('log', '--format=%h %an: %s', "HEAD..origin/$Branch")

    # merge --ff-only сам откажется, если локальные незакоммиченные правки затронуты обновлением.
    $merge = & git -C $Repo merge --ff-only --quiet "origin/$Branch" 2>&1
    if ($LASTEXITCODE -ne 0) {
        $msg = "Не удалось обновиться автоматически (мешают локальные правки?): $merge"
        Write-Log $msg
        Show-Popup "В GitHub $behind новых коммитов, но локальные правки мешают обновлению. Закоммитьте или уберите их и выполните git pull."
        exit 1
    }

    $changed = Invoke-Git @('diff', '--name-only', $before, 'HEAD')
    Write-Log "Обновлено на $behind коммит(ов):`n    $($incoming -join "`n    ")"

    $python = Join-Path $Repo 'backend\.venv\Scripts\python.exe'
    $steps = @()
    # Зависимости сервера фиксирует backend/uv.lock (requirements.txt больше нет). --inexact: не удалять
    # пакеты вне lock-файла — в том числе сам uv, установленный в это окружение.
    $uv = Join-Path $Repo 'backend\.venv\Scripts\uv.exe'
    if ($changed -match '^backend/(uv\.lock|pyproject\.toml)$' -and (Test-Path $uv)) {
        Push-Location (Join-Path $Repo 'backend')
        try { & $uv sync --locked --inexact --quiet; $steps += 'uv sync' } finally { Pop-Location }
    }
    if ($changed -match '^backend/migrations/' -and (Test-Path $python)) {
        Push-Location (Join-Path $Repo 'backend')
        try { & $python -m alembic upgrade head; $steps += 'alembic upgrade' } finally { Pop-Location }
    }
    if ($changed -match '^frontend/') {
        Push-Location (Join-Path $Repo 'frontend')
        try {
            if ($changed -match '^frontend/package-lock\.json$') { npm ci --silent; $steps += 'npm ci' }
            npm run build --silent | Out-Null; $steps += 'npm run build'
        } finally { Pop-Location }
    }
    $backendChanged = [bool]($changed -match '^backend/app/')
    if ($steps) { Write-Log "Выполнено: $($steps -join ', ')." }
    if ($backendChanged) { Write-Log 'Изменился код сервера: перезапустите сервер, чтобы он подхватил изменения.' }

    $popup = "Пришли изменения из GitHub ($behind):`n" + ($incoming | Select-Object -First 5 | Out-String)
    if ($backendChanged) { $popup += "`nПерезапустите сервер." }
    Show-Popup $popup
    exit 0
}
catch {
    Write-Log "Ошибка синхронизации: $($_.Exception.Message)"
    exit 2
}
