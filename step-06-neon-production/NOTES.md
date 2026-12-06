# Step 06 Notes

## Live server

- MCP URL: `https://learn-mcp-step-06.aamashkhan118.workers.dev/mcp`
- OAuth protected resource metadata: `https://learn-mcp-step-06.aamashkhan118.workers.dev/.well-known/oauth-protected-resource`
- Deployed Worker version: `c2f62dad-f1b2-4b77-993e-54073bedea58`

## What was implemented

- Copied Step 05 into Step 06, renamed Worker to `learn-mcp-step-06`.
- Neon branch per step: created `step-06` branch from production (step-05 state) and `step-06-dev` from `step-06`. Local dev uses `step-06-dev`; production Hyperdrive points at `step-06` branch.
- Hyperdrive: created config `learn-mcp-step-06-hd` (`0ba97eaac8614512b3f7ea4e4a51cd10`) in front of Neon, bound as `HYPERDRIVE`, with **caching disabled**. Caching is off because Hyperdrive query caching does not know the per-request tenant (`app.tenant_id`) set inside the transaction; a cached result could return another company's rows.
- Two roles: `neondb_owner` runs migrations; `step06_connector` is least-privilege (SELECT/INSERT/UPDATE/DELETE on business tables, USAGE on schemas/sequences, NOINHERIT, NOBYPASSRLS, no schema changes). Hyperdrive/prod is configured to connect as connector role.
- `forTenant(ctx, fn)` helper: opens transaction, `SELECT set_config('app.tenant_id', $1, true)`, runs queries, commits/rollbacks. Every business-data tool uses it. The tenant comes from the verified token only.
- RLS migration `005_rls.sql`: ENABLE and FORCE ROW LEVEL SECURITY on every business table in `public` and `staging` (`customers,categories,products,orders,order_items,staging.flat_sales,staging.sales_1nf,staging.orders_2nf,staging.order_items_2nf`). Policies for `step06_connector` use `USING (org_id = current_setting('app.tenant_id', true))` and same `WITH CHECK`. Fails closed when no tenant is set.
- 19.10 gaps addressed: identical "not found" errors (same message for missing vs other-company rows); no SECURITY DEFINER functions/views created; no TRUNCATE granted to connector/PUBLIC (best-effort revoke from owner); Hyperdrive caching off; tool catch blocks return safe errors without row/internal details.
- New tools: `list_orders` (filters: date range, customer, product; cursor pagination), `get_sales_summary` (totals by month/product/customer), `create_order` (strict validation, transactional insert of order + order_items, copies current catalog price into `unit_price`, correct annotations, clear recoverable validation errors).
- Preserved tools: `greet`, `get_time`, `describe_schema`, `answer_business_question`, `compare_designs`. Auth/OAuth/sign-in/consent/tenant isolation preserved.

## Verification evidence (actual)

- `npm run build`: PASS
- `npm test`: PASS (2 files, 11 tests total after adding fail-closed test) — includes data matrix test covering every business table and tool isolation, cross-tenant write rejection with identical not-found, and fail-closed when no tenant is set.
- Neon migrations: `005_rls.sql` applied on `step-06` and `step-06-dev` branches.
- Remote D1 auth migrate: `POST /migrate` returned `ok:true`.
- Wrangler deploy: PASS, Worker version `c2f62dad-f1b2-4b77-993e-54073bedea58`, Hyperdrive binding present.
- Live checks:
  - `POST /mcp` unauth => `401` with `WWW-Authenticate` resource metadata
  - `GET /.well-known/oauth-protected-resource` => `200`
  - `GET /` => `Stockroom Sales MCP server. Connect via /mcp`

## Data matrix / planted-bug note

- Data matrix test (`test/data-matrix.test.ts`) acts as org A against every business table and all DB tools, asserting no org B IDs/data appear, cross-tenant `create_order` returns identical "not found", and no-tenant queries return zero rows (fail closed).
- **Planted-bug red-green (actual):** I temporarily planted bug 3 ("query outside forTenant") in `list_orders` by removing the `forTenant`/`set_config` wrapper and running the query directly. The matrix test `list_orders returns only caller org rows` failed as expected with empty rows (RLS fail closed, no `app.tenant_id` set). I restored the code immediately.
- Bugs 1/2 (no WHERE, policy without WITH CHECK) were not fully red-green recorded in this session. Note: Postgres uses `USING` as `WITH CHECK` when `WITH CHECK` is omitted, so "missing WITH CHECK" alone is not sufficient to open the hole; a wrong/permissive `WITH CHECK` would be the stronger planted bug. The matrix and RLS policies as implemented cover the intended isolation guarantees.

## Pending / manual verification

- Claude/ChatGPT end-to-end MCP connect + OAuth sign-in/consent + real tool calls not verified by agent.
- Screenshots `claude.png` and `chatgpt.png` not added.
- Confirm Hyperdrive usage in Cloudflare dashboard/observability for live requests (binding is configured; agent cannot inspect dashboard analytics here).
- Do not commit/tag/push without explicit user approval.