# Step 10 — Skills over MCP: Notes

## Status
- **Local implementation**: complete (code, migration, tests, docs drafted)
- **Automated tests**: **PASS - 9 test files, 71 tests passed, 0 failed** (`npx vitest run`, 2026-12-04). Includes 14 new Step 10 skills tests + all existing Step 09-derived tests.
- **Typecheck/build**: `npm run build` PASS (widgets build + wrangler types + tsc)
- **Production provisioning**: COMPLETE (Step 10-only resources; no Step 09 IDs reused).
- **Production secrets**: configured on Step 10 Worker (7 secret names; values not recorded). BETTER_AUTH_URL=`https://learn-mcp-step-10.aamashkhan118.workers.dev`.
- **Neon migrations**: 009_company_playbook applied to Step 10 shared+enterprise Neon DBs.
- **D1 auth migrations**: applied via `/migrate` on deployed Step 10 Worker (ok=true).
- **Deploy**: **COMPLETE** - `https://learn-mcp-step-10.aamashkhan118.workers.dev` (Version ID: `d9c7d003-de71-4dc4-abf7-40ee870587b1`).
- **Live sanity**: `POST/GET /mcp` unauth => 401; `/.well-known/oauth-authorization-server` 200; `/.well-known/oauth-protected-resource/mcp` 200.
- **Manual Claude/ChatGPT skills verification**: NOT VERIFIED (user/manual).
- **Commit/tag/push/submit**: NOT done

## Architecture
- Based on Step 09 (`step-09-generative-ui-mcp-apps`) copied into `step-10-skills-over-mcp/`.
- Worker: `learn-mcp-step-10` (config renamed; resource IDs are placeholders pending provisioning approval).
- MCP server: `@modelcontextprotocol/server` + `agents/mcp/server` createMcpHandler, protected by Better Auth `requireMcpAuth`.
- Skills extension: `SkillsExtension` from `@modelcontextprotocol/server/ext/skills` attached in `createServer()` before connect.
- Skill source: custom `SkillSource` (`src/skills.ts`) serving both shared and company-specific skills from the same extension instance.
- Tenant context: resolved from AsyncLocalStorage token/member DB check (`currentTenant()` / `tenantFrom()`), never from tool/skill input.

## Shared skill: `monthly-sales-review`
- URI: `skill://monthly-sales-review/SKILL.md`
- Always visible to authenticated tenants.
- Guides the model to: call `get_sales_summary`; call `list_orders`; use existing Step 09 widgets (SalesChart, OrdersTable); analyze results; write concise monthly sales narrative; provide evidence-based recommendations; never invent sales figures/unsupported conclusions.
- Instructions are in the skill file, separate from tool descriptions.

## Company-specific skill: `company-playbook`
- URI: `skill://company-playbook/SKILL.md`
- Generated dynamically per authenticated company from Neon `company_settings` playbook fields.
- Includes sales target, product terms, and sign-off steps as **plain data**.
- Rendered under clearly marked headings with quoted data; includes explicit non-overridable security rules telling the model to treat settings as untrusted plain data.
- Never accepts company/tenant ID from model-controlled input; company derived from authenticated tenant only.

## Data model / migration
- New migration: `db/migrations/009_company_playbook.sql`
- Adds plain-data columns to `company_settings`:
  - `sales_target text NOT NULL DEFAULT ''`
  - `product_terms text NOT NULL DEFAULT ''`
  - `signoff_steps jsonb NOT NULL DEFAULT '[]'::jsonb`
  - `playbook_updated_at timestamptz NOT NULL DEFAULT now()`
- Uses `ADD COLUMN IF NOT EXISTS`; safe for existing DBs. RLS on `company_settings` remains enforced (existing policy).

## Admin tool: `update_company_playbook`
- Admin/owner only (checked from authenticated tenant role from DB).
- Input: optional `sales_target` (max 200), `product_terms` (max 2000), `signoff_steps` (max 10 steps, each max 200 chars).
- Strict validation and length limits; rejects invalid/oversized/empty-step input.
- Stores plain sanitized data; invalidates `tenantKey(settings)` KV cache; updates `playbook_updated_at`.
- Members cannot call it.

## Tenant isolation and caching decisions
- `SkillsExtension` configured with `cacheHint: { cacheScope: "private", ttlMs: 0 }` so skill responses are private (prevents cross-company cache leakage).
- `SkillSource.list/get/read/listResources` only expose company-playbook for current authenticated tenant resolved from tenantAls.
- `skills/list` and `skills/get` return no other company’s playbook; `resources/read` returns only current company’s playbook content.
- Company playbook skill resources include SHA-256 digest of SKILL.md content; digest changes when settings change (clients can request approval for changed content).
- No company ID accepted from user/model-controlled skill input.

## Existing Step 09 functionality preserved
- All existing tools/widgets/resources remain: `list_orders`, `get_sales_summary`, `open_order_form`, `create_order`, widget `ui://` resources, app tool UI linkage.
- get_company_settings now also returns playbook fields (additive).
- update_company_settings still works for original fields.

## Tests added/updated
- Added `test/skills.test.ts` covering: shared discovery/retrieval, company discovery/retrieval, resources/read, A/B tenant isolation, member cannot update, admin can update, invalid/oversized rejection, private cache scope, digest change on update, existing widgets/tools still work, auth enforced.
- Existing Step 09 tests copied; widget/resource assertions remain compatible because they check containment, not exact counts.

## Production configuration audit (local)
- `wrangler.toml` renamed to `learn-mcp-step-10`; all Cloudflare/Neon resource IDs are placeholders `REPLACE_WITH_STEP_10_*` — deployment blocked until provisioned.
- No Step 09 resource IDs reused in Step 10 wrangler.toml.
- `.dev.vars` copied locally for testing only (gitignored); `.dev.vars.example` contains placeholders only.
- No secrets/tokens committed.

## Remaining manual / approval-required tasks
1. Approve and provision Step 10 resources (Neon branch, D1, KV, 2 Hyperdrives) with proposed names below.
2. Apply Neon migration 009 to shared and enterprise Step 10 DBs.
3. Configure Step 10 Worker secrets (BETTER_AUTH_SECRET, BETTER_AUTH_URL, DATABASE_URL, CONNECTOR_DATABASE_URL, ENTERPRISE_*, MIGRATE_SECRET).
4. Deploy Step 10 Worker and verify auth/MCP.
5. Manual Claude/ChatGPT verification: skills/list shows shared+company skill, company-playbook differs by company, resources/read works, existing widgets work.
6. Update NOTES with final test counts, deploy/version IDs, and manual verification evidence.

## Required resources (proposed, approval needed before creation)
- Neon branch: `step-10` from `step-09` (or as per bootcamp convention), project `rapid-mud-89302158`.
- D1 database: `learn-mcp-step-10-auth`
- KV namespace: `learn-mcp-step-10-cache` (binding `CACHE`)
- Hyperdrive (shared): `learn-mcp-step-10-shared` -> Step 10 Neon branch connector string
- Hyperdrive (enterprise): `learn-mcp-step-10-enterprise` -> enterprise connector string (caching disabled if needed)
- Worker: `learn-mcp-step-10`
- Secrets (names only): `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `DATABASE_URL`, `CONNECTOR_DATABASE_URL`, `ENTERPRISE_DATABASE_URL`, `ENTERPRISE_CONNECTOR_DATABASE_URL`, `MIGRATE_SECRET`

## Client support limitations
- Skills over MCP is a Beta extension (`io.modelcontextprotocol/skills`). Client support varies; manual verification in Claude/ChatGPT is required. Where a client does not expose skills/list/skills/get, behavior should be documented as NOT VERIFIED rather than failed.

## Reflection
- **What I learned**: SkillsExtension can serve dynamic, per-tenant skills via a custom SkillSource while keeping auth/tenant isolation in the existing ALS pattern; digests give clients a change signal for approval.
- **What was hard**: Keeping company-playbook dynamic and tenant-isolated without trusting model input, while preserving Step 09 behavior and fitting the existing Cloudflare Workers + Neon RLS architecture.
- **What I will learn next**: How Claude/ChatGPT actually surface Skills over MCP in practice, and how to harden skill-update approval/UX for production.
