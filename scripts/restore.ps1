param(
  [Parameter(Mandatory=$true)][string]$DatabaseArchive,
  [Parameter(Mandatory=$true)][string]$MediaArchive,
  [Parameter(Mandatory=$true)][string]$ExpectedDatabasePassword
)
$ErrorActionPreference = "Stop"
foreach ($archive in @($DatabaseArchive,$MediaArchive)) {
  if (!(Test-Path -LiteralPath $archive -PathType Leaf)) { throw "Archive does not exist: $archive" }
  if ((Resolve-Path $archive).Path -notmatch '\.streamsphere\backups\') { throw "Restore files must stay inside .streamsphere/backups." }
}
$passwordLine = Get-Content ".env" | Where-Object { $_ -match '^DB_PASSWORD=' } | Select-Object -First 1
$password = $passwordLine -replace '^DB_PASSWORD=', ''
if ($password -ne $ExpectedDatabasePassword) { throw "Database credential confirmation did not match." }
Write-Warning "Restore replaces only the isolated StreamSphere database and media volume."
$confirmation = Read-Host "Type RESTORE STREAMSPHERE to continue"
if ($confirmation -cne "RESTORE STREAMSPHERE") { throw "Restore canceled." }
docker compose cp $DatabaseArchive db:/tmp/streamsphere-restore.dump
if ($LASTEXITCODE -ne 0) { throw "Could not copy database archive." }
docker compose exec -T db pg_restore -U streamsphere -d streamsphere --clean --if-exists --no-owner --no-acl /tmp/streamsphere-restore.dump
if ($LASTEXITCODE -ne 0) { throw "Database restore failed." }
docker compose cp $MediaArchive api:/tmp/streamsphere-media.tar
if ($LASTEXITCODE -ne 0) { throw "Could not copy media archive." }
docker compose exec -T api sh -c "find /media -mindepth 1 -maxdepth 1 -exec rm -rf -- {} + && tar -C /media -xf /tmp/streamsphere-media.tar"
if ($LASTEXITCODE -ne 0) { throw "Media restore failed." }
docker compose exec -T db rm -f /tmp/streamsphere-restore.dump
docker compose exec -T api rm -f /tmp/streamsphere-media.tar
Invoke-RestMethod "http://127.0.0.1:41414/api/v1/ready" | ConvertTo-Json
Write-Output "Restore completed. Run scripts/smoke.mjs and protected playback verification."
