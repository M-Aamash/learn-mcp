# Step 17 Handoff (from Step 16)

Official Step 17 README exists at `step-17-testing-and-observability/README.md` (“Testing, Evals and Observability”). Its required starting point is **Step 16**: copy Step 16 into `step-17-testing-and-observability/`, rename the Worker to `learn-mcp-step-17`, create its own Neon branch from Step 16's, and give it its own KV/queues/secrets. Do not begin Step 17 in this task.

## Step 16 implementation summary
- Hardened multi-tenant MCP server built on Steps 01–15 with auth on Neon PostgreSQL (Better Auth via Kysely PostgresDialect over the Neon HTTP driver), business data through transaction-scoped `forTenant` with forced RLS.
- Sealed HMAC confirmations for destructive tools (`src/confirmation.ts`), audit log (`audit_log`, `src/audit.ts`), `mcp:read` / `mcp:write` scope enforcement, Task/Event layers, widgets.

## Deployed endpoint
- `https://learn-mcp-step-16.aamashkhan118.workers.dev` (`/mcp`)
- Worker `learn-mcp-step-16`, Version `bb2104e1-c7ab-4178-9ca3-bb1f7bc2c2d0`

## Existing resources and bindings
- KV `learn-mcp-step-16-cache` (`e1081e92c9b24829affa9d8b1693c5cc`) → `CACHE`
- Queues `order-imports-16`(+dlq) → `ORDER_IMPORTS`; `events-16`(+dlq) → `EVENTS_QUEUE`
- Workflow `learn-mcp-step-16-sales-report` → `SALES_REPORT_WORKFLOW`
- Durable Object `UserState` → `USER_STATE`
- Worker `learn-mcp-step-16`
- No D1 (auth and business data are on Neon)

## Neon branch and migration state
- Project `morning-poetry-77865408`, branch `step-16` = `br-snowy-flower-bdzygi0i` (parent = Step 15 `br-young-lake-bdokdfzb`), region aws-us-east-2.
- Databases `neondb` and `dedicated_tenant`; migrations 001–014 applied and recorded; `audit_log` and `events` have forced RLS. Connector role `step06_connector` (no BYPASSRLS, no CREATE, DML only).

## Environment/configuration notes (no secrets)
- Required secret names: `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `DATABASE_URL`, `CONNECTOR_DATABASE_URL`, `ENTERPRISE_DATABASE_URL`, `ENTERPRISE_CONNECTOR_DATABASE_URL`, `MIGRATE_SECRET`, `CONFIRMATION_SECRET`.
- Local values live only in the gitignored `.dev.vars`.
- KV/queue IDs are in `wrangler.toml`.

## Security architecture and authentication model
- OAuth via Better Auth MCP plugin; every request needs a token issued for this `/mcp` (issuer/audience/expiry checked by `requireMcpAuth`).
- Company comes only from the verified token; membership re-checked per request.
- Business tables: forced RLS on `app.tenant_id` set per transaction.
- Write tools require `mcp:write`; destructive tools need a sealed confirmation bound to company/user/tool/args/expiry.

## Known limitations
- **Audit logging is PARTIAL**: only `create_order`, `clear_draft`, `remove_member` successes plus refused confirmations are logged; the generic all-tool post-handler wrapper failed to persist in the request path and was reverted.
- Real Claude/ChatGPT client checks, elicitation UX and screenshots are not done.
- Step 15's `wrangler.toml` still binds Step 14's KV namespace (`6631453966…`); recorded as an existing finding, not fixed.

## Unresolved manual verification
- Connect Claude and ChatGPT to the deployed endpoint, test read/write scope behavior and destructive confirmation via elicitation, capture `claude.png` / `chatgpt.png`.

## Files/components Step 17 should inspect
- `src/index.ts` (tools, scopes, confirmation gates), `src/auth.ts`, `src/auth-db.ts`, `src/tenant-db.ts`, `src/confirmation.ts`, `src/audit.ts`, `src/task-store.ts`, `src/report-workflow.ts`, `src/events.ts`, `SECURITY.md`, `NOTES.md`, `test/security.test.ts`, `vitest.config.ts`, `wrangler.toml`.

## Instruction
Preserve Steps 08–16 and their resources. Do not modify, delete or reuse them. Step 17 gets its own isolated resources.
