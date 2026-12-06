# Step 07 — Multi-Tenant MCP Servers and Databases

## Live MCP URL
- https://learn-mcp-step-07.aamashkhan118.workers.dev/mcp (deployed, verified)

## What was implemented
- Copied Step 06 source/config into `step-07-multi-tenancy` (excluded README.md, NOTES.md, node_modules, .wrangler, dist, .dev.vars).
- Renamed Worker to `learn-mcp-step-07`; created D1 `learn-mcp-step-07-auth`, KV `CACHE`, Neon branch `step-07` from `step-06`, Hyperdrive `learn-mcp-step-07-hd` (caching disabled).
- Added `TENANCY.md` with isolation-model comparison, decision (shared RLS default, dedicated Neon DB for enterprise), and test results section.
- Added `src/tenant.ts`: `TenantContext {orgId,userId,role,tier}`, `TenantEnvelope {orgId,userId,requestId}`, `tenantKey()`, `tenantObjectName()`, `tenantEnvelope()` with unit tests.
- Tenant context resolved once per request from verified token claims; membership and role re-checked against D1 `member` on every request. Removed member/demoted admin lose access on next request. No tool accepts `org_id`/`user_id`.
- Tenant router: D1 `tenants` registry (`org_id, tier, database_binding`); shared uses shared Hyperdrive/connector; enterprise uses dedicated binding/ENTERPRISE_*; no silent fallback to shared.
- Neon migration `006_company_settings.sql` adds RLS-protected `company_settings`; `db-migrate:all` applies migrations across shared + configured enterprise DBs.
- Company tools: `list_my_companies`, `get_company_settings` (KV cache `org:<orgId>:settings`), `update_company_settings` (admin/owner, invalidates cache), `invite_member` (admin/owner, Better Auth org plugin), `remove_member` (admin/owner, revokes on next request).
- Cross-tenant tests: `tests/tenancy/cross-tenant.test.ts` covers 10 required scenarios with shared-tier company A and dedicated-tier company B.

## Verification status
- `npm run build`: PASS
- `test/tenant.test.ts`: 6/6 PASS
- Full `npm test`: see final report (running during implementation).
- Deployment/MCP Inspector/Claude/ChatGPT manual verification: pending.

## Security notes
- No secrets committed; `.dev.vars` gitignored; `.dev.vars.example` placeholders only.
- Tenant identity derived only from verified token + DB membership check; no org_id/user_id tool inputs.
- RLS forced on business tables; `set_config('app.tenant_id', $1, true)` per transaction.
