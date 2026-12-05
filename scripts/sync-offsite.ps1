# Scheduled as the current owner only; no stored password, elevation or visible window.
$ErrorActionPreference = 'Stop'
$taskProjectRoot = Split-Path -Parent $PSScriptRoot
$taskNodePath = Join-Path $taskProjectRoot '.local\runtime\node-v24.22.1-win-x64\node.exe'
$taskLogPath = Join-Path $taskProjectRoot '.local\offsite-sync-status.log'
Push-Location $taskProjectRoot
try {
    & $taskNodePath (Join-Path $PSScriptRoot 'offsite-sync.mjs') *> $taskLogPath
    exit $LASTEXITCODE
} finally { Pop-Location }
