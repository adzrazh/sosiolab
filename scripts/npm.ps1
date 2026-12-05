# Run with the project-pinned portable Node without changing global Node/NVM.
param([Parameter(ValueFromRemainingArguments=$true)][string[]]$NpmArgs)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$nodeVersion = (Get-Content -LiteralPath (Join-Path $projectRoot '.node-version') -Raw).Trim()
$runtimePath = Join-Path $projectRoot ".local\runtime\node-v$nodeVersion-win-x64"
if (!(Test-Path -LiteralPath (Join-Path $runtimePath 'node.exe'))) { throw 'Pinned runtime missing. Follow docs/LOCAL_DEVELOPMENT.md.' }
$env:PATH = "$runtimePath;$env:PATH"
Push-Location $projectRoot
try { & (Join-Path $runtimePath 'npm.cmd') @NpmArgs; exit $LASTEXITCODE } finally { Pop-Location }
