$ErrorActionPreference = "Continue"
$stamp = Get-Date -Format "yyyy-MM-ddTHH:mm:ssK"
$checks = @(
  @{Name="ui"; Url="http://127.0.0.1:31414/"},
  @{Name="api"; Url="http://127.0.0.1:41414/api/v1/health"},
  @{Name="database"; Url="http://127.0.0.1:41414/api/v1/ready"},
  @{Name="analytics"; Url="http://127.0.0.1:8140/health"}
)
$results = foreach ($check in $checks) {
  $watch = [Diagnostics.Stopwatch]::StartNew()
  try {
    $response = Invoke-WebRequest -Uri $check.Url -TimeoutSec 8 -UseBasicParsing
    [pscustomobject]@{Time=$stamp; Service=$check.Name; Status=$response.StatusCode; Milliseconds=$watch.ElapsedMilliseconds}
  } catch {
    [pscustomobject]@{Time=$stamp; Service=$check.Name; Status="ERROR"; Milliseconds=$watch.ElapsedMilliseconds}
  }
}
if (!(Test-Path ".streamsphere")) { New-Item -ItemType Directory ".streamsphere" -Force | Out-Null }
$results | Tee-Object -FilePath ".streamsphere/monitoring.csv" -Append | Format-Table
