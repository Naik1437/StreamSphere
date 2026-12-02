# Deployment preparation and compatibility

## Approved plan (not deployed)

The approved plan remains Vercel Hobby for Next.js/API/FastAPI, Neon Free PostgreSQL, Upstash Free Redis, Vercel Private Blob, Stripe test mode, and Mailtrap Free. No resources were provisioned and no plan/eligibility/quota was verified. Do not deploy until the local demo is recorded and account eligibility is confirmed.

Local Compose is the complete reproducible stack: UI, Express API, PostgreSQL, Redis, Python recommendations and the bounded FFmpeg worker. The API and analytics folders include Vercel function entry/configuration templates. `worker/Dockerfile` is the portable worker image.

## Verified compatibility boundary

- `api/src/storage.js` implements authenticated AWS Signature V4 S3-compatible object requests, private byte-range proxying and bounded retries. Its request signature, payload hash, transient retry and range behavior pass a local protocol test server.
- The S3 adapter is **not compatible with Vercel Blob**: Blob's token-based API is not an S3 endpoint. Do not set Vercel Blob credentials in `BLOB_S3_*`. A separate native private Blob adapter is documented below; no live provider has been verified.
- The FFmpeg worker is a continuously running Docker process. Vercel Functions are request-bounded and do not run this worker loop; production requires a durable queue subscriber/on-demand worker proven on the account, or the approved already-available VM fallback. Neither is currently validated or provisioned.
- Vercel, Neon and Upstash account access, free-plan eligibility, network allowlists, quotas, TLS, secret settings, and external sandbox credentials were not available for this local pass. No real payment/email/storage calls were made.

## Release gate

Before release, configure separate project roots and server-only environment values for UI, Express and FastAPI; configure private media and a compatible queue/worker; run migrations independently of demo seeding; run the full Compose smoke and browser tests on the candidate SHA; verify upload, transcode, protected range playback, expiry replay denial, and backup restore; record the SHA and local demo first. Require a protected manual release approval, smoke the evaluator-accessible endpoints, and keep the previous deployment SHA for rollback. No deployment workflow can be considered complete until the selected worker/storage adapters work in the account without a paid plan.

## Release workflow status

The repository workflow is intended to run on pull requests and pushes to the primary branch; production publication remains a manual, post-recording action. Before enabling a release, verify provider quotas and terms, configure native private object storage, provision an eligible durable worker host, set secrets in the platform, apply migrations, and run a staging smoke test. Vercel Blob cannot be consumed by the existing S3 SigV4 adapter, and an FFmpeg daemon cannot run as a request-bounded function. No credentials, paid resources, or live deployment are part of this local preparation.

## Compatible private media option and staged release preparation

The implementation supports local, S3-compatible, and native Vercel Blob private object-storage adapters. For S3-compatible storage, the Node API signs requests with AWS SigV4 and the FFmpeg worker uses boto3. Configure the same private endpoint, bucket, access key, secret and region for API and worker via `BLOB_S3_*`. The API proxies protected byte ranges and never publishes the bucket URL. Keep the bucket private and require HTTPS outside local development. The local private volume remains the default and test path.

The S3 adapter is tested against a local SigV4 protocol server only. No AWS, Cloudflare R2, MinIO cloud host or other provider has been configured or tested in this project. Endpoint path-style/signature, range, IAM policy, data retention, pricing and quotas must be validated with the selected provider before release.

`worker/worker.py` and the Compose service run the same processing implementation in a persistent container. A hosted deployment therefore needs an already available Docker/Compose VM or a separately validated durable queue worker; request-bounded Vercel Functions are not a worker host. No VM/free tier is assumed available. `.github/workflows/staging.yml` is a manual, secret-gated SSH Compose staging workflow for an existing staging VM; it is preparation only, not tested or run. It requires a reviewed SHA on `main`, a trusted SSH host key, isolated staging secrets, and a Docker Compose v2 host. It does not deploy the production application. Configure HTTPS reverse proxy, restricted ports, persistent encrypted DB/media backups, monitoring and rollback on the host before enabling it.

## Native Vercel Private Blob adapter

The API now has a native `@vercel/blob` adapter selected by `BLOB_PROVIDER=vercel`; the Python FFmpeg worker uses the official `vercel` SDK. Both use private `streamsphere/` object paths and explicit private access. The API rechecks account, subscription, device, content and playback session before `get()`, forwards Range headers through the SDK and returns no-store protected responses. Local filesystem and S3 SigV4 adapters remain available (`BLOB_PROVIDER=local|s3`). See the official [Private Storage guide](https://vercel.com/docs/vercel-blob/private-storage) and [SDK reference](https://vercel.com/docs/vercel-blob/using-blob-sdk).

Use server-only `BLOB_PROVIDER=vercel`, `BLOB_STORE_ID`, and `BLOB_READ_WRITE_TOKEN` for local/standalone API and worker use. Never set browser-visible `NEXT_PUBLIC_*` variables. Vercel-connected API functions can use SDK-managed short-lived OIDC credentials; the Docker worker is outside that request context and needs its own server-side read-write token. Do not configure S3 keys for a Vercel Blob store.

Vercel lists Blob as free on Hobby within included limits (1 GB-month storage, 10 GB data transfer, 10,000 simple and 2,000 advanced operations on its pricing page). Hobby pauses service on limit exhaustion instead of charging overage. Hobby is restricted to eligible personal, non-commercial use; this project's eligibility is not assumed. Private delivery passes through Functions and uses both Blob and Function transfer. Vercel advises against private delivery above 100 MB except at low traffic. No store was created and no credentials/provider calls were made. See [Blob pricing](https://vercel.com/docs/vercel-blob/usage-and-pricing) and [Hobby terms](https://vercel.com/docs/plans/hobby).

The Python SDK lets the existing worker read sources and write renditions/thumbnails without S3 compatibility. It does not make a persistent FFmpeg daemon compatible with request-bounded Vercel Functions. Production still requires a validated durable queue/worker or already-available Docker VM. That runtime, plan eligibility, quota, and provider range delivery remain unverified. Private Blob deletions may take up to 60 seconds to leave its cache; API authorization remains authoritative and protected application responses stay no-store.

For the running local Compose stack, `node scripts/a08-local-e2e.mjs` generates a synthetic clip, uploads it through the API, waits for the real FFmpeg worker, checks thumbnail and protected byte-range playback plus anonymous/cross-account denial, then deletes only its own media and database fixtures. It defaults to local storage. After configuring the private store, `node scripts/a08-local-e2e.mjs vercel` exercises real private Blob upload/download/range/delete and verifies removed keys no longer resolve. It does not verify Stripe or Mailtrap.

Current Stripe/Mailtrap provider readiness and exact credential blockers are recorded in [A08 sandbox readiness](a08-payment-email-readiness.md). Local stub tests must not be reported as live sandbox delivery.
