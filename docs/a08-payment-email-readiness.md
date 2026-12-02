# A08 Stripe and email sandbox status

Checked for the A08 closeout from commit `d4886b4` (2026-12-02).

## Stripe

- Stripe CLI 1.55.15 is installed. The local app environment has no `STRIPE_SECRET_KEY`, `STRIPE_TEST_PRICE_ID`, or `PAYMENT_WEBHOOK_SECRET`.
- A global Stripe CLI credential field exists, but its key type could not be identified as test mode. It was not used. No Stripe API request, product/price creation, checkout session, payment, listener, or webhook event was executed.
- Existing `api/test/integrations.test.js` exercises checkout authentication/idempotency, bounded retries, and webhook signature/tamper handling with local fetch stubs. These tests do not prove provider integration.
- To unblock live test-mode checks, configure an `sk_test_...` secret in the ignored local `.env` (never send it in chat). The team can then create a test product/price, obtain a listener signing secret, and verify checkout and duplicate-event behavior without a real payment.

## Mailtrap

- No Mailtrap token or inbox ID is configured in project or process environment. No Mailtrap account credential was available through a connected tool or local CLI.
- Existing email adapter tests simulate authenticated delivery, timeout/retry, and terminal failure with a local fetch stub; no message was sent to Mailtrap.
- To unblock delivery verification, configure `MAILTRAP_TOKEN` and `MAILTRAP_INBOX_ID` from the free sandbox in ignored local `.env` (never send them in chat).

## Preserved integration evidence

The existing private Vercel Blob store in `bom1` and the Python FFmpeg worker already passed a real-provider upload, transcode, thumbnail, protected range, access-denial, and deletion exercise. This Stripe/Mailtrap check did not repeat or alter that integration or its credentials.

No payment was created, no paid plan was activated, and no application was deployed.

## A08 Mailtrap and credential closeout — 2026-12-02

- Actual application workflow: synthetic account registration returned HTTP 201; authenticated subscription cancellation returned HTTP 200 and invoked the configured email adapter. The adapter posted to Mailtrap Sandbox from the running API and received HTTP 200 with one provider message ID. Recent API logs contained no `sandbox_email_failed` event. This proves provider acceptance into the sandbox, not independent inbox readback.
- Readback limitation: inbox/account listing attempts with the configured token returned HTTP 401. The token supports sandbox sending but lacks the management/read permission needed to confirm message content in inbox 5068208. A Mailtrap UI check or read-scoped account API token is still required for receipt confirmation. No secret was printed.
- Security: rotated the PostgreSQL role password and the synthetic demo-account password in ignored local `.env`; PostgreSQL role updated in place, existing DB/media volumes preserved, and only DB/API/worker containers were recreated. API and DB returned healthy; all six Compose services now report healthy. The API entrypoint reseeded demo hashes using the new configured demo password. `.env`, `.env.local`, and `.env.production` are ignored by Git; secrets were not staged.
- Blob incident remains open: Vercel CLI `storage update` returned `no_changes_requested` for the existing token and did not rotate it. The exposed token has not been revoked. Dashboard revocation/regeneration is required; then update ignored `.env` and recreate only API/worker. Browser access is unavailable in this environment. Existing Blob/FFmpeg provider evidence was not repeated.
- Stripe remains blocked: no test-mode app key or webhook secret configured. Per the reported India invitation-only onboarding restriction, no account/payment resource was created and no real payment was attempted. Contract tests are not live provider evidence.
- No deployment, push, billing, or data-volume reset. Evidence source for this closeout is the actual API cancellation response, Mailtrap Sandbox send response metadata (status and message-ID count only), API log event query, Git ignore check, and Compose health output.

## Mailtrap inbox readback confirmation — 2026-12-02

The user manually confirmed three messages in sandbox inbox 5068208, including the application-generated subscription cancellation email. Sandbox usage was reported as 3/50. This independently confirms receipt and supersedes the earlier API readback limitation for delivery evidence. The Mailtrap management API still was not independently read back with the send-scoped token. Stripe India onboarding remains blocked as reported; Blob token rotation is deferred by user decision and is not represented as complete.
