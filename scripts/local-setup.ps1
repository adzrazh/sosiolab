param([string]$PgBin = 'C:\Program Files\PostgreSQL\16\bin')
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$localRoot = Join-Path $projectRoot '.local'
$dataRoot = Join-Path $localRoot 'postgres'
$pgPort = 55439
if (!(Test-Path -LiteralPath (Join-Path $PgBin 'initdb.exe'))) { throw 'PostgreSQL 16 binaries required; supply -PgBin.' }
New-Item -ItemType Directory -Force $localRoot | Out-Null
$currentSid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
& icacls.exe $localRoot /inheritance:r /grant:r "*${currentSid}:(OI)(CI)F" '*S-1-5-18:(OI)(CI)F' | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Cannot restrict local secret directory.' }
if (Test-Path -LiteralPath (Join-Path $projectRoot '.env')) {
  if (!(Test-Path -LiteralPath (Join-Path $dataRoot 'PG_VERSION'))) { throw '.env exists without local cluster; inspect manually, no overwrite.' }
  & (Join-Path $PgBin 'pg_ctl.exe') -D $dataRoot status *> $null
  if ($LASTEXITCODE -ne 0) {
    $pgStartProcess = Start-Process -FilePath (Join-Path $PgBin 'pg_ctl.exe') -ArgumentList @('-D', "`"$dataRoot`"", '-l', "`"$(Join-Path $localRoot 'postgres.log')`"", '-w', 'start') -WindowStyle Hidden -PassThru
    $pgStartProcess.WaitForExit()
    if ($pgStartProcess.ExitCode -ne 0) { throw 'SosioLab cluster failed to start.' }
  }
  Write-Output 'Existing SosioLab local cluster preserved.'
  exit 0
}
if (Test-Path -LiteralPath $dataRoot) { throw 'Existing data directory without .env; inspect manually, no overwrite.' }
if (Get-NetTCPConnection -LocalPort $pgPort -State Listen -ErrorAction SilentlyContinue) { throw 'SosioLab PostgreSQL port occupied.' }
$adminPassword = [Convert]::ToHexString([System.Security.Cryptography.RandomNumberGenerator]::GetBytes(32)).ToLower()
$appPassword = [Convert]::ToHexString([System.Security.Cryptography.RandomNumberGenerator]::GetBytes(32)).ToLower()
$passwordFile = Join-Path $localRoot 'initdb-password.tmp'
Set-Content -LiteralPath $passwordFile -Value $adminPassword -Encoding ascii
try {
  & (Join-Path $PgBin 'initdb.exe') -D $dataRoot -U sosiolab_admin --pwfile=$passwordFile --auth=scram-sha-256 --encoding=UTF8 --locale=C | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'initdb failed.' }
} finally { Remove-Item -LiteralPath $passwordFile }
Add-Content -LiteralPath (Join-Path $dataRoot 'postgresql.conf') -Value "`nlisten_addresses = '127.0.0.1'`nport = $pgPort`nlog_statement = 'none'`nlog_min_error_statement = 'panic'"
$pgStartProcess = Start-Process -FilePath (Join-Path $PgBin 'pg_ctl.exe') -ArgumentList @('-D', "`"$dataRoot`"", '-l', "`"$(Join-Path $localRoot 'postgres.log')`"", '-w', 'start') -WindowStyle Hidden -PassThru
$pgStartProcess.WaitForExit()
if ($pgStartProcess.ExitCode -ne 0) { throw 'SosioLab cluster failed to start.' }
$env:PGPASSWORD = $adminPassword
try {
  $setupSql = "CREATE ROLE sosiolab_app LOGIN PASSWORD '$appPassword' NOSUPERUSER NOCREATEDB NOCREATEROLE;`nCREATE DATABASE sosiolab OWNER sosiolab_app;`nCREATE DATABASE sosiolab_test OWNER sosiolab_app;`nCREATE DATABASE sosiolab_restore_check OWNER sosiolab_app;"
  $setupSql | & (Join-Path $PgBin 'psql.exe') -h 127.0.0.1 -p $pgPort -U sosiolab_admin -d postgres -v ON_ERROR_STOP=1 *> $null
  if ($LASTEXITCODE -ne 0) { throw 'Local database creation failed.' }
} finally { Remove-Item Env:PGPASSWORD }
$envText = "DATABASE_URL=postgresql://sosiolab_app:$appPassword@127.0.0.1:$pgPort/sosiolab`nTEST_DATABASE_URL=postgresql://sosiolab_app:$appPassword@127.0.0.1:$pgPort/sosiolab_test`nRESTORE_DATABASE_URL=postgresql://sosiolab_app:$appPassword@127.0.0.1:$pgPort/sosiolab_restore_check`nAPP_ORIGIN=http://127.0.0.1:4310`nPORT=4310`nNODE_ENV=development`nPG_BIN=$($PgBin.Replace('\','/'))`n"
Set-Content -LiteralPath (Join-Path $projectRoot '.env') -Value $envText -Encoding utf8
& icacls.exe (Join-Path $projectRoot '.env') /inheritance:r /grant:r "*${currentSid}:F" '*S-1-5-18:F' | Out-Null
Set-Content -LiteralPath (Join-Path $localRoot 'postgres-admin.txt') -Value "Local cluster administrator. Do not commit/share.`nUser: sosiolab_admin`nPassword: $adminPassword" -Encoding utf8
Write-Output 'SosioLab isolated PostgreSQL ready on 127.0.0.1:55439. Private .env created; no credentials printed.'
