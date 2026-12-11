# Step 12 — Queues: Notes

**Live `/mcp` URL:** `https://learn-mcp-step-12.aamashkhan118.workers.dev/mcp`

## Status
- **Local implementation:** complete (`bulk_import_orders`, `get_import_status`, queue consumer, retries + DLQ, idempotent writes, runtime authority re-check).
- **Build/typecheck:** PASS (`npm run build`).
- **Bundle/binding check:** PASS (`wrangler deploy --dry-run`: `USER_STATE`, `CACHE`, `ORDER_IMPORTS`, `DB`, `AI` bindings resolved).
- **Automated tests:** PASS — 11 test files, 95/95 tests (9 new Step 12 import tests + all Step 09/10/11 suites), run against the Step 12 Neon branch.
- **Provisioning:** complete (Step 12 resources only).
- **Migration 010:** applied to Step 12 Neon branch (`neondb` and `dedicated_tenant`).
- **Secrets:** configured (names only): `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `DATABASE_URL`, `CONNECTOR_DATABASE_URL`, `ENTERPRISE_DATABASE_URL`, `ENTERPRISE_CONNECTOR_DATABASE_URL`, `MIGRATE_SECRET` (fresh Step 12 values; no earlier step's secrets reused; values not recorded).
- **Deployment:** PASS on 2026-12-06. Worker `learn-mcp-step-12`, code Version ID `d553a7b5-afd1-4f90-839c-d9dffcac3b3f`, producer + consumer for `order-imports` (verified: queue shows 1 producer / 1 consumer). A later `MIGRATE_SECRET` rotation produced the current active version `d33f1995-aa5f-4ffe-91d3-271d26fff709` (secret-only change, same code). D1 Better Auth migrations applied via deployed `/migrate` (`ok:true`, Better Auth tables created).
- **Live sanity:** unauthenticated `POST /mcp` → 401; `/.well-known/oauth-authorization-server` → 200; `/.well-known/oauth-protected-resource/mcp` → 200; `/` → 200.
- **Manual Claude/ChatGPT verification:** pending (OAuth connect, import → status → failed rows, queue/DLQ dashboard).
- **Commit/tag/push/submit:** NOT done.

## Architecture
- Same stateless MCP handler as Steps 09–11 (`createMcpHandler` + Better Auth `requireMcpAuth`), plus a Worker `queue()` consumer in the same Worker that serves `/mcp`.
- `bulk_import_orders` is the producer: validates the CSV header/size, records the import and validation failures in Neon, splits valid rows into batches of 50 and sends them to `order-imports` wrapped in the step 7 tenant envelope (`orgId`, `userId`, `requestId`), then returns an import ID immediately.
- The consumer processes each message: reads identity **only** from the envelope, re-checks membership/role in D1, then writes through the tenant router (`app.tenant_id` set per transaction, RLS applies).
- `get_import_status` reports progress for the caller's own imports only.

## Message shape
```ts
{ importId, batchIndex, orgId, userId, requestId, rows: [{ rowNumber, raw }] }
```
Rows are untrusted CSV text and are re-validated in the consumer.

## Idempotency (at-least-once delivery)
- `import_rows` has PRIMARY KEY `(org_id, import_id, row_number)`. The consumer claims a row with `INSERT ... ON CONFLICT DO NOTHING RETURNING`; a retried message finds the row already claimed and does nothing.
- Order + item insert and the row status update happen in the same transaction (per-row savepoint), so a crash never leaves a half-written row.
- Tests: same message processed twice, and two concurrent copies of one message, produce exactly one order item and `rows_done = 1`.

## Retries vs. permanent failures
- **Retried** (message `retry()` with 30s delay): transient errors such as lost DB connections, timeouts, unexpected database errors.
- **Acknowledged, recorded as failed rows**: bad CSV values, unknown customer/product, duplicate product on an order, order ID conflicts (`import_rows.reason` explains each).
- **Acknowledged, refused import**: the user was removed or demoted since the import started → `imports.status = 'refused'` with a reason; remaining batches do nothing.
- **Acknowledged, dropped**: malformed envelope (cannot be fixed by retrying).
- After `max_retries = 3`, Cloudflare moves the message to `order-imports-dlq`.

## Queue configuration
- Producer: `ORDER_IMPORTS` → `order-imports`.
- Consumer: `order-imports`, `max_batch_size = 10`, `max_batch_timeout = 5`, `max_retries = 3`, `dead_letter_queue = "order-imports-dlq"`.

## Resources (Step 12 only)
- Neon project `rapid-mud-89302158`; branch `br-gentle-feather-bdt21nm6` (parent `br-cool-surf-bd2xgh2h` = Step 11), endpoint `ep-dark-cloud-bdatp7j1.c-8.us-east-2.aws.neon.tech`.
- D1: `learn-mcp-step-12-auth` (`b81a0e88-49b1-406b-af81-ecfba95097e3`, WEUR).
- KV: `learn-mcp-step-12-cache` (`efc2d424019f4f7483afaae13e809e56`).
- Queues: `order-imports`, `order-imports-dlq`.
- Worker: `learn-mcp-step-12` (not yet deployed).
- No Hyperdrive (account limit); direct Neon connections via secrets, as in Step 11. No earlier step's resources or secrets were reused.

## Migration 010 (`db/migrations/010_imports.sql`)
- Additive only: `imports` and `import_rows` tables, two indexes, grants to `step06_connector`, RLS enabled + forced with tenant policies.
- Applied to `neondb` and `dedicated_tenant` on the Step 12 branch and recorded in `_migrations`. Verified: both tables have `relrowsecurity`/`relforcerowsecurity` true and both policies exist.
- No destructive statements.

## Reporting (structured import results)
- `bulk_import_orders` returns `import_id`, `status`, `rows_total`, `rows_queued`, `rows_failed_validation`, `batches` and a `failures` array of `{ row_number, reason }` for rows rejected immediately (header/size errors are still whole-request errors).
- `get_import_status` returns, per import: `import_id`, `status`, `rows_total`, `rows_done`, `rows_failed`, `finished`, `reason`, `failures` (`row_number`, `order_id`, `reason`) and `failures_truncated`. A single import queried by ID gets its full failure list; the recent-imports listing caps at 20 failures per import.
- Both tools declare an `outputSchema`, so clients receive validated `structuredContent`.
- Failure reasons are stored once per `(org, import, row)` and survive retries: a redelivered message skips rows already claimed, so reasons are neither duplicated nor lost.

## Test evidence (`npx vitest run`)
- 11 files, 95/95 tests passed. New Step 12 tests cover: producer binding, bad header rejection, import record + batch messages, idempotent retry, concurrent duplicates, failed rows with reasons, status visibility per caller, foreign-org envelope writes nothing, removed-user refusal mid-import, malformed message dropped.
- Note: the test database is the Step 12 Neon branch configured in `.dev.vars` (gitignored); no real customer data is used.

## Future: file uploads
The CSV currently travels inside the tool call, so it passes through the model context and is capped at 500 rows / 200KB. When clients support MCP File Uploads, `bulk_import_orders` would instead return a pre-signed upload target (for example Cloudflare R2 under an `org:<orgId>:` key), the client would upload the CSV directly, and the tool would enqueue a reference to the uploaded object instead of the rows.

## Remaining manual tasks
- Approve deployment, then `npm run deploy`, run D1 `/migrate`, and verify in Claude/ChatGPT: start an import, follow `get_import_status` until finished, inspect failed rows, and view `order-imports` / `order-imports-dlq` in the Cloudflare dashboard.
- Screenshots `claude.png` / `chatgpt.png` and the `step-12-done` tag are learner-side tasks.
