# StreamSphere

An educational OTT platform for synthetic accounts and original test media.

## Local setup

Install Docker Desktop with Compose and Node.js 22. Copy .env.example to .env, set DB_PASSWORD to a random hex string, and set a local DEMO_PASSWORD of 12 or more characters.

```powershell
docker compose up -d --build
docker compose ps
npm ci
npm test
docker compose exec analytics pytest -q
docker compose exec worker python -m unittest test_worker
node scripts/smoke.mjs
```

Open http://127.0.0.1:31414. API and analytics are loopback-bound at ports 41414 and 8140. Seed users are viewer, editor, operations, support and admin, each at @streamsphere.test and each using the password configured locally in .env. The seed migrates PostgreSQL and the worker creates original synthetic test patterns in the private media volume. Wait for the first transcodes to finish before running the smoke suite.

## Architecture

Next.js rewrites same-origin requests to Express. Express owns accounts, subscription data, catalog, playlists and playback sessions in PostgreSQL. FastAPI computes ranking from bounded inputs supplied by Express. The worker claims durable jobs directly through PostgreSQL and stores renditions in a private volume. SQL makes row locking and transaction boundaries explicit. Redis caches category lists. PostgreSQL remains authoritative for authorization and processing. See [architecture and ERD](docs/architecture.md).

The media route validates the authenticated device, a short-lived playback identifier, current entitlement and publication on each HTTP request. It supports byte ranges and returns private, non-cacheable responses. The processing lease and claim ID prevent stale workers from publishing job results after recovery. Local Compose is the only configured runtime in this checkpoint.

The OpenAPI document and Postman collection are in docs/. Import the collection, set demoPassword from the local .env, and use the Postman cookie jar. Set id and content from API responses before running dependent requests.

For browser testing, run `npx playwright install chromium` and then `npx playwright test`. Alternatively, set PW_CHANNEL to an installed Playwright-compatible browser channel. Discovery screenshots are saved with the test results.
