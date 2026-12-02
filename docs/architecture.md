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

## Design decisions and ownership

- The Next.js App Router owns browser routes; Express remains the versioned business API at `/api/v1`. Dynamic title routes use the same authenticated title and playback APIs as discovery.
- PostgreSQL is authoritative for accounts, catalog, entitlements, devices, playback, playlists, and job state. Redis is a disposable category cache only.
- The Express service owns request authorization and transaction boundaries. The Python analytics service owns recommendation ranking only; it does not mutate application data. The Python FFmpeg worker owns job claims, bounded processing, renditions, and retry state.
- Raw protected object keys are never exposed to the browser. Playback and thumbnail reads resolve private storage keys only after server-side authorization.
- Stripe Checkout uses a server-only secret and caller idempotency key. Webhook signatures are verified over raw bytes and event IDs are deduplicated in PostgreSQL.
- Local private filesystem storage and S3-compatible storage are separate adapters. Vercel Blob is not S3-compatible; the current adapter must not be pointed at Blob. Production requires a native Blob adapter or an S3-compatible private bucket plus a worker host that supports long-running FFmpeg.
- Same-origin /api proxying avoids browser access to service credentials. HTTPS, secret injection, private database connectivity, worker queue durability, and external quota eligibility remain environment-specific release gates.

## Route and repository ownership

Express middleware owns request IDs, session authentication and JSON errors. API modules under `api/src/routes/` own account/support, playback/media, subscriptions, catalog, content/playlists/uploads, jobs and recommendations; query helpers in `api/src/repositories/` own support-account search. `app.js` composes shared middleware and the versioned router. Postgres stays authoritative. `playback.js` owns entitlement/session checks and byte delivery; `subscriptions.js` invokes integration services inside transactional webhook processing.
