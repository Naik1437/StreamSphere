# Local backup, restore and monitoring

Run scripts/backup.ps1 from the repository root after the local stack is healthy. It writes a PostgreSQL custom dump and separate private media archive under .streamsphere/backups, then prints SHA-256 checksums. Keep the pair together and protect them like the media volume.

Restore requires both archive files inside .streamsphere/backups, the expected database password and typed confirmation. It replaces the local StreamSphere database and media contents. Validate a restore only in the isolated local stack, then run migrations and scripts/smoke.mjs.

Run scripts/monitor.ps1 for timestamped UI, API, database-readiness and analytics probes. Compose health checks report container state. Correlate structured API request IDs with logs. Worker logs report job state without media payloads or credentials.

Follow docs/incidents.md for exercises. Run outage recovery only with an existing verified backup and isolated project data.
