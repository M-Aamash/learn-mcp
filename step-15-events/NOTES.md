# Step 15 — Events: Notes

**Live `/mcp` URL:** `https://learn-mcp-step-15.aamashkhan118.workers.dev/mcp`

## Status
- **Implementation:** complete (Events model, queue publishing, Durable Object subscriptions, event store with forced RLS, fallback tool).
- **Build/typecheck:** PASS (`npm run build`).
- **Automated tests:** PASS — full suite **17 files, 209/209 tests, 0 failed, 0 skipped** against the Step 15 Neon branch.
- **Deployment:** `learn-mcp-step-15` deployed to `https://learn-mcp-step-15.aamashkhan118.workers.dev` (Version `e31f3157-8eab-4f45-8c8d-df06de55928b`).
- **`/migrate`:** 200 `{"ok":true}`; root 200; OAuth discovery 200; unauthenticated `/mcp` 401.
- **Client verification:** not done in a real Claude/ChatGPT session (official matrix currently lists no Events support in Claude; ChatGPT is webhook-only).
- **Commit/tag/submission:** see the final report.

## Architecture
- **Events model** (`src/events.ts`): `order.created` and `sales.threshold_reached`, each with a unique `evt-<uuid>` ID, the company ID, a timestamp and a small payload (IDs and totals, no personal data).
- **Publishing** (`publishOrderEvents` in `src/index.ts`): after a successful `create_order`, the order event is sent to the `events-15` queue with the step 7 tenant envelope. A monthly threshold event is sent once per month, tracked in the user's `UserState` Durable Object. A queue failure never fails the order.
- **Consumption** (`processEventMessage`): validates the envelope (event and envelope company must agree), then writes through the tenant router (`app.tenant_id` per transaction) into `events` with `ON CONFLICT (org_id, event_id) DO NOTHING`, so a redelivery cannot duplicate an event.
- **Subscriptions and threshold state** live in each user's `UserState` Durable Object (`org:<orgId>:user:<userId>`): `getSubscriptions`/`setSubscriptions`, `getThresholdSent`/`setThresholdSent`.
- **Fallback tool** `list_recent_events` reads recent events for the caller's company (filtered to their subscriptions when they have any), for clients without the Events extension.
- **`subscribe_events`** stores the user's subscription list in their Durable Object.

## MCP Events extension
The MCP Events extension (`io.modelcontextprotocol/events`) is Beta; the installed SDK 2.4.0 does not ship an Events extension module, and the official client matrix lists no Events support in Claude (ChatGPT: webhook only). The server therefore implements the durable event pipeline, subscriptions, dedupe and the polling fallback, and does not advertise an extension capability it cannot serve. `notifications/tasks`-style push is out of scope until clients support it.

## Resources (Step 15 only)
- Neon project `morning-poetry-77865408`, branch `step-15` = `br-young-lake-bdokdfzb` (parent `br-falling-cherry-bdbvspxn` = Step 14), endpoint `ep-nameless-river-bdeecmvu.c-8.us-east-2.aws.neon.tech`.
- KV `learn-mcp-step-15-cache` (`27f160219389440ba992f00dc0dcaa8e`).
- Queues `events-15`, `events-15-dlq`, `order-imports-15`, `order-imports-15-dlq`.
- Workflow `learn-mcp-step-15-sales-report` (`SALES_REPORT_WORKFLOW`), Durable Object `USER_STATE` (`UserState`).
- Worker `learn-mcp-step-15`.
- Secrets (names only, fresh values): `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `DATABASE_URL`, `CONNECTOR_DATABASE_URL`, `ENTERPRISE_DATABASE_URL`, `ENTERPRISE_CONNECTOR_DATABASE_URL`, `MIGRATE_SECRET`.
- No D1: authentication and business data are both on Neon PostgreSQL (Step 14 migration).

## Migration 013 (`db/migrations/013_events.sql`)
Additive: `events` table with PK `(org_id, event_id)`, type CHECK, index, connector grants, forced RLS with the tenant policy. Applied to `neondb` and `dedicated_tenant` on the Step 15 branch and recorded in `_migrations`.

## Tests
- New `test/events.test.ts` (13 tests): unique event IDs, payload privacy, envelope validation, subscription persistence/update, threshold state, duplicate delivery stored once, malformed/mismatched messages dropped, company separation, tool discovery, subscription tool, cross-company visibility, unauthenticated rejection.
- Full suite 209/209 PASS.

## Remaining manual tasks
- Real-client check in Claude/ChatGPT and screenshots (`claude.png`, `chatgpt.png`), with the support status recorded.
- Project defence recording.
- Submission form.
