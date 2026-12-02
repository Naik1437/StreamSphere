# StreamSphere architecture

```mermaid
flowchart LR
  Browser -->|Same-origin API and range requests| Next
  Next --> Express
  Express -->|Authoritative transactions| PostgreSQL
  Express -->|Category cache| Redis
  Express -->|Bounded history and catalog| FastAPI
  Express -->|Private reads and source writes| Media
  Worker -->|Claim lease and publish rendition| PostgreSQL
  Worker -->|Decode and transcode| FFmpeg
  Worker -->|Originals, MP4 and JPEG| Media
```

```mermaid
erDiagram
  ACCOUNTS ||--o{ DEVICES : registers
  DEVICES ||--o{ AUTH_SESSIONS : authorizes
  ACCOUNTS ||--o| SUBSCRIPTIONS : holds
  SUBSCRIPTIONS ||--o| ENTITLEMENTS : grants
  CONTENT ||--o{ ASSETS : contains
  ASSETS ||--o| JOBS : processes
  ASSETS ||--o| RENDITIONS : produces
  DEVICES ||--o{ PLAYBACK_SESSIONS : opens
  RENDITIONS ||--o{ PLAYBACK_SESSIONS : selects
  ACCOUNTS ||--o{ PROGRESS : saves
  CONTENT ||--o{ PROGRESS : tracks
  ACCOUNTS ||--o{ PLAYLISTS : owns
  PLAYLISTS ||--o{ PLAYLIST_ITEMS : includes
  CONTENT ||--o{ PLAYLIST_ITEMS : references
```

Express owns business records. The worker owns processing transitions and rendition records, and FastAPI receives ephemeral data. PostgreSQL enforces ownership references, unique content checksums, and one job per asset. The playback creation transaction locks the account before checking device capacity and inserting a session. Support mutations use the same account lock and revocation drops earlier playback sessions. Range requests recheck entitlement and device scope against PostgreSQL. Redis stores short-lived category lists and does not decide playback authorization.

Catalog uses stable sort order and bounded offset pagination for the modest demo catalog. Move to keyset pagination after measuring high offsets. Request IDs are returned in response headers and structured logs. No request body, password, auth token or media URL is printed by the request logger.
