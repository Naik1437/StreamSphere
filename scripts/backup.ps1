param(
  [string]$Output = ".streamsphere/backups",
  [string]$ExpectedDatabasePassword
)
$ErrorActionPreference = "Stop"
if (!(Test-Path ".env")) { throw "Copy .env.example to .env first." }
$passwordLine = Get-Content ".env" | Where-Object { $_ -match '^DB_PASSWORD=' } | Select-Object -First 1
$password = $passwordLine -replace '^DB_PASSWORD=', ''
if ($ExpectedDatabasePassword -and $password -ne $ExpectedDatabasePassword) { throw "Database credential confirmation did not match." }
if (!(Test-Path $Output)) { New-Item -ItemType Directory -Path $Output -Force | Out-Null }
$stamp = Get-Date -Format "yyyyMMdd-HHmmss"
$absoluteOutput = (Resolve-Path $Output).Path
$archive = Join-Path $absoluteOutput "streamsphere-$stamp.dump"
docker compose exec -T db pg_dump -U streamsphere -d streamsphere -Fc --no-owner --no-acl --file=/tmp/streamsphere.dump
if ($LASTEXITCODE -ne 0) { throw "Database dump failed." }
docker compose cp db:/tmp/streamsphere.dump $archive
if ($LASTEXITCODE -ne 0) { throw "Could not copy database dump." }
docker compose exec -T db rm -f /tmp/streamsphere.dump
docker compose exec -T api tar -C /media -cf /tmp/streamsphere-media.tar .
if ($LASTEXITCODE -ne 0) { throw "Private media archive failed." }
docker compose cp api:/tmp/streamsphere-media.tar ($archive + ".media.tar")
if ($LASTEXITCODE -ne 0) { throw "Could not copy media archive." }
docker compose exec -T api rm -f /tmp/streamsphere-media.tar
Get-FileHash $archive,($archive + ".media.tar") -Algorithm SHA256 | Format-Table
Write-Output "Backup pair created in $absoluteOutput. Keep both files private."
