# Step 14 â€” Tasks: Notes

**Live `/mcp` URL:** `https://learn-mcp-step-14.aamashkhan118.workers.dev/mcp`

## Spike status (local only)
- Copied Step 13 into this folder per the official procedure; Worker renamed `learn-mcp-step-14`.
- Implemented a local protocol spike in `src/tasks-spike.ts` with tests in `test/tasks-spike.test.ts`.
- Build: PASS. Spike tests: 14/14 PASS.
- No resources provisioned, no migrations, no deploy, no secrets.

## SDK 2.4.0 findings (`@modelcontextprotocol/server` 2.4.0)
1. **`registerTool` cannot return `CreateTaskResult`.** The tool callback type is `CallToolResult | InputRequiredResult` (`ToolCallback`, `AnyToolHandler`, `ToolExecutor` in the SDK types). There is no task variant.
2. **Task methods are deliberately outside the typed runtime surface.** The SDK says the task wire types stay importable but `request()`, `setRequestHandler()` and `ctx.mcpReq.send()` do not offer them (TaskRequestMethod list is 2025-11-25 vocabulary, and `tasks/update` is not even in that list).
3. **The wire schemas exist**: `CreateTaskResultSchema`, `TaskSchema`, `GetTaskRequestSchema`, `GetTaskResultSchema`, `CancelTaskRequestSchema`, `CancelTaskResultSchema`, `TaskStatusSchema` are importable.
4. **`McpServer` exposes `readonly server: Server`** (the underlying `Server extends Protocol<ServerContext>`). Custom methods can therefore be registered with `mcpServer.server.setRequestHandler(method, { params, result }, handler)`; the spike does exactly that for `tasks/get`, `tasks/update`, `tasks/cancel`.
5. **No public hook for replacing a `tools/call` result with `CreateTaskResult`.** McpServer registers its own tools/call handler on the inner Server; `_wrapHandler` (the protected hook that wraps every handler) is not part of McpServer's public type surface and cannot be overridden from a McpServer subclass. Options are: patch the inner Server instance (unsupported), wrap the HTTP response, or upgrade to a package/SDK with a Tasks receiver.
6. **Capabilities**: SDK `ServerCapabilitiesSchema` models the 2025-11-25 `tasks` capability but has no `extensions` field, so the 2026-07-28 extension declaration (`extensions: { "io.modelcontextprotocol/tasks": {} }`) cannot be advertised through `registerCapabilities` without a raw/unsupported path.

## Official `@modelcontextprotocol/ext-tasks` package (metadata only, not installed)
- Latest: **0.2.3**; peer dependency `@modelcontextprotocol/client ^2.2.0` (installed: 2.4.0, satisfies); dependency `zod ^4.5.4` (installed: 4.6.7, satisfies); no `engines` restriction.
- Exports: `/core`, `/core/v1`, `/core/v2`, `/client`, `/receiver` (no root export).
- The ext-tasks repo describes `/receiver` as â€œ2025-11-25 Tasks receiver supportâ€; the current spec is 2026-07-28, so receiver/version compatibility must be verified before relying on it.

## Protocol behavior implemented in the spike (2026-07-28 spec)
- `CreateTaskResult`: `{ resultType: "task", taskId, status, statusMessage?, createdAt, lastUpdatedAt, ttlMs, pollIntervalMs? }`.
- `tasks/get`: `{ resultType: "complete", ...DetailedTask }`; `completed` carries `result`, `failed` carries `error`, `input_required` carries `inputRequests`.
- `tasks/update`: params `{ taskId, inputResponses }`; returns an **empty** ack `{ resultType: "complete" }`; unknown/already-answered keys are ignored; partial answers keep `input_required`; duplicates are ignored.
- `tasks/cancel`: params `{ taskId }`; empty ack; cooperative (status may stay `working` until the Workflow terminates).
- Unknown and foreign task IDs both return `-32602` â€œFailed to retrieve task: Task not foundâ€ (no existence leak).
- No `tasks/result` or `tasks/list` (the spec has neither).
- Over Streamable HTTP, `Mcp-Name` must be the task ID for task methods.

## Recommended implementation approach
1. Use `mcpServer.server.setRequestHandler` for `tasks/get`, `tasks/update`, `tasks/cancel` (works with SDK 2.4.0).
2. For task creation, either wrap the Streamable HTTP response for `tools/call` of `start_sales_report` (replace the result with `CreateTaskResult` when the client declared Tasks), or add the official ext-tasks receiver / a newer SDK (needs package-install approval and a compatibility check with 2026-07-28).
3. Back the task store with the Step 13 `reports` table + Workflow instance: `taskId = report_id`; status mapped from the Workflow instance and report row.
4. Ownership: authenticate every task request, resolve `orgId` from the verified token, then look up `(org_id, taskId)`; no task ID is trusted on its own.
5. `input_required`: the Workflow waits on `step.waitForEvent`; `tasks/update` validates `inputResponses`, re-checks the user's membership, and forwards the answer to the instance; removed users cancel the run.

## HTTP response-wrapper prototype (local only)
- `src/task-response.ts` wraps the Streamable HTTP response for exactly one case: a successful `tools/call` of `start_sales_report` from a client that declared `io.modelcontextprotocol/tasks` in its per-request capabilities.
- The request body is inspected on a `clone()`, so the MCP handler still receives the untouched request.
- JSON and SSE bodies are rewritten; only the `result` object changes to `{ resultType: "task", taskId: report_id, status: "working", statusMessage, createdAt, lastUpdatedAt, ttlMs, pollIntervalMs }`. Framing, headers and status are preserved. Everything else (other tools, errors, notifications, OAuth routes, streaming responses) passes through unchanged.
- The prototype store is in-memory (`prototypeTaskStore`) and shared with the spike `tasks/get|update|cancel` handlers; it is NOT durable and must be replaced by the `reports` table + Workflow instance.
- Verified over HTTP: `Mcp-Name` is enforced by the transport for task methods (without it: `-32020` â€œthe required Mcp-Name header is absentâ€); `tasks/get` without the Tasks capability returns `-32021`; unknown task IDs return `-32602`.
- Wrapper tests: `test/task-response.test.ts` (18 tests, including Tasks-capable vs fallback, malformed JSON, tool errors, SSE framing, unrelated tools and concurrent requests).

## Durable Tasks layer (local only, `src/task-store.ts`)
- **Task record:** the Neon `reports` row is the durable task; `taskId = report_id = rep-<uuid>` (122 random bits) and the Workflow instance ID is the same value. No in-memory state in this layer.
- **Creation order:** INSERT the report row (`preparing`) â†’ `workflow.create({ id })` â†’ mark `running` â†’ only then return the handle. On failure the row is marked `failed` and no handle is returned.
- **Duplicate/concurrent creation:** the PK `(org_id, report_id)` admits one row; an existing ID returns the existing task to its owner. If `create()` reports a duplicate, the instance is looked up instead of created again, so recovery never makes a second instance.
- **Ownership:** every get/update/cancel query is scoped by `org_id` (RLS also enforces it) and requires `reports.user_id = caller.userId`; foreign, other-starter and unknown IDs all return `-32602` â€œFailed to retrieve task: Task not foundâ€.
- **Status mapping:** running/awaiting approval â†’ `working`; `input_required` â†’ `input_required` with `inputRequests`; published/refused/expired â†’ `completed` (the last two with an `isError` tool result); failed â†’ `failed`; cancelled/terminated â†’ `cancelled`.
- **`tasks/update`:** only the task starter, membership re-checked; the answer is persisted before `sendEvent`; if `sendEvent` fails the `input_request` stays outstanding so a retry can deliver it; on success the request is cleared. Unknown/duplicate/partial keys are ignored.
- **Membership removal:** the task is terminated and marked `cancelled` with a reason, and no event is forwarded.
- **`tasks/cancel`:** terminates the instance, then guarded status update; a failed termination with the instance still present is reported as `-32603` rather than falsely claiming cancellation.
- **Recovery:** a `preparing` row with an existing instance is marked `running`; one whose instance is gone is marked `failed`; finished rows are returned unchanged.

## Migration 012 (`db/migrations/012_tasks.sql`)
Additive columns (`task_created_at`, `task_updated_at`, `task_ttl_ms`, `task_poll_interval_ms`, `input_request`, `input_response`, `cancelled_at`, `cancel_reason`) and an extended status CHECK (`preparing`, `input_required`, `cancelled`). The original Step 13 constraint definition is recorded verbatim in the file for rollback. **Not applied.**

## Testing evidence (Step 14)
- `npm run build`: PASS.
- `npx vitest run test/task-store.test.ts test/task-response.test.ts test/tasks-spike.test.ts`: **52/52 PASS** (20 durable layer, 18 wrapper, 14 protocol spike).
- Fake-based only: no Neon or Workflow was contacted.

## Audit fixes (Step 14 durable layer)
1. **Authorization split:** `tasks/get` and `tasks/cancel` are company-scoped (`assertTaskCompany`); `tasks/update` additionally requires the original starter (`assertTaskStarter`).
2. **Duplicate events:** the input claim now requires `input_response IS NULL`; a persisted-but-unconfirmed response is resent with a stable `eventId` (`<taskId>:<key>`) so the Workflow consumer can deduplicate; the request is cleared only after a successful `sendEvent`. Approval/publication behavior is unchanged (the publish update is already guarded).
3. **Cancellation recovery:** the cancel path reads the instance status first and skips `terminate()` when it is already `terminated`/`complete`/`errored`; `tasks/get` and `recoverTask` reconcile non-terminal rows when the instance is terminated (mark `cancelled`) or gone past the TTL (mark `expired`), so a failed Neon update can be repaired on retry.

## Item 4 completed: TaskStatus widget
- New MCP App at `widgets/task-status/` (React, same architecture as the other widgets), registered as `ui://widget/task-status.html` and built by `scripts/build-widgets.mjs`.
- Linked to `get_report_status`, now registered with `registerAppTool` and `_meta.ui.resourceUri = "ui://widget/task-status.html"` (the existing MCP Apps pattern). Its other behavior is unchanged.
- `get_report_status` now also returns a sanitized `input_request` (`key`, `method`, `message`) so the widget can show an outstanding elicitation.
- The widget shows the five task states (working, input_required, completed, failed, cancelled), the current step and Workflow status, a stage progress list, the confirmation message, the published report summary (totals, by month, top products/customers) and the failure/cancellation reason.
- Light/dark come from the shared `styles.css` CSS variables; the layout is responsive and uses semantic headings, `role="status"`, `role="alert"`, `aria-label` and `aria-current`.
- Tests: widget bundle builds, resource URI + MCP Apps MIME type (`text/html;profile=mcp-app`), tool linkage, size limit and the five state mappings. The DB-backed widget data tests still need a Neon database.

## Item 3 completed: runtime authorization and removed-user cancellation
- After the range confirmation, the Workflow re-checks the starter in D1 via `starterMembership`, which returns `member`, `removed` or `unknown` (`membershipState`). A lookup error is `unknown` and **never** counts as membership.
- `member` â†’ the report continues. `removed` â†’ `reports.status='cancelled'` with â€œThe user who started this report is no longer a member of this company.â€ and the run ends without reading pages. `unknown` â†’ `failed` with a clear reason and the run ends.
- `tasks/update` keeps the same-company + original-starter checks; if the D1 membership lookup throws, it returns `-32603` and does not forward the answer to the Workflow.
- Cancellation recovery and the manager approval/publish flow are unchanged.
- Tests: membership `member`/`removed`/`unknown`, and the update lookup failure path (no event sent).

## Item 2 completed: multi-year reports + input_required confirmation
- `start_sales_report` takes optional `end_year`; a single `year` keeps the old behavior (same date window and flow). `resolveReportRange` validates the span and computes `[from, to)`, months and years.
- A span over 12 months pauses the Workflow:
  1. `request-range-confirmation` sets `reports.status='input_required'` and a unique outstanding request `{ key: "confirm-range", method: "elicitation/create", params: { mode: "form", message: "<months> months", requestedSchema: { confirm: boolean } } }`.
  2. `step.waitForEvent("wait-for-range-confirmation-<attempt>", { type: "report-input", timeout: "24 hours" })`.
  3. `decideInputEvent` accepts only the event whose `key` matches the outstanding request. A stale/duplicate key is ignored and the run waits again (bounded attempts).
  4. Accept â†’ re-check the starter in D1 â†’ clear the request â†’ continue pages. Decline â†’ `refused` with reason. Timeout â†’ `expired`. Starter removed â†’ `cancelled` with reason.
- Exactly 12 months needs no confirmation; 13+ does.
- `tasks/get` exposes the request through the existing `inputRequests` mapping; `tasks/update` delivers it through `durableTasksUpdate` (stable `eventId`).
- The manager approval flow is unchanged.
- Migration 012 now also adds `range_end_year integer` (still **not applied**).

## Item 1 completed: durable handlers wired into the server
- `src/index.ts` no longer uses `registerTasksSpike`/`prototypeTaskStore`; `createServer` calls `registerDurableTasks` from `src/task-store.ts`.
- `registerDurableTasks` registers only `tasks/get`, `tasks/update` and `tasks/cancel` on `server.server` (no `tasks/list`, no `tasks/result`).
- Tenant resolution follows the tools: `tenantFrom(undefined)` reads the verified token (set around `handler.fetch`), and every DB operation runs inside `forTenant({ orgId })` so `app.tenant_id` and Neon RLS apply.
- Membership uses the existing D1 `member` check; the Workflow binding is `SALES_REPORT_WORKFLOW`.
- The HTTP response wrapper and Tasks capability checks are unchanged.
- Tests: `test/tasks-server.test.ts` (adapter: tenant scope, capability, foreign company, starter/membership, cancel; HTTP: `-32021`, no `tasks/list`/`tasks/result`), plus the existing durable/wrapper/spike suites.
- Local run: **69 passed, 2 skipped** (the two ID-lookup HTTP checks are skipped only when no `DATABASE_URL` is configured); build PASS.

## Remaining live verification (not done)
- Apply migration 012 on a Step 14 Neon branch and verify RLS with a real connector.
- Real Workflow create/get/sendEvent/terminate against the deployed Worker.
- Real Claude/ChatGPT Tasks negotiation (official matrix still lists no client), or raw JSON-RPC/Inspector.
- End-to-end `input_required` confirmation for a multi-year report.

## Client support status (from the official matrix, checked 2026-12-06)
- **Claude**: the Step 14 README says Tasks became GA in Claude/Claude Code on 2026-11-24 (Pro/Max/Ultra; rolling out to Team/Enterprise), but the community-maintained matrix currently lists no Tasks support for any client.
- **ChatGPT**: not listed as supporting Tasks. The fallback tools (`start_sales_report`, `get_report_status`, `approve_report`) remain the supported path.
- **MCP Inspector**: no Tasks support listed; raw JSON-RPC is the reliable local test path.

## Local tooling note
No `npm install` was run for this spike. A temporary `node_modules` junction to Step 13's installed modules was used only to run the build and the spike tests, then removed. Step 13's files were not modified.

## Remaining blockers / uncertainties
- D1 is at the account limit (10/10): provisioning Step 14 needs a Paid upgrade, a limit increase, or explicit approval to retire/reuse an existing database.
- Whether to adopt `@modelcontextprotocol/ext-tasks` (needs install approval) and whether its receiver supports the 2026-07-28 spec.
- The exact seam for returning `CreateTaskResult` from `tools/call` (response wrapper vs SDK upgrade vs unsupported patch).
- Real Claude/ChatGPT Tasks support must be verified in the clients.

## Progress report (master execution)
- **Resources created (free):** KV `learn-mcp-step-14-cache` (`663145396615437dbc14f790b774ef73`), queues `order-imports-14` and `order-imports-14-dlq`, and a separate Neon Free project `learn-mcp-step-14` (`morning-poetry-77865408`, branch `main` = `br-falling-cherry-bdbvspxn`, region aws-us-east-2). No D1 yet.
- **Blockers:** Cloudflare D1 10/10 (free limit; increase request form https://forms.gle/eX6pXvit1wBv77Yw5 is account-owner action). The Neon branch limit was resolved with the approved separate Free project.
- **Migration 012:** authored, NOT applied.
- **Deployment:** not deployed; no Worker resources exist for Step 14 yet.
- **Local status (re-verified 2026-12-08):** build PASS; **full suite PASS - 16 files, 196/196 tests, 0 skipped** against the Step 14 Neon project (migrations 001-012 applied to `neondb` and `dedicated_tenant`; connector role least-privilege with fail-closed RLS verified).
- **Official audit:** durable tasks, task lifecycle, ownership, multi-year confirmation, elicitation, waitForEvent, runtime membership, cancellation/expiry, stale-event key check and the TaskStatus widget are implemented locally. Live deployment, RLS on a real branch, real Workflow runtime and client screenshots are NOT VERIFIED (blocked by D1/Neon limits).



## Local end-to-end verification (wrangler dev + the Step 14 Neon project)
- Ran the full OAuth → MCP → Tasks lifecycle locally (`wrangler dev`, local D1/KV/queues/Workflow simulation, real Neon data):
  1. `start_sales_report { year: 2026, end_year: 2027 }` returned `CreateTaskResult` (`resultType: "task"`, `taskId = report_id`).
  2. `tasks/get` returned `input_required` with `inputRequests["confirm-range"]` (elicitation form, “24 months (2 year(s))”).
  3. `tasks/update` returned the empty ack and the Workflow resumed.
  4. The report was computed, saved and moved to `awaiting_approval`.
  5. `approve_report` → published; `tasks/get` returned `completed` with the final report result.
- SDK finding fixed during this run: the 2026-07-28 driver lifts `params.inputResponses` into `ctx.mcpReq.inputResponses` (MRTR), so the `tasks/update` adapter reads it from there.
- Still NOT verified: the same flow on a deployed Worker (blocked by D1 10/10) and in Claude/ChatGPT clients.

## Deployment runbook (execute only after an authorized Step 14 D1 exists)
Everything else is already verified (196/196 tests, build, typecheck, dry-run, local E2E). Do not redo it unless code or config changes.

1. **D1** (account owner must first confirm Cloudflare approved the limit):
   `npx wrangler d1 create learn-mcp-step-14-auth` → copy the real `database_id` into `wrangler.toml`.
2. **Secrets** (names only; values live in the gitignored `.dev.vars`):
   `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `DATABASE_URL`, `CONNECTOR_DATABASE_URL`, `ENTERPRISE_DATABASE_URL`, `ENTERPRISE_CONNECTOR_DATABASE_URL`, `MIGRATE_SECRET`.
   Set `BETTER_AUTH_URL=https://learn-mcp-step-14.aamashkhan118.workers.dev` before deploying.
3. **Deploy:** `npm run deploy` (Step 14 Worker only).
4. **Auth schema:** `POST /migrate` with the `MIGRATE_SECRET` bearer token.
5. **Smoke checks:** unauthenticated `/mcp` → 401; `/.well-known/oauth-authorization-server` → 200; `/` → 200.
6. **Client verification:** connect Claude/ChatGPT, then start a report, poll `tasks/get`, answer `input_required` with `tasks/update`, approve, and confirm `tasks/get` returns `completed`.
7. **Evidence:** save `claude.png` / `chatgpt.png`, put the live URL at the top of this file, then tag `step-14-done` and submit (both need explicit approval).

Known deploy-time checks: `wrangler.toml` has the real D1 ID; no Step 04–13 resource referenced; `SALES_REPORT_WORKFLOW`, KV, queues and `USER_STATE` bindings unchanged.

## Neon PostgreSQL migration (auth storage)
- Better Auth now stores its tables in the Step 14 Neon project (`morning-poetry-77865408`, branch `main` = `br-falling-cherry-bdbvspxn`) instead of Cloudflare D1. `wrangler.toml` no longer has a D1 binding.
- `src/auth-db.ts` owns two connections to the same database: the least-privilege connector role for runtime queries and the owner only for `/migrate`. It uses Neon's stateless HTTP driver (no cross-request WebSocket reuse, which Workers forbids).
- Better Auth uses a Kysely `PostgresDialect` over that pool with transactions disabled (the Workers cross-request constraint); each statement is a single HTTP query.
- `src/tenant-db.ts` moved the `tenants` routing table to Neon; membership lookups in `src/index.ts` and the Workflow's publish check use `auth-db.ts` helpers.
- Business tables keep forced RLS with fail-closed tenant policies. Better Auth's own tables are managed by Better Auth and are not tenant-policy-scoped (its own authorization governs them).
- Tests now use the Neon auth database (`test/pg.ts` helper); `fileParallelism` is off because concurrent `/migrate` DDL races.
- Verified: build PASS; **full suite 196/196 PASS**; `wrangler deploy --dry-run` PASS without D1; local end-to-end (signup → OAuth → multi-year task → input_required → tasks/update → approval → published → tasks/get completed) PASS.
- Practical effect: the D1 10/10 limit no longer blocks Step 14 deployment. Deployment still needs your approval.

## Staging live verification (2026-12-08)
- Deployed `learn-mcp-step-14` to `https://learn-mcp-step-14.aamashkhan118.workers.dev` (Version `2619adb8-ae48-407b-a32c-c77a0cdc7155`).
- `/migrate` 200 `{"ok":true}`; root 200; OAuth discovery 200; unauthenticated `/mcp` 401.
- OAuth sign-in → consent → token: PASS. `tools/list`: 27 tools including `start_sales_report`, `get_report_status`, `approve_report`.
- Foreign task ID: `-32602` "Failed to retrieve task: Task not found".
- Full task lifecycle on the deployed Worker: `start_sales_report {2026, end_year 2027}` → task handle → `input_required` (`confirm-range`) → `tasks/update` ack → Workflow resumed → awaiting approval → `approve_report` → published → `tasks/get` **completed** with summary (1 order, revenue 60).
- Not verified in clients: Claude/ChatGPT Tasks negotiation and screenshots.
