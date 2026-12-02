# Release notes

## Local implementation checkpoint

- Added the first PostgreSQL migration for accounts, permissions, titles, jobs, playback, progress and playlists.
- Added a worker with bounded FFmpeg processing, database leases and controlled job retries.
- Added the client, Express API, FastAPI ranking service, Compose configuration and local checks.
- Provider integrations and hosted deployment remain pending.
