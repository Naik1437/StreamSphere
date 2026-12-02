# Incident exercises

These are local exercise procedures. Capture request IDs, job IDs, timestamps, expected and actual outcomes, and the recovery verification for each run.

| Scenario | Reproduce in isolated Compose | Diagnose | Recover and verify |
|---|---|---|---|
| Failed transcode | Upload a corrupt file with an MP4 container signature as an editor | Check Operations, worker logs and job attempts | Upload a valid replacement or correct storage, then retry a terminal job and verify a ready rendition |
| Playback interruption | Revoke the demo viewer entitlement while playback is open | Correlate failed byte-range requests with entitlement and session state | Grant access and start a new authorized session |
| Entitlement mismatch | Compare a previously issued viewer media URL with a recently expired entitlement | Check subscription status, entitlement and device identity | Restore the correct current state through support and verify replay denial before recovery |
| High API/CDN latency | In a disposable local environment, pause analytics and request recommendations | Compare API request durations and timeout with dependency logs | Resume analytics and verify ranking. CDN latency needs a staging exercise |
| Storage outage | In a disposable local environment with a backup, remove access to a selected rendition | Check 503 request ID and verify the object still exists in the backup | Restore the selected rendition and verify an authorized byte-range read |

Use `scripts/monitor.ps1` to record response times while reproducing latency and dependency outages. Use `scripts/backup.ps1` before destructive storage or restore exercises. Restore only with `scripts/restore.ps1` in the isolated project stack. Record the emitted request ID, job ID, captured logs and before/after behavior in `PROJECT_STATUS.md`. No incident is considered exercised until this evidence is recorded.

## Local exercise evidence — 2026-12-02

| Exercise | Failure and diagnosis | Recovery and verification |
|---|---|---|
| Playback interruption | Support disabled the synthetic viewer entitlement while an authorized media URL was active. The old request was denied with HTTP 403, request `59f3a699-116b-44fb-8351-a8b82fc7d9e6`. | Support re-enabled the synthetic entitlement, a fresh session was issued, and byte-range delivery returned HTTP 206, request `d6ff5bc5-b16a-4063-9fcf-98b05de53335`. |
| Recommendation dependency latency | Paused only the local analytics service. API recommendation request timed out at the configured dependency boundary and used catalog fallback; HTTP 200, 3 items, 1,567 ms, request `5e205d55-e91c-4cf7-9840-e97cee308c81`. | Analytics container was unpaused in a `finally` block. The healthcheck returned healthy afterward. |
| Private storage outage (isolated adapter fixture) | Removed a synthetic object from the temporary private-storage root; read returned `ENOENT`, without changing the mounted media volume. | Restored the same object bytes, then a byte-range read returned the expected data. Regression test: `local storage outage is diagnosed and the same private object recovers after restore`. |

The analytics outage is a local dependency-latency simulation, not a CDN latency test. No CDN/provider endpoint is configured, so high-CDN-latency and external object-store outage remain unverified.

Do not run outage exercises against evaluation or production resources without an approved maintenance window.
