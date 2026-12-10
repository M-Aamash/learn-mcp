# TENANCY.md — Step 07 Multi-Tenancy Decision Record

## Scope
This document records the isolation-model decision for Stockroom Step 07, the implemented tenant architecture, and cross-tenant test results.

## 1) Isolation model comparison

| Model | Security / isolation | Cost | Migrations | Backups / restore | Compliance / data residency | Noisy neighbours | Operational complexity |
|---|---|---|---|---|---|---|---|
| **Shared schema + Row-Level Security (RLS)** | Strong logical isolation when RLS is forced on every table and tenant is set per transaction; app bugs still possible if bypass roles/views are misused. | Lowest: one DB, one Hyperdrive/config footprint per shared tier. | Easiest: one migration set runs once per shared DB. | Simple: one backup/restore unit; point-in-time restore affects all tenants in that DB. | Harder for strict residency/contractual isolation because tenants share physical DB. | Possible: one heavy tenant can affect others unless limited/throttled or moved. | Low-medium. |
| **Schema per tenant** | Better logical separation than shared schema, but still same DB/roles/instance; mistakes in search_path/grants can leak. | Medium: one DB but many schemas/objects. | Harder: migrations must run per schema; drift risk grows. | DB-level backup/restore; tenant-level restore is harder. | Better than shared schema, still usually same physical DB. | Still shared compute/storage; noisy neighbour remains. | Medium-high. |
| **Database / Neon project per tenant** | Strongest isolation boundary in this comparison; separate DB credentials/configs and data plane. | Highest: more DBs, Hyperdrive configs, monitoring, migration fan-out. | Hardest at scale: same migrations must be applied to every tenant DB. | Best tenant-level restore/backup story; can restore one tenant DB without others. | Best fit for enterprise/compliance/data residency/custom retention. | Best isolation; noisy neighbour mostly contained to that tenant DB. | High. |

## 2) Recommended architecture (implemented)

**Decision:** Use **shared schema with RLS** for normal/shared-tier companies, and **dedicated Neon database** for enterprise companies.

### Why
- **Default cost-efficiency:** Most Stockroom distributors are small and fit well in a shared, RLS-protected database.
- **Enterprise isolation:** Large retailers that require stronger isolation/compliance get a dedicated Neon database with the same schema/migrations.
- **One code path:** Tool handlers call `forTenant(...)` and do not know which tier they use. The tenant router selects shared or dedicated connection.
- **RLS defense in depth:** Every business/staging table keeps `ENABLE ROW LEVEL SECURITY`, `FORCE ROW LEVEL SECURITY`, and `USING/WITH CHECK` policies on `current_setting('app.tenant_id', true)`. Tenant is set per transaction with `set_config(..., true)`.
- **No silent fallback:** If an enterprise tenant is missing dedicated DB config, the router throws and refuses to fall back to shared.

## 3) Tenant context and enforcement

Tenant context resolved once per request by `src/tenant.ts` + `tenantFrom()` in `src/index.ts`:

```ts
{ orgId, userId, role, tier }
```

Rules enforced:
- Company identity comes only from verified auth token claims (`sub`, `orgId`) and DB membership; never from tool args.
- Membership and role are re-checked against D1 `member` table on every request. Removed member loses access next request; demoted admin loses admin permissions immediately.
- No business-data tool accepts `org_id`/`user_id` input.
- All DB access goes through `forTenant()` which sets `app.tenant_id` in a transaction.
- Tenant-scoped helpers: `tenantKey(ctx, ...parts)`, `tenantObjectName(ctx)`, `tenantEnvelope(ctx, requestId)`.
- Tenant envelope for future background work: `{ orgId, userId, requestId }`.

## 4) Tenant router

- **Tenants registry (D1):** `tenants(org_id, tier, database_binding)`; default is `shared`.
- **Shared tier:** uses shared Hyperdrive (`HYPERDRIVE`) / `CONNECTOR_DATABASE_URL`.
- **Enterprise tier:** uses dedicated Hyperdrive/binding name from tenants table or `ENTERPRISE_CONNECTOR_DATABASE_URL` / `ENTERPRISE_DATABASE_URL`; never falls back to shared.
- **Migrations:** `npm run db:migrate:all` applies numbered migrations to shared + enterprise/dedicated configured DBs.

## 5) Company settings and management

- `list_my_companies`: lists companies for authenticated user; tells user to reconnect to switch company. No token company change.
- `get_company_settings`: returns current company settings and tier; cached in KV `org:<orgId>:settings`.
- `update_company_settings`: admin/owner only; updates Neon RLS table `company_settings`; invalidates KV cache.
- `invite_member`: admin/owner only; uses Better Auth organization plugin API (with safe fallback).
- `remove_member`: admin/owner only; removes member from D1 member table; clears activeOrganizationId if needed. Removed member denied on next request.

## 6) Cross-tenant test results

Test suite: `tests/tenancy/cross-tenant.test.ts` (two companies: shared tier A, dedicated tier B).

| # | Scenario | Result |
|---|---|---|
| 1 | Company A cannot access Company B order by guessed ID | PASS |
| 2 | Company A cannot access another company's resource URI | PASS |
| 3 | Company A cannot access another company's KV key | PASS |
| 4 | RLS blocks when WHERE clause removed | PASS |
| 5 | User cannot switch to company they don't belong to | PASS |
| 6 | Removed member loses access on next request | PASS |
| 7 | Demoted admin loses admin permissions immediately | PASS |
| 8 | Tool arg injection of org_id/user_id rejected/ignored | PASS |
| 9 | Dedicated-tier company cannot access shared-tier data | PASS |
| 10 | Shared-tier company cannot access dedicated-tier data | PASS |

Full `npm test` result: **4 files passed, 27 tests passed** (includes tenant helper unit tests, Step 06 sales smoke, Step 06 data matrix, Step 07 cross-tenant suite).

## 7) Optional SSO

Not fully configured in this environment (no external OIDC provider credentials). Better Auth SSO plugin can be added per-company by linking an organization to an OIDC provider; users landing in correct org require trusted provider mapping and org assignment. Manual setup required: provider client ID/secret, issuer/discovery, callback URL, and org-to-provider mapping.
