# StreamSphere

**Project 14 — Video Content, Playback Entitlements & Subscription Platform**

An educational, full-stack OTT platform using synthetic accounts, original test media, and sandbox integrations. Viewers discover and play authorized content; staff manage publishing, media jobs and subscriptions. Protected media is reauthorized by the server on every request.

## Live evaluation

| Resource | Link |
| --- | --- |
| Hosted application | [Open StreamSphere](https://streamsphere-ui-78ry.onrender.com/) |
| API base URL | [`https://streamsphere-api-78ry.onrender.com/api/v1`](https://streamsphere-api-78ry.onrender.com/api/v1) |
| API readiness | [Readiness endpoint](https://streamsphere-api-78ry.onrender.com/api/v1/ready) |
| Verified application revision | [`b4f2f4d`](https://github.com/Naik1437/StreamSphere/commit/b4f2f4d5609152e5199aae8c84d7f2c0be8727f1) |
| CI evidence (3 Dec 2026) | [Passing checks](https://github.com/Naik1437/StreamSphere/actions/runs/47038320422) |
| CD evidence (3 Dec 2026) | [Successful Render release](https://github.com/Naik1437/StreamSphere/actions/runs/47045751835) |

The cited release verified all four Render services at the same application revision. The hosted editor seed command subsequently reported ready playable media and thumbnails for Blue Hour, Afterlight and Night Signal. Free services can sleep and may take time to wake; the evaluation release does not promise continuous availability. Hosted evaluator credentials are shared privately, not published in this repository.

## Features and roles

| Role | Capabilities |
| --- | --- |
| Viewer | Search and filter catalog, play authorized media, resume viewing, manage playlists, devices and account |
| Content editor | Create drafts, edit metadata, upload test video, track processing, publish ready content |
| Media operations | Filter processing jobs, inspect details and attempts, retry terminal failures |
| Subscription support | Search accounts, grant or expire access |
| Administrator | Staff workspaces and role management |

- Server-side subscription, entitlement, session and device checks, including on protected media range requests.
- Durable PostgreSQL job claims, bounded retries, real FFmpeg transcoding to 480p MP4, and generated JPEG thumbnails.
- FastAPI recommendations with bounded inputs and a catalog fallback.
- Private media storage adapters, sandbox payment and email integration, structured health and job evidence.

### Genuine local UI evidence

![StreamSphere local viewer playback](docs/evidence/ui-2026-12-03/viewer-playback.png)

[Studio](docs/evidence/ui-2026-12-03/editor-studio.png) · [Media Operations](docs/evidence/ui-2026-12-03/operations-jobs.png) · [Account administration](docs/evidence/ui-2026-12-03/admin-accounts.png) · [Mobile Studio](docs/evidence/ui-2026-12-03/editor-studio-mobile.png)

These are committed local-browser screenshots, not hosted screenshots.

## Architecture

```mermaid
flowchart TD
  B[Browser] --> U[Next.js UI]
  U -->|Same-origin API proxy| A[Express API]
  A -->|Authoritative transactions| P[(PostgreSQL)]
  A -->|Category cache| R[(Redis-compatible cache)]
  A -->|Bounded recommendation inputs| F[FastAPI analytics]
  A -->|Private media access| S[Private object storage]
  A -->|Hosted job delivery| Q[QStash]
  Q -->|Signed HTTP delivery| W[Python FFmpeg worker]
  W -->|Leases and results| P
  W -->|Originals, MP4 and JPEG| S
```

Local Compose uses PostgreSQL, Redis and a polling worker with a private media volume (or a configured storage adapter). The hosted deployment uses four Render Free Docker web services, Neon PostgreSQL over TLS, Render Key Value for cache, QStash signed delivery, and Vercel Private Blob for media. PostgreSQL remains authoritative for entitlement and processing state. The worker uses a lease and claim identifier to prevent stale results; Redis cannot authorize playback.

See [architecture and ERD](docs/architecture.md), [Render deployment](docs/render-deployment.md) and [operations](docs/operations.md).

## Run locally

**Prerequisites:** Git, Docker Desktop with Compose V2, Node.js 22+, and a supported browser.

```powershell
git clone https://github.com/Naik1437/StreamSphere.git
cd StreamSphere
Copy-Item .env.example .env
```

Edit the ignored `.env` privately. Set `DB_PASSWORD` to a randomly generated hex string and `DEMO_PASSWORD` to a locally chosen password of at least 12 characters. Keep the default local media configuration for the self-contained synthetic demo. Do not copy production credentials or commit the populated environment file.

```powershell
docker compose up -d --build --wait
docker compose ps
npm ci
```

- UI: http://127.0.0.1:31414/
- API and analytics are loopback-bound on ports 41414 and 8140.
- Startup applies PostgreSQL migrations and seeds synthetic accounts and catalog data. Allow the initial media transcodes to finish.
- Local seeded accounts: `viewer@streamsphere.test`, `editor@streamsphere.test`, `operations@streamsphere.test`, `support@streamsphere.test` and `admin@streamsphere.test`. Use the password you supplied in your own local environment.

See [demo walkthrough](docs/demo-walkthrough.md) for the role sequence.

## API documentation and testing

- [OpenAPI specification](docs/openapi.json) — 43 documented operations.
- [Postman collection](docs/postman.json) — 71 requests. Import the collection, configure its local demo password privately and use its cookie jar; set dependent identifiers from API responses.
- [CI workflow](.github/workflows/ci.yml) and [Render release workflow](.github/workflows/render.yml).

```powershell
npm test
node scripts/verify-api-docs.mjs
npm run lint -w ui
npm run build
node scripts/smoke.mjs
npx playwright install chromium
npx playwright test --project=desktop
```

Set `PW_CHANNEL` to an installed Playwright-compatible browser channel if needed. Run the tests against the isolated local stack, not the shared hosted evaluation database.

### Recorded verification — 3 December 2026

At the verified application revision linked above:

| Test suite | Result |
| --- | --- |
| Node API | 22 passed |
| UI unit tests | 3 passed |
| Python analytics | 5 passed |
| Python media worker | 6 passed |
| Desktop Playwright | 18 passed |
| Integrated API and PostgreSQL stress checks | Passed |

The CI run also passed API-documentation parity, lint, build, dependency scans, secret scanning, Compose health and real upload-to-playback browser checks. Node API coverage was 63.70% lines, 71.80% branches and 55.15% functions. These figures refer to the recorded isolated CI run, not a comprehensive hosted regression or production capacity test.

## Deployment and operations

The [Render deployment guide](docs/render-deployment.md) describes provider configuration, environment secrets and free-tier prerequisites. Native Render auto-deploy is disabled. The release workflow checks protected main, successful non-PR CI for the exact commit, merged PR authorization (explicit solo-owner policy), service plans and live deployment revisions.

The initial hosted release was manually dispatched and passed. Subsequent qualifying main CI runs are configured to trigger deployment, subject to the same release gates. Never bypass the gates or publish credentials.

- [Local backup, restore and monitoring](docs/operations.md)
- [Incident exercises and recovery](docs/incidents.md)
- [Deployment and staging procedures](docs/deployment.md)
- [Payment and private storage readiness](docs/a08-payment-email-readiness.md)
- [Paddle Sandbox integration](docs/a08-paddle-integration.md)

## Evaluation scope and known limitations

All 15 assessment areas are addressed in the submitted technical report and detailed traceability matrix; implementation evidence is not an evaluator-assigned score. Local and CI verification, provider integration and hosted release evidence are distinct.

- Paddle Sandbox substitutes for Stripe onboarding; evaluator acceptance of this substitution is not recorded. No real payments are performed.
- The hosted webhook is configured; a full hosted payment/email lifecycle and direct hosted browser playback/revocation suite have not been recorded.
- Separate staging execution, a hosted backup/restore drill, dedicated CDN verification, and complete hosted incident recovery remain outstanding.
- The solo-owner release is not independent reviewer approval. Credential rotation should be completed and verified before stronger security claims.
- The application uses original synthetic test media, not a licensed commercial media catalog. Free-tier quotas and cold starts limit the evaluation environment.

The project demonstrates a working entitlement-aware media platform, with repeatable local setup, documented API contracts, automated verification, and a gated cloud release. The existing documentation and run links are the evidence for those claims.
