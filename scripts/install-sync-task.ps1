<#
.SYNOPSIS
    Ставит (или снимает) регулярную синхронизацию с GitHub в Планировщик заданий Windows.

.DESCRIPTION
    Задача «Raduga OEE — sync» запускает scripts/sync.ps1 каждые N минут от имени
    текущего пользователя (права администратора не нужны). Скрипт только перематывает
    ветку вперёд и никогда не перезаписывает локальные правки — см. sync.ps1.

    Поставить (каждые 10 минут):   pwsh -File scripts/install-sync-task.ps1
    Другой интервал:               pwsh -File scripts/install-sync-task.ps1 -Minutes 30
    Снять:                         pwsh -File scripts/install-sync-task.ps1 -Remove
#>
param(
    [int]$Minutes = 10,
    [switch]$Remove
)

$ErrorActionPreference = 'Stop'
$TaskName = 'Raduga OEE - sync'

if ($Remove) {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
    Write-Host "Задача «$TaskName» снята."
    exit 0
}

$script = Join-Path $PSScriptRoot 'sync.ps1'
$shell = (Get-Command pwsh -ErrorAction SilentlyContinue).Source
if (-not $shell) { $shell = (Get-Command powershell).Source }

$action = New-ScheduledTaskAction -Execute $shell `
    -Argument "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$script`"" `
    -WorkingDirectory (Split-Path -Parent $PSScriptRoot)
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes $Minutes)
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew `
    -ExecutionTimeLimit (New-TimeSpan -Minutes 15) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries

Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings `
    -Description 'Подтягивает актуальную версию raduga-oee из GitHub (только fast-forward).' -Force | Out-Null

Write-Host "Готово: «$TaskName» каждые $Minutes мин. Журнал — .sync.log в корне проекта."
