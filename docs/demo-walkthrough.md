# Local evaluator walkthrough

1. Start the isolated Compose stack using the exact setup commands in README.md and wait for UI, API, PostgreSQL, Redis, analytics, and worker readiness.
2. Sign in with the synthetic demo account listed in the private local setup notes; never reuse a real mailbox or password.
3. As a viewer, search and filter the catalog, open a title, play a processed sample, seek, pause, reload, and verify saved progress and watch history. Create a playlist and add/remove a title.
4. Open Account to inspect entitlement, exercise the local renewal flow with a stable idempotency key, and view/revoke another device. Stripe Checkout is only available when sandbox variables are configured.
5. As editor, create a draft, change metadata, upload a small original/licensed clip, observe progress and job state, then publish after processing.
6. As operations, inspect attempts and retry a terminal failure. As support, search/paginate synthetic accounts and expire/restore an entitlement. As admin, verify role changes and self-role protection.
7. Verify the already-issued media URL is denied after entitlement expiry. Restore entitlement and create a fresh session.
8. Use the scripts and docs in docs/operations.md and docs/incidents.md for backup/restore and fault exercises.

Capture only genuine browser screenshots and actual command output. Demo passwords stay in local environment files and are not committed.
