# Deployment preparation and compatibility

## Approved plan (not deployed)

The approved plan remains Vercel Hobby for Next.js/API/FastAPI, Neon Free PostgreSQL, Upstash Free Redis, Vercel Private Blob, Stripe test mode, and Mailtrap Free. No resources were provisioned and no plan/eligibility/quota was verified. Do not deploy until the local demo is recorded and account eligibility is confirmed.

Local Compose is the complete reproducible stack: UI, Express API, PostgreSQL, Redis, Python recommendations and the bounded FFmpeg worker. The API and analytics folders include Vercel function entry/configuration templates. `worker/Dockerfile` is the portable worker image.

## Verified compatibility boundary

- `api/src/storage.js` implements authenticated AWS Signature V4 S3-compatible object requests, private byte-range proxying and bounded retries. Its request signature, payload hash, transient retry and range behavior pass a local protocol test server.
- This adapter is **not compatible with Vercel Blob**: Blob's token-based API is not an S3 endpoint. Do not set Vercel Blob credentials in `BLOB_S3_*`. A native private Blob adapter and worker upload/download adaptation remain required before that approved storage target can be used.
- The FFmpeg worker is a continuously running Docker process. Vercel Functions are request-bounded and do not run this worker loop; production requires a durable queue subscriber/on-demand worker proven on the account, or the approved already-available VM fallback. Neither is currently validated or provisioned.
- Vercel, Neon and Upstash account access, free-plan eligibility, network allowlists, quotas, TLS, secret settings, and external sandbox credentials were not available for this local pass. No real payment/email/storage calls were made.

## Release gate

Before release, configure separate project roots and server-only environment values for UI, Express and FastAPI; configure private media and a compatible queue/worker; run migrations independently of demo seeding; run the full Compose smoke and browser tests on the candidate SHA; verify upload, transcode, protected range playback, expiry replay denial, and backup restore; record the SHA and local demo first. Require a protected manual release approval, smoke the evaluator-accessible endpoints, and keep the previous deployment SHA for rollback. No deployment workflow can be considered complete until the selected worker/storage adapters work in the account without a paid plan.

## Release workflow status

The repository workflow is intended to run on pull requests and pushes to the primary branch; production publication remains a manual, post-recording action. Before enabling a release, verify provider quotas and terms, configure native private object storage, provision an eligible durable worker host, set secrets in the platform, apply migrations, and run a staging smoke test. Vercel Blob cannot be consumed by the existing S3 SigV4 adapter, and an FFmpeg daemon cannot run as a request-bounded function. No credentials, paid resources, or live deployment are part of this local preparation.

## Compatible private media option and staged release preparation

The implementation now has one private object-storage contract used from both runtimes: the Node API adapter signs authenticated S3-compatible requests with AWS SigV4; the FFmpeg worker uses its matching boto3 client. Configure the same private endpoint, bucket, access key, secret and region for API and worker via `BLOB_S3_*`. The API proxies protected byte ranges and never publishes the bucket URL. Keep the bucket private and require HTTPS outside local development. The local private volume remains the default and test path.

The adapter is tested against a local SigV4 protocol server only. No AWS, Cloudflare R2, MinIO cloud host or other provider has been configured or tested in this project. Endpoint path-style/signature, range, IAM policy, data retention, pricing and quotas must be validated with the selected provider before release. Vercel Blob remains incompatible with this adapter.

`worker/worker.py` and the Compose service run the same processing implementation in a persistent container. A hosted deployment therefore needs an already available Docker/Compose VM or a separately validated durable queue worker; request-bounded Vercel Functions are not a worker host. No VM/free tier is assumed available. `.github/workflows/staging.yml` is a manual, secret-gated SSH Compose staging workflow for an existing staging VM; it is preparation only, not tested or run. It requires a reviewed SHA on `main`, a trusted SSH host key, isolated staging secrets, and a Docker Compose v2 host. It does not deploy the production application. Configure HTTPS reverse proxy, restricted ports, persistent encrypted DB/media backups, monitoring and rollback on the host before enabling it.
