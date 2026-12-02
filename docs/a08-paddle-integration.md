# Paddle Sandbox integration

Paddle is an optional Stripe-equivalent payment adapter. It is configured only for `sandbox-api.paddle.com`; live-mode credentials and endpoints are intentionally unsupported by this adapter. Stripe routes and adapter remain available when Paddle is not configured.

## Configuration

Set `PADDLE_ENVIRONMENT=sandbox`, `PADDLE_API_KEY`, `PADDLE_PRODUCT_ID`, `PADDLE_PRICE_ID`, `PADDLE_CLIENT_SIDE_TOKEN`, `PADDLE_WEBHOOK_SECRET`, and (when registered) `PADDLE_WEBHOOK_URL` / `PADDLE_NOTIFICATION_SETTING_ID` in ignored `.env`. Never commit the API key or notification endpoint secret. The API exposes the sandbox client token only to an authenticated caller; it never returns the API key or webhook secret. The checkout amount and recurring price come from the server-configured Paddle price, not browser input.

`node scripts/paddle-sandbox-setup.mjs` idempotently discovers/reuses the named product and monthly USD sandbox price, and stores returned credentials locally. Notification creation requires a reachable HTTPS webhook URL. Paddle webhooks must be verified against exact raw request bytes and a timestamp within five minutes. Event IDs are unique per provider and applied transactionally with entitlement/session changes.

Paddle does not accept an arbitrary idempotency key on transaction creation. StreamSphere persists `(account, Idempotency-Key)` locally, places its checkout request UUID in server-created `custom_data`, reuses known transactions, and reconciles ambiguous timeouts before any retry. A known provider rejection can be retried by the same key; an ambiguous pending request is never blindly duplicated.

## Local test boundaries

`node --test api/test/integrations.test.js api/test/http.test.js` covers raw-body signature validation, timestamp expiry, and unsigned webhook rejection. These are local contract tests, not a provider webhook delivery or completed payment. The Paddle.js completion event only starts a server-side entitlement refresh; it does not itself grant access.

Use Paddle's official sandbox payment details only. A completed UI checkout is verified only when the signed provider webhook updates the account subscription and a fresh `/me` request confirms active entitlement. Keep temporary webhook tunnels restricted to the webhook bridge and stop them after the sandbox exercise. The API price provisioned for this demo is a $1.00 USD monthly sandbox test value; sandbox transactions do not charge real money.

## Verified Sandbox run — 2026-12-02

- Authenticated request to `sandbox-api.paddle.com` returned HTTP 200. The existing active product `pro_01m8vpg9j3f3adckk6gks8dsmj` and monthly USD 100-cent price `pri_01m8vpggcw7k6k46wydz91vekb` were reused. A sandbox client token was verified and the local app never logged it.
- The setup call initially exposed a missing default payment URL. Configured the Sandbox account checkout URL and a notification destination (`ntfset_01m8vqxj5y2vfea9y2x1dcwvp5`) using the supported API. The webhook goes through a temporary HTTPS tunnel to a loopback bridge that only exposes the checkout page and signed Paddle webhook route.
- A real Paddle.js checkout was completed in Sandbox with the official test card. Provider transaction `txn_01m8vsp093gwb1449km90nmt91` returned status `completed`; provider subscription `sub_01m8vsp8t3cb3zm1jf0ze2bjfj` returned `canceled` after application cancellation. No live payment occurred.
- Paddle notification API returned HTTP 200 and listed five lifecycle notifications for the transaction/subscription. All five were `delivered`, each after one attempt, and each delivery log showed application response HTTP 200. The app granted active entitlement, allowed playback (`POST /playback/:content` HTTP 201), then cancellation returned HTTP 200, disabled entitlement, and rejected playback with HTTP 403.
- Paddle replay API returned HTTP 202 for an already-delivered `subscription.activated` event and reused its event ID. The replay reached the webhook route with HTTP 200; the previously canceled account remained canceled with entitlement disabled, verifying duplicate-event idempotency against an actual provider replay.
- The first browser attempt found Paddle's unsupported `cancelUrl` checkout setting (`validation.no_validation_set`, source `/data/settings/cancel_url`); removed that property. A later cancellation state mapping bug (`subscription.updated` with status `canceled` recorded locally as `expired`) was corrected; the final Sandbox run confirmed provider and local state `canceled`.
- Latest targeted checks: Paddle/HTTP API regression suite 15/15 passed; UI ESLint passed; Next.js production build passed; OpenAPI/Postman parity 42/42 routes and 69 Postman requests, zero undocumented routes; `git diff --check` passed. The six local Compose services were healthy after the affected API/UI rebuilds; database and media volumes were retained.

Paddle's product, price, checkout URL and notification destination are Sandbox-only. Paddle remains a proposed Stripe-equivalent provider, pending company/evaluator approval; this does not resolve Stripe's reported India onboarding restriction. A08 stays **PARTIAL** until that substitution is approved. Existing Vercel Private Blob/Python FFmpeg protected delivery evidence and user-confirmed three-message Mailtrap receipt remain unchanged. The exposed Blob token rotation is deferred by user decision and remains a security risk.

## Security / known limitations

- Local playback authorization rechecks current entitlement for each protected request; webhook revocation deletes the account's playback sessions.
- Notification setting/webhook delivery needs a reachable HTTPS callback; local-only `localhost` cannot receive provider events.
- Sandbox checkout and signed provider lifecycle events still require a live end-to-end run before A08 can be called fully verified.
- Existing Vercel Private Blob + Python FFmpeg, protected range playback and deletion are evidenced separately in the A08 readiness record. Mailtrap inbox receipt (three messages including cancellation) was user-confirmed. Stripe is blocked by the reported India onboarding restriction.
- Rotation of the previously exposed Blob token was deferred by the user; this remains an explicitly accepted credential-rotation risk, not a completed security action.
