# SECURITY.md â€” Step 16 threat model and fixes

Server: `learn-mcp-step-16` (https://learn-mcp-step-16.aamashkhan118.workers.dev/mcp)
Scope: the whole Step 16 MCP server built on Steps 01â€“15.

## 1. What we protect (assets)

| Asset | Where it lives |
| --- | --- |
| Sales data (orders, customers, products, totals) | Neon Postgres, shared and dedicated databases |
| Saved reports and import history | Neon `reports`, `imports`, `import_rows`, `events` |
| Authentication data (users, sessions, OAuth clients/tokens, organizations, members) | Neon Postgres, Better Auth tables |
| Per-user state (draft orders, rate counters, event subscriptions) | `UserState` Durable Object |
| Background jobs | `order-imports-16` and `events-16` queues, `SALES_REPORT_WORKFLOW` |
| Secrets (DB URLs, auth secret, HMAC confirmation key, migrate secret) | Wrangler secrets only |

## 2. Who might attack (attackers)

- An unauthenticated caller probing `/mcp` or OAuth endpoints.
- A signed-in user of one company trying to reach another company's rows (guessed IDs, injected company names, shared caches).
- A malicious MCP client replaying or forwarding tokens not meant for this server.
- Prompt injection: text inside a customer name, playbook, CSV import or event that tries to instruct the model.
- A removed or demoted user whose background job is still running.
- Abuse: a script hammering write tools.

## 3. Entry points

`/mcp` tools, resources and prompts; MCP Apps widgets; OAuth endpoints (`/api/auth/*`); queue consumers; Workflow steps and events; Durable Object RPC; `/migrate` (secret-protected).

## 4. Ranked risks, fixes and the tests that prove them

| Rank | Risk | Fix | Test |
| --- | --- | --- | --- |
| 1 | Cross-tenant read/write | Company comes only from the verified token; every business query runs in `forTenant` with transaction-local `app.tenant_id`; forced RLS on business tables | `tests/tenancy/cross-tenant.test.ts`, `test/tenant-security-semantic.test.ts`, `test/data-matrix.test.ts` |
| 2 | Token for another server replayed here | `requireMcpAuth` verifies issuer, audience (this `/mcp` only) and expiry | `test/security.test.ts` â€œrefuses a token minted for another audienceâ€ |
| 3 | Replayed / tampered / cross-user confirmation | HMAC-sealed `requestState` bound to company, user, tool, exact arguments and a 5-minute expiry; refusals for missing/changed/expired/foreign state | `test/security.test.ts` confirmation tests |
| 4 | Prompt injection from data causing a write | Tool output is data; admin-authored playbook text is sanitized and quoted; no tool result is executed | `test/security.test.ts` injection test |
| 5 | Stale authority in background work | Queue consumers and Workflow steps re-check current membership/role before consequential actions | `test/imports.test.ts` removed-user test; `test/task-store.test.ts` demoted approver / removed starter tests |
| 6 | Over-broad input | Zod schemas with enums, ranges, lengths and formats on every tool | `test/security.test.ts` oversized-input tests |
| 7 | Secret leakage | Secrets only in Wrangler secrets; no arguments or connection strings in audit rows or error text | `test/security.test.ts` â€œtool errors never echo secretsâ€ |
| 8 | Abuse / cost | Per-user write rate limit in `UserState` | `test/durable-objects.test.ts` rate-limit tests |
| 9 | Missing accountability | `audit_log` records user, tool, result and a short non-sensitive detail under tenant RLS | `test/security.test.ts` audit test |

## 5. Notes and residual risks

- Better Auth's own tables are not tenant-RLS scoped; Better Auth's authorization governs them. Business tables are.
- Confirmation tokens are stateless: a replay by the same user with the same arguments inside the 5-minute window is possible, but it is bound to the exact action and arguments, and `remove_member` becomes a no-op after the first success.
- The audit log covers consequential write tools (`create_order`, `clear_draft`, `remove_member`) and refused confirmations; it does not wrap every tool call, and read tools are not audited.
- Client-side checks (Claude/ChatGPT) and screenshots remain manual.

## 6. Risk-to-test map (named tests)

| Risk | Proving test(s) |
| --- | --- |
| 1 Cross-tenant | `tests/tenancy/cross-tenant.test.ts` ("6. A removed member...", "7. A demoted admin..."), `test/tenant-security-semantic.test.ts`, `test/data-matrix.test.ts` |
| 2 Foreign audience token | `test/security.test.ts` "refuses a token minted for another audience" |
| 3 Confirmation replay/tamper | `test/security.test.ts` "sealed confirmations" (accept, tampered, changed arguments, another user/company, expired, other secret) and "refuses a confirmation sealed for another company", "refuses a confirmation when the arguments changed" |
| 4 Prompt injection | `test/security.test.ts` "treats injected instructions in stored text as data (no write)" |
| 5 Stale authority | `test/imports.test.ts` "authority at run time: a removed user's remaining batches are refused"; `test/task-store.test.ts` "cancels the task when the user was removed instead of forwarding the answer", "refuses a demoted approver" |
| 6 Oversized input | `test/security.test.ts` "rejects oversized and malformed input" |
| 7 Secret leakage | `test/security.test.ts` "never echoes secrets in tool errors", "writes an audit entry without arguments or secrets" |
| 8 Abuse / rate limit | `test/durable-objects.test.ts` "10-11. Rate limit at 20 calls and 21st rejected", "12. Truly concurrent rate-limit requests do not bypass limit" |
| 9 Accountability | `test/security.test.ts` "logs a refused confirmation attempt", "writes an audit entry without arguments or secrets" |

## 7. OAuth scopes

The server advertises `mcp:read` and `mcp:write`. `requireMcpAuth` requires `mcp:read` at the transport (missing/bad token = 401). Every write tool additionally requires `mcp:write` through `enforceWriteRateLimit`; an authenticated token without it gets a 403-style tool error (`requires the mcp:write scope`). Tested by `test/security.test.ts` "requires mcp:write for write tools while read tools still work". Client scope requests beyond `mcp:read` still need live confirmation in Claude/ChatGPT.

## 8. Person-less jobs / service identity: NOT REQUIRED

The architecture has no cron or scheduled handler. Queue consumers process messages that always carry a user/company envelope created by a user action, and Workflow steps run for that company. There is no job that acts with nobody behind it, so no separate service identity is needed. If a scheduled job is added later, it must run under its own least-scope service identity.

