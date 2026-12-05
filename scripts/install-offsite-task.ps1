# Install only the narrowly named SosioLab task after the first verified manual sync.
$ErrorActionPreference = 'Stop'
$taskProjectRoot = Split-Path -Parent $PSScriptRoot
$taskStatusPath = Join-Path $taskProjectRoot '.local\vps-offsite\operations\sync-status.json'
$taskStatus = Get-Content -LiteralPath $taskStatusPath -Raw | ConvertFrom-Json
if ($taskStatus.verified -ne $true -or $taskStatus.restore_tables -ne 39) { throw 'Verifikasi salinan offsite pertama belum lulus.' }
$taskName = 'SosioLabOffsiteSync'
$taskExisting = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
$taskNodePath = Join-Path $taskProjectRoot '.local\runtime\node-v24.22.1-win-x64\node.exe'
$taskSyncPath = Join-Path $PSScriptRoot 'offsite-sync.mjs'
$taskLogPath = Join-Path $taskProjectRoot '.local\offsite-sync-status.log'
if (@($taskNodePath,$taskSyncPath,$taskLogPath) | Where-Object { $_ -match "['`r`n]" }) { throw 'Path task tidak valid.' }
# A direct native Node command; no PowerShell file or execution-policy change.
$taskCommand = "& '$taskNodePath' '$taskSyncPath' *> '$taskLogPath'; exit " + '$LASTEXITCODE'
$taskArguments = '-NoProfile -NonInteractive -WindowStyle Hidden -Command "' + $taskCommand + '"'
if ($taskExisting) {
    if ($taskExisting.Actions.Count -ne 1 -or $taskExisting.Actions[0].Arguments -ne $taskArguments) { throw 'Nama task sudah dipakai konfigurasi lain; tidak diubah.' }
    Write-Output 'Task sinkronisasi SosioLab sudah tersedia.'
    exit 0
}
$taskAction = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $taskArguments -WorkingDirectory $taskProjectRoot
$taskTriggers = @((New-ScheduledTaskTrigger -AtLogOn -User ([System.Security.Principal.WindowsIdentity]::GetCurrent().Name)), (New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(5) -RepetitionInterval (New-TimeSpan -Minutes 30)))
$taskPrincipal = New-ScheduledTaskPrincipal -UserId ([System.Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Limited
$taskSettings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 10)
Register-ScheduledTask -TaskName $taskName -Action $taskAction -Trigger $taskTriggers -Principal $taskPrincipal -Settings $taskSettings -Description 'Salin backup SosioLab terenkripsi ke PC; verifikasi hash/dekripsi dan kirim receipt tanpa mengirim recovery key.' | Out-Null
Write-Output 'Task offsite SosioLab terpasang: saat login dan setiap 30 menit ketika owner masuk Windows.'
