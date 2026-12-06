# Step 11 — Durable Objects: Notes

## Status
- **Local implementation**: complete (UserState Durable Object, draft tools, rate limit, alarm cleanup, tenant isolation).
- **Build/typecheck**: **PASS** (`npm run build`).
- **Automated tests**: **PASS — 10 test files, 86/86 tests passed, 0 failed** (`npx vitest run`, 2026-12-05).
- **Deployment**: **PASS**. Worker `learn-mcp-step-11` deployed to `https://learn-mcp-step-11.aamashkhan118.workers.dev` (Version ID `647ae9c8-bfe7-4d92-9001-a4a2caa75a1a`).
- **OAuth**: **PASS**. `/.well-known/oauth-authorization-server` 200, `/.well-known/oauth-protected-resource/mcp` 200, unauthenticated `POST /mcp` 401, and an authenticated MCP session was used to create a real order through the live server (evidence below).
- **Draft tools**: **PASS** for all 4 (`add_to_draft`, `view_draft`, `clear_draft`, `submit_draft`) in automated tests, and live use confirmed by the submitted order in Neon.
- **Submit workflow + Neon verification**: **PASS**. `submit_draft` created order `test-draft-final-01` in Neon (read-only SQL verification).
- **Draft clearing**: **PASS** (automated test: draft null after successful submit; live draft cleared after submit).
- **Tenant isolation**: **PASS** (automated tests: same user ID in two companies maps to different DO objects; cross-company draft invisibility; unauthenticated access rejected; no org/user IDs accepted from tool input; per-user rate limits isolated; existing RLS tests pass).
- **Live 21st-write rate-limit check**: **NOT MANUALLY VERIFIED** (automated tests cover 20 allowed / 21st rejected and 25 concurrent requests = 20 ok / 5 limited).
- **Real 24-hour alarm expiry**: **NOT MANUALLY VERIFIED** (automated tests cover 24h cleanup, rescheduling, and that an expired alarm cannot delete a newer draft, using a deterministic clock and `runDurableObjectAlarm`).
- **Commit/tag/push/submit**: NOT done.

## Hyperdrive blocker and resolution
- Cloudflare account is at the Hyperdrive limit (10 configs), so `learn-mcp-step-11-shared` / `-enterprise` could not be created (API error code 2019).
- **Solution (Step 11 only):** no Hyperdrive for Step 11. DB access uses direct Neon connection strings via `@neondatabase/serverless` `Pool` with `neonConfig.poolQueryViaFetch = true` (secrets `DATABASE_URL`, `CONNECTOR_DATABASE_URL`, `ENTERPRISE_DATABASE_URL`, `ENTERPRISE_CONNECTOR_DATABASE_URL`).
- No Step 08/09/10 Hyperdrive was deleted, modified, or reused. Tenant context + Neon RLS logic unchanged.
- If Hyperdrive is desired later: free a slot or request a limit increase, then create two Step 11 Hyperdrives targeting the Step 11 Neon host and update only Step 11 `wrangler.toml`.

## Architecture
- Stateless MCP handler (`createMcpHandler` + Better Auth `requireMcpAuth`); no MCP session state.
- Durable Object `UserState` (SQLite class; binding `USER_STATE`; migration `v1`, `new_sqlite_classes=["UserState"]`) stores per-user draft order and rate-limit counter.
- Server name `learn-mcp-step-11`. Step 09 widgets and Step 10 skills preserved.

## Durable Object naming / tenancy
- Name: `org:<orgId>:user:<userId>` derived only from verified tenant context (`tenantObjectName` + verified `userId`). No org/company/user ID accepted from tool input.

## Draft order lifecycle
- `add_to_draft` (write, rate-limited): validates input, creates/merges draft in UserState, schedules a 24h alarm.
- `view_draft` (read-only): returns draft or null.
- `clear_draft` (write, destructive, rate-limited): clears draft and alarm.
- `submit_draft` (write, rate-limited): inserts into Neon using the existing order logic; clears the draft only after a successful save; preserves the draft on failure.

## Rate limit
- Max 20 write-tool calls per user per minute, stored in the UserState DO; checked at the start of every write tool (`create_order`, draft writes, `update_company_settings`, `update_company_playbook`, `invite_member`, `add_policy_document`).
- Over-limit returns a recoverable error with `retryAfterMs`/`retryAfterSeconds`/`retryAt`.
- Deterministic clock abstraction (`__test_setNow`) used by tests.

## Alarm cleanup
- Alarm set to `updatedAt + 24h` on draft activity; handler deletes the draft only when `updatedAt + 24h <= now`, otherwise reschedules the remaining TTL. Storage and alarms are durable when the object is evicted.

## Resources (Step 11 only)
- Neon project: `rapid-mud-89302158`
- Neon branch: `br-cool-surf-bd2xgh2h` (parent `br-summer-brook-bdhel75l` = Step 10). Endpoint `ep-patient-smoke-bdl6061r.c-8.us-east-2.aws.neon.tech`.
- D1: `learn-mcp-step-11-auth` (`7090910c-0bd0-48b4-aaea-2d3400af3aa2`)
- KV: `learn-mcp-step-11-cache` (`2367b0496e4d429f938e3f2133551760`)
- Worker: `learn-mcp-step-11` (Version ID `647ae9c8-bfe7-4d92-9001-a4a2caa75a1a`)
- DO: `USER_STATE` -> `UserState`, migration `v1` (SQLite)
- Secrets (names only): `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `DATABASE_URL`, `CONNECTOR_DATABASE_URL`, `ENTERPRISE_DATABASE_URL`, `ENTERPRISE_CONNECTOR_DATABASE_URL`, `MIGRATE_SECRET` (fresh Step 11 values; no Step 10 secrets reused; values not recorded)

## Migrations
- Neon `neondb` and `dedicated_tenant`: `_migrations` 001–009 already present (inherited from Step 10 parent); no pending migrations applied. Destructive SQL in 001–005 was NOT re-run.
- D1: Better Auth migrations applied via the deployed `/migrate` endpoint (authorized): `{"ok":true, ...}` creating user/session/account/verification/jwks/organization/member/invitation/OAuth tables.

## Synthetic test data (Step 11 only)
- Test company: `0a25a162-b84f-4f6b-84dd-258237994fe6` ("S11 Live's workspace")
- Test user: `VzitJWnVZN4tEB9pzIyKBw5P3TCbb61P` (`s11live1217174125@example.com`, role admin, sole membership in that org)
- Category: `cat-s11-test` ("S11 Test Category")
- Customer: `cust-s11-test` ("S11 Test Customer", `s11-test-customer@example.invalid`, Test City)
- Product: `prod-s11-test` ("S11 Test Product", catalog_price 9.99)
- Submitted order (created live via `submit_draft`, verified read-only): `test-draft-final-01`, customer `cust-s11-test`, order_date `2026-12-06`, item `prod-s11-test` quantity `1`, unit_price `9.99`.

## Test evidence
- `npm run build`: PASS
- `npx vitest run`: 10 files passed, 86/86 tests passed. Includes 15 Step 11 DO tests (binding/naming, same-userId-different-org isolation, draft add/merge/view/clear, submit success creates Neon order + clears draft, submit failure preserves draft, 20/21 limit, 25 concurrent requests = 20 ok / 5 limited, per-user isolation, 24h alarm cleanup, rescheduling + expired alarm doesn't delete newer draft, tool-level tenant isolation, unauthenticated rejected) plus existing Step 09/10 suites.

## Remaining manual tasks
- Manually trigger the 21st write call within one minute against the live server.
- Observe a real 24-hour alarm expiry in the Cloudflare dashboard (or wait out the TTL).
- Optional: rename the Neon branch display name to `step-11` (ID/parent already correct).
- Commit/tag/push/submit only with explicit approval.
