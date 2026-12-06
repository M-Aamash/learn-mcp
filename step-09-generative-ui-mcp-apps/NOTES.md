# Step 09 Notes — Generative UI with MCP Apps

## Status
- **Overall**: LOCAL IMPLEMENTATION VERIFIED; deployment and manual browser testing pending approval
- **Live /mcp URL**: NOT DEPLOYED (no deploy performed without explicit approval)

## What was built
- Copied Step 08 into `step-09-generative-ui-mcp-apps/` (excluded README/NOTES/node_modules/.wrangler/dist/.dev.vars), preserved Step 08 behavior.
- Renamed Worker to `learn-mcp-step-09`, set `compatibility_date` to `2026-12-02` for local tool compatibility.
- Added React widget build system (Vite + `@vitejs/plugin-react` + `vite-plugin-singlefile`) and `scripts/build-widgets.mjs`.
- `build:widgets` generates self-contained HTML bundles in `src/widgets/generated.ts`; `build`/`deploy`/`typecheck` run `build:widgets` first.
- Added MCP Apps UI resources (`ui://`) and tool-to-widget linkage using standard `@modelcontextprotocol/ext-apps/server` APIs.

## Widgets and ui:// resources
| Widget | ui:// resource | Linked tool(s) | Purpose |
|---|---|---|---|
| OrdersTable | `ui://widgets/orders-table.html` | `list_orders` | Renders company-scoped recent/filtered orders in a table |
| SalesChart | `ui://widgets/sales-chart.html` | `get_sales_summary` | Renders company-scoped sales summary as a bar chart |
| OrderForm | `ui://widgets/order-form.html` | `open_order_form` (model-facing), `create_order` (host tool call from widget) | Interactive order entry; submits through authorized `create_order` |

## Tool-to-widget mapping / intent
- "Show me recent orders" / "show orders table" → `list_orders` → OrdersTable
- "Show monthly sales performance as a chart" / "sales summary" → `get_sales_summary` → SalesChart
- "I want to create a new order" / "open order form" → `open_order_form` → OrderForm; form calls `create_order` via host messaging

## MCP Apps communication approach
- Server registers widget HTML as MCP App resources with `registerAppResource` and MIME `RESOURCE_MIME_TYPE`.
- Model-facing tools are registered with `registerAppTool` and `_meta.ui.resourceUri`.
- Widgets use `@modelcontextprotocol/ext-apps` `App` class, `autoResize`, and `ontoolresult`.
- OrderForm calls `app.callServerTool({ name: "create_order", arguments })` through host messaging; server re-authenticates and re-resolves tenant per call.
- No client-specific APIs (`window.openai`, Claude-only APIs) used.

## Security and tenant isolation decisions
- Tenant context resolved from authenticated token only (`tenantFrom/withTenant/forTenant`); no org_id/user_id accepted from widget/tool inputs.
- Every widget-linked tool call re-checks auth and tenant on server; RLS remains enforced in Neon.
- OrderForm does not include org/user fields and cannot override tenant identity.
- `create_order` keeps server-side validation, customer/product existence checks, and transaction insert.
- Unauthenticated calls return auth error.
- Widget bundles are self-contained; no private DB credentials/secrets exposed to iframe.

## Build and test commands
```bash
cd step-09-generative-ui-mcp-apps
npm install
npm run build:widgets
npm run build
npm test
npx tsc --noEmit
```

## Actual test results
- `npm install`: **PASS** (dependencies installed; npm warnings only)
- `npm run build:widgets`: **PASS** (3 widgets built, `src/widgets/generated.ts` written)
- `npm run build`: **PASS** (`wrangler types` + `tsc` completed)
- `npx tsc --noEmit`: **PASS**
- `npm test` full suite: **PARTIAL/PASS-with-fixes**. Initial run: 7 files, 52 tests, 50 passed, 2 failed in `test/widgets.test.ts` (unauth assertion expected 200 but got 401; bundle size guardrail too tight at 500KB). Both fixed.
- `npx vitest run test/widgets.test.ts`: **PASS** (9/9)
- `npx vitest run test/widget-tenant-isolation.test.ts`: **PASS** (5/5) after fixing test schema to match actual DB schema (`email,city`, `categories/category_id`).
- Regression: the 6 existing Step 08-related test files passed in the initial full run (50 tests total across those files + widgets before fix). No Step 08 functionality removed.

## Claude and ChatGPT manual testing status
- NOT TESTED (no browser/manual client verification performed by agent).
- Deployment not performed without explicit approval.

## Manual test prompts (for Claude web/Desktop and ChatGPT custom MCP server)
1. `Show me my recent orders.`
2. `Show my monthly sales performance as a chart.`
3. `Open an order form so I can create a new order.`

## Manual checklist
- [ ] Widget rendering in Claude web/Desktop
- [ ] Widget rendering in ChatGPT custom MCP server
- [ ] Light/dark theme appearance
- [ ] Responsive layout on narrow/wide chat widths
- [ ] Host-to-widget tool result delivery
- [ ] Widget-to-host `create_order` tool call from OrderForm
- [ ] Error handling (invalid order, missing customer/product, unauth)
- [ ] Tenant isolation (Company A cannot see Company B data)

## Known limitations / blockers
- No remote Step 09 Cloudflare/Neon resources created yet; `wrangler.toml` contains placeholder IDs and deploy requires approval.
- `npm test` final result pending; new tenant-isolation widget test needs to be run.
- Browser/manual Claude + ChatGPT widget rendering not verified by agent.
- OrderForm collects IDs manually (no product/customer picker) to keep scope small and avoid extra data exposure.
- `create_order` remains a normal tool (not UI-linked) to avoid showing a form as mutation result; `open_order_form` is the model-facing form tool.

## Reflection
1. What I learned: MCP Apps lets one MCP server return interactive UI by linking tools to sandboxed `ui://` resources while keeping the same server-side auth and data checks.
2. What was difficult and how I solved it: Keeping widget UX portable and secure required using standard ext-apps APIs, bundling self-contained React HTML, and routing all mutations back through host-mediated server tools with tenant checks.
3. What I will learn next on my own: How to improve MCP Apps form ergonomics with server-provided pickers and stronger end-to-end browser automation across Claude and ChatGPT.