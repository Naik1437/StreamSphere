$ErrorActionPreference = 'Stop'

# Restore a synthetic row into disposable databases in the existing local
# Postgres container. The application database and its Compose volumes are not
# touched. Media extraction is similarly confined to /tmp inside the API.
$sourceDb = 'streamsphere_restore_src'
$targetDb = 'streamsphere_restore_dst'
try {
  docker compose exec -T db psql -U streamsphere -d postgres -c "DROP DATABASE IF EXISTS $sourceDb WITH (FORCE)"
  if ($LASTEXITCODE -ne 0) { throw 'Could not clear prior disposable source database.' }
  docker compose exec -T db psql -U streamsphere -d postgres -c "DROP DATABASE IF EXISTS $targetDb WITH (FORCE)"
  if ($LASTEXITCODE -ne 0) { throw 'Could not clear prior disposable target database.' }
  docker compose exec -T db createdb -U streamsphere $sourceDb
  if ($LASTEXITCODE -ne 0) { throw 'Could not create disposable source database.' }
  docker compose exec -T db createdb -U streamsphere $targetDb
  if ($LASTEXITCODE -ne 0) { throw 'Could not create disposable target database.' }
  docker compose exec -T db psql -U streamsphere -d $sourceDb -v ON_ERROR_STOP=1 -c "CREATE TABLE restore_probe(id integer primary key, marker text not null); INSERT INTO restore_probe VALUES (1, 'isolated-roundtrip')"
  if ($LASTEXITCODE -ne 0) { throw 'Could not seed restore probe.' }
  docker compose exec -T db pg_dump -U streamsphere -d $sourceDb -Fc -f /tmp/streamsphere-restore-probe.dump
  if ($LASTEXITCODE -ne 0) { throw 'Disposable backup failed.' }
  docker compose exec -T db pg_restore -U streamsphere -d $targetDb --no-owner /tmp/streamsphere-restore-probe.dump
  if ($LASTEXITCODE -ne 0) { throw 'Disposable restore failed.' }
  $marker = docker compose exec -T db psql -U streamsphere -d $targetDb -Atc 'SELECT marker FROM restore_probe WHERE id=1'
  if ($LASTEXITCODE -ne 0 -or $marker.Trim() -ne 'isolated-roundtrip') { throw 'Restored database content did not match.' }
  Write-Output 'PASS isolated PostgreSQL dump, restore and content verification'
  docker compose exec -T api sh -lc 'set -e; mkdir -p /tmp/streamsphere-restore-drill/src /tmp/streamsphere-restore-drill/dst; printf isolated-media > /tmp/streamsphere-restore-drill/src/probe.mp4; tar -C /tmp/streamsphere-restore-drill/src -cf /tmp/streamsphere-restore-drill/media.tar .; tar -C /tmp/streamsphere-restore-drill/dst -xf /tmp/streamsphere-restore-drill/media.tar; cmp /tmp/streamsphere-restore-drill/src/probe.mp4 /tmp/streamsphere-restore-drill/dst/probe.mp4; rm -rf /tmp/streamsphere-restore-drill; echo PASS isolated media archive restore and content verification'
  if ($LASTEXITCODE -ne 0) { throw 'Disposable media restore drill failed.' }
} finally {
  docker compose exec -T db psql -U streamsphere -d postgres -c "DROP DATABASE IF EXISTS $sourceDb WITH (FORCE)" | Out-Null
  docker compose exec -T db psql -U streamsphere -d postgres -c "DROP DATABASE IF EXISTS $targetDb WITH (FORCE)" | Out-Null
  docker compose exec -T db rm -f /tmp/streamsphere-restore-probe.dump | Out-Null
  docker compose exec -T api rm -rf /tmp/streamsphere-restore-drill | Out-Null
}
