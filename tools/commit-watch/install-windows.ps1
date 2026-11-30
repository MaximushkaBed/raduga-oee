# Устанавливает ежеминутное наблюдение под текущим пользователем Windows.
[CmdletBinding()]
param(
    [string]$CodexThread = $env:CODEX_THREAD_ID,
    [switch]$Remove
)

$ErrorActionPreference = 'Stop'
$taskName = 'Raduga OEE - commit watch'
if ($Remove) {
    if (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue) {
        Unregister-ScheduledTask -TaskName $taskName -Confirm:$false
    }
    Write-Host 'Фоновое наблюдение отключено. Журнал доступен для чтения.'
    return
}

$repo = (Get-Item -LiteralPath (Join-Path $PSScriptRoot '..\..')).FullName
$python = Get-Command python3.exe, python.exe -CommandType Application -ErrorAction SilentlyContinue |
    Select-Object -First 1
if (-not $python) { throw 'Для наблюдателя нужен Python 3.9 или новее.' }
$pythonPath = & $python.Source -I -c 'import sys; assert sys.version_info >= (3, 9); print(sys.executable)'
if ($LASTEXITCODE -ne 0) { throw 'Не удалось запустить Python 3.9 или новее.' }
$pythonw = Join-Path (Split-Path -Parent $pythonPath) 'pythonw.exe'
if (-not (Test-Path -LiteralPath $pythonw -PathType Leaf)) { throw "Не найден $pythonw" }

$source = Join-Path $PSScriptRoot 'watch.py'
$installDir = Join-Path $env:LOCALAPPDATA 'RadugaOEE\commit-watch'
$sourceHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $source).Hash
$version = $sourceHash.Substring(0, 16)
$worker = Join-Path $installDir "watch-$version.py"
$arguments = '-I -X utf8 "{0}" --repo "{1}" sync --ff-only' -f $worker, $repo
if ($CodexThread) {
    $thread = ([guid]$CodexThread).ToString()
    $codex = (Get-Command codex.exe -CommandType Application -ErrorAction Stop).Source
    & $codex queue --help | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Для доставки в чат нужен Codex CLI с командой queue.' }
    $arguments += ' --codex-thread "{0}" --codex-exe "{1}"' -f $thread, $codex
}

# Планировщик запускает проверенную при установке копию, даже если очередной pull меняет watch.py.
New-Item -ItemType Directory -Path $installDir -Force | Out-Null
if (-not (Test-Path -LiteralPath $worker) -or (Get-FileHash -LiteralPath $worker).Hash -ne $sourceHash) {
    Copy-Item -LiteralPath $source -Destination $worker -Force
}
$action = New-ScheduledTaskAction -Execute $pythonw -Argument $arguments -WorkingDirectory $installDir
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 1)
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew `
    -ExecutionTimeLimit (New-TimeSpan -Minutes 15) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings `
    -Principal $principal -Description 'Журнал всех веток origin и fast-forward открытой main.' -Force | Out-Null
Start-ScheduledTask -TaskName $taskName
Write-Host "Включено задание «$taskName». Интервал проверки — одна минута."
