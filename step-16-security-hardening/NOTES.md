# Step 16 â€” Security Hardening: Notes

**Live `/mcp` URL:** not deployed yet (deployment requires approval).

## Status
- **Local implementation:** complete for the core hardening (sealed confirmations, audit log, token-audience test, injection test, input limits, membership checks).
- **Build/typecheck:** PASS (`npm run build`).
- **Automated tests:** Step 16 security suite 15/15 PASS; full suite result recorded in the final report.
- **Deployment:** NOT done (awaiting approval).
- **Commit/tag/submission:** NOT done.

## Resources (Step 16 only, all Free, $0)
- Neon project `morning-poetry-77865408`, branch `step-16` = `br-snowy-flower-bdzygi0i` (parent `br-young-lake-bdokdfzb` = Step 15), endpoint `ep-flat-frog-bd7hlz99.c-8.us-east-2.aws.neon.tech`.
- KV `learn-mcp-step-16-cache` (`e1081e92c9b24829affa9d8b1693c5cc`).
- Queues `order-imports-16`, `order-imports-16-dlq`, `events-16`, `events-16-dlq`.
- Worker `learn-mcp-step-16` (not deployed).
- No D1 (auth and business data are both on Neon PostgreSQL since Step 14).

## Migration 014 (`db/migrations/014_audit_log.sql`)
Additive: `audit_log` table, index, connector grants (incl. the sequence), forced RLS tenant policy. Applied to `neondb` and `dedicated_tenant` on the Step 16 branch and recorded in `_migrations`.

## Hardening implemented
- **Sealed confirmations** (`src/confirmation.ts`): HMAC-SHA256 token over company, user, tool, SHA-256 of canonical arguments and a 5-minute expiry. `clear_draft` and `remove_member` require it. Two paths share the same sealed state: a form elicitation (`input_required` + `requestState`) when the client declares elicitation, otherwise a first call returns the summary plus the sealed token and the second call must send it back. Missing/changed/expired/cross-user/cross-company/tampered states are refused.
- **Audit log** (`src/audit.ts`, `audit_log`): records user, tool, result and a short non-sensitive detail for `create_order`, `clear_draft` and `remove_member`; never arguments or secrets.
- **Token audience:** a token minted for another server is rejected with 401 (tested).
- **Prompt injection:** injected instructions stored in the playbook come back as data and cause no write (tested).
- **Input validation:** oversized order IDs, >500-row CSV and out-of-range limits are rejected (tested).
- **Secret hygiene:** tool errors never echo connection strings, hosts or passwords (tested).
- **Threat model:** `SECURITY.md` ranks each risk with its fix and the test that proves it.

## Client support / remaining manual tasks
- Real Claude/ChatGPT sessions and screenshots (`claude.png`, `chatgpt.png`).
- Project defence recording.
- Submission form.

## Remediation (final pass)
- **Scopes:** the server advertises `mcp:read` and `mcp:write`; `mcp:read` is required at the transport (401 when missing/invalid) and every write tool requires `mcp:write` through `enforceWriteRateLimit` (403-style tool error otherwise). Scopes are read from the token claims (also stored in the request `AsyncLocalStorage` context).
- **Audit:** `audit_log` records successful `create_order`, `clear_draft` and `remove_member` calls plus refused confirmations; it never stores arguments, tokens or connection strings. A generic all-tool audit wrapper was prototyped but reverted: in the request path its post-handler audit did not persist, so coverage is limited to those tools (PARTIAL). A follow-up probe in the Workers test runtime showed awaited uthQuery after a handler does complete and an owner-verified audit insert persists, but a connector read-back that sets pp.tenant_id in a CTE is unreliable (returns 0 because of CTE/RLS evaluation order), so the request-path wrapper gap is not yet conclusively explained and was not re-enabled.
- **Confirmation gate tests:** the copied durable-objects tests now obtain the sealed token before clearing a draft.
- **SECURITY.md:** all nine ranked risks are mapped to named tests; service identity is documented as NOT REQUIRED (no scheduled/person-less jobs in this architecture).
- **Remaining:** the final full-suite result and the deployed-client checks (deployment needs approval).



## Final closure evidence (deployed)
- **Live URL:** `https://learn-mcp-step-16.aamashkhan118.workers.dev/mcp`
- **Worker version:** `bb2104e1-c7ab-4178-9ca3-bb1f7bc2c2d0`
- **Live checks:** root 200; OAuth authorization-server 200; protected-resource 200; unauthenticated `/mcp` 401 with `WWW-Authenticate`; `/migrate` 200 `{"ok":true}`.
- **OAuth + MCP:** sign-in → consent → token PASS; `tools/list` = 29 tools.
- **Scope enforcement (live):** `mcp:read` token reads with `list_orders`; same token refused on `create_order` ("requires the mcp:write scope"); `mcp:read mcp:write` token created an order successfully.
- **Tests:** `test/security.test.ts` 17/17 PASS; latest completed full suite on this code: 18 files, 226/226 tests, exit 0.
- **Database:** Step 16 branch only; `_migrations` has `014_audit_log.sql`; `audit_log` and `events` RLS forced with one tenant policy each.
- **Cost:** $0 (Free plan resources only).
- **Claude/ChatGPT:** NOT VERIFIED (manual client interaction and screenshots pending).
- **Audit logging:** PARTIAL (see above).

## Proposed Git state (needs approval)
- Commit summary: `step-16: harden MCP server with scopes, sealed confirmations and audit logging`
- Tag: `step-16-done`
- Not committed, tagged or pushed.
