# Step 20 — Billing and Distribution: Notes

**Live `/mcp` URL:** not deployed yet in this session.

## Status
- **Local implementation:** complete for plans, usage metering, plan check, `get_my_plan`, `upgrade_plan`, the Stripe webhook and `DISTRIBUTION.md`.
- **Build/typecheck:** PASS.
- **Billing tests:** 12/12 PASS (`test/billing.test.ts`); full suite result in the final report.
- **Stripe:** code path present but **not live-tested** - no Stripe test keys in this workspace, so Checkout session creation and a real webhook delivery are NOT VERIFIED. The webhook route and the event logic are tested with a signed local webhook and in-memory fakes.
- **Deployment:** pending approval.
- **Commit/tag/submission:** not done.

## Plans (Neon `plans` table)
| Plan | Monthly limit | Price |
| --- | --- | --- |
| Free | 100 calls | $0 |
| Pro | 2,000 calls | $29.00 |
| Team | 10,000 calls | $99.00 |

## Architecture
- **Usage metering:** a Durable Object named `org:<orgId>` (`UserState.checkAndConsumeUsage`) counts calls per company per calendar month. Its single-threaded execution is what makes concurrent calls unable to pass the limit.
- **Plan check on every call:** `tenantFrom` loads the company's plan and consumes one unit before any tool runs. At the limit the tool returns a clear, recoverable message with the upgrade URL. `get_my_plan` is exempt so the user can always see usage and upgrade.
- **Checkout outside the chat:** `upgrade_plan` is admin/owner only, records the Checkout Session against the company in `checkout_sessions`, and returns the Stripe URL (plus a sealed `requestState`). No widget or tool ever collects card details.
- **Webhook:** `/stripe/webhook` verifies Stripe's HMAC signature with a 5-minute tolerance, processes each event once (`stripe_events`), resolves the company from the stored session (never from metadata), and ignores events older than the applied plan change (`plan_updated_epoch`). Subscription deletion downgrades the company to Free and marks it cancelled.
- **Cancellation in background work:** `assertPlanActive` is available to queue/workflow code so a cancelled company's queued job stops at its next run-time check.
- **Widget:** `PlanUsage` (`ui://widgets/plan-usage.html`) shows plan, period, used/limit bar and a plain upgrade link (no checkout inside).

## Resources (Step 20 only, Free tier)
- Neon project `morning-poetry-77865408`, branch `step-20` = `br-crimson-firefly-bdc0ty6x` (parent `br-red-smoke-bdpeerk8` = Step 19), endpoint `ep-sparkling-block-bdr9zihm.c-8.us-east-2.aws.neon.tech`.
- KV `learn-mcp-step-20-cache` (`0a81b8e322344c70aaea6fcd353d51d2`), staging `643b868192f6428d90ae385341bcf152`, production `011b38413d1b4b6e9a25fe513d7a5344`.
- Queues `order-imports-20*`, `events-20*` (dev/staging/production + DLQs).
- Workflow `learn-mcp-step-20-sales-report*`, DO `USER_STATE`, Worker `learn-mcp-step-20`.
- Migration `015_billing.sql` applied to the Step 20 branch only.

## Secrets (names only)
`BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `DATABASE_URL`, `CONNECTOR_DATABASE_URL`, `ENTERPRISE_DATABASE_URL`, `ENTERPRISE_CONNECTOR_DATABASE_URL`, `MIGRATE_SECRET`, `CONFIRMATION_SECRET`, `STRIPE_SECRET_KEY` (test mode), `STRIPE_WEBHOOK_SECRET`.

## Billing test evidence (`test/billing.test.ts`)
- Non-admin upgrade refused (live HTTP test).
- A webhook session recorded for company A cannot change company B (metadata ignored).
- The same event applied once (duplicate ignored).
- An older event after a newer one is ignored.
- 25 concurrent usage calls with limit 10 → exactly 10 allowed.
- Subscription deletion downgrades + cancels, and `assertPlanActive` stops background work.
- Signature verification accepts genuine and refuses tampered/expired.
- The deployed webhook route accepts a signed event once and rejects a bad signature.

## Known limitations
- Stripe Checkout and real webhook delivery are not live-tested (no Stripe keys); `DISTRIBUTION.md` lists what a submission still needs.
- The upgrade URL page (`/upgrade`) is not implemented - the tool returns the URL and the Stripe session when configured.
- Client screenshots and directory submission are manual.
