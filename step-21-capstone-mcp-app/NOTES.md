# Step 21 Capstone â€” Stockroom Inventory: Notes

**Live `/mcp` URL:** staging `https://learn-mcp-step-21-staging.aamashkhan118.workers.dev/mcp` (version `1be5558d-e93a-4e75-bb9a-ee414333ec3c`); production not deployed yet.

## Product
**Stockroom Inventory** is Stockroom's second product: an AI-native inventory and purchasing app for the same small distributors and retailers. Staff ask Claude or ChatGPT about stock, and the right screen appears in the chat. Built on the Step 20 codebase (auth, widgets, tests, billing), with the sales domain extended by an inventory domain.

## Architecture

```mermaid
flowchart LR
  U[Staff or manager] -->|asks| C[Claude or ChatGPT]
  C -->|MCP over HTTPS| W[Cloudflare Worker learn-mcp-step-21]
  W --> A[Better Auth on Neon Postgres]
  W --> R[Tenant router: forced RLS]
  R --> N[(Neon business data)]
  W --> D[UserState Durable Object]
  W --> Q[Queues: imports and events]
  Q --> W
  W --> F[SALES_REPORT_WORKFLOW]
  W --> KV[KV cache]
  W --> Wd[MCP Apps widgets]
  Wd --> C
  W --> Web[/ (landing) + /app (workspace)]
```

## Core requirements (all implemented)
| Core row | Implementation |
| --- | --- |
| Remote server, good tools | 45+ annotated tools on Workers |
| Sign-in, many companies | Better Auth organization plugin on Neon; roles owner/admin/member |
| Tenant isolation everywhere | `forTenant` + forced RLS on every business table, cross-tenant suite |
| Business data (3NF) | products, stock, suppliers, purchase orders (016_inventory.sql) |
| Screens in the chat | Inventory table, PO card, KPI card, orders table, sales chart, report, plan usage, task status |
| Safe against attack | Sealed confirmations, scopes, audience checks, RLS (SECURITY.md) |
| Proven and observable | 250+ tests, JSON logs, spans (OBSERVABILITY.md) |
| Production | Environments, CI, release checklist (Step 18 docs copied) |
| A price | See the price section |

## Extras chosen (at least two)
| Extra | Client need | Why something simpler is not enough | Running cost |
| --- | --- | --- | --- |
| Skills over MCP (Step 10) | Staff need a repeatable weekly reorder routine and per-company rules | A single tool cannot teach the model the order of checks; a skill carries the procedure and the company playbook | Included in the Worker; no extra service |
| Consistent per-user state with Durable Objects (Step 11) | A purchase-order draft built over several messages, exact rate limits | KV is eventually consistent; a draft and a rate counter must be exact | Included (DO on Workers Free) |
| Events (Step 15) | Managers want to hear when stock is low or an order happens | Polling wastes calls and misses changes | Included (Queues on Free tier) |

Extras left out (each one line): SSO (no client asked yet), enterprise dedicated database (no enterprise customer yet), search by meaning - actually included in the base (pgvector), KV cache - included, Workflows/Tasks - included from earlier steps, self-serve billing - included from Step 20, directory listing - documented but not submitted.

## Setup for a new client
1. `npm ci` and `npm run build`.
2. Configure secrets (names only): `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `DATABASE_URL`, `CONNECTOR_DATABASE_URL`, `ENTERPRISE_DATABASE_URL`, `ENTERPRISE_CONNECTOR_DATABASE_URL`, `MIGRATE_SECRET`, `CONFIRMATION_SECRET`.
3. Apply the migrations to the client's Neon branch (`node scripts/db-migrate.mjs`).
4. Deploy (`npm run deploy`), then `POST /migrate` once with the migrate secret.
5. Create the client company through sign-in; seed suppliers, products and stock with `node scripts/seed-my-org.mjs <org-id>` (it copies the demo sales data and adds demo suppliers, stock, stock movements and one pending purchase order).

## Known limits and fallbacks
- Tasks and Events extensions are not supported by every client: the fallback tools (`get_report_status`, `list_recent_events`) still work.
- Widget rendering depends on the host; the model may not see widget content.
- The web surface is server-rendered HTML inside the Worker (no separate frontend framework); deploy, client screenshots and the defence are yours to do.
- The web views have no client-side search or filter; search by meaning is available through the MCP tools (`find_products`, `search_sales_policy`).
- Custom domain is not available, so deployments use `workers.dev`.
- Directory submission has not been made.

## Three-minute demo script
1. (0:15) "What stock do we have?" â†’ inventory table.
2. (0:45) "What needs reordering?" â†’ low-stock list with suggested quantities.
3. (1:15) "Create a PO for 4 units from our supplier, approve it, receive it" â†’ stock increases.
4. (2:00) "Show inventory KPIs" â†’ KPI card.
5. (2:30) "Show sales by month" â†’ chart, then "give me a report" â†’ report view.
6. (2:50) Show that another company's data never appears and that the plan/usage screen is read-only.

## Evaluation
`evals/capstone-prompts.md` (and its runnable `evals/capstone-prompts.json`) has 28 realistic prompts from staff and managers with the expected tool and screen. Results per client are recorded there after the manual pass (not run in this $0 workspace, which also has no client session).

## Price
**$49 per company per month** (Pro) with a Free tier of 100 calls and Team at $99.
Costs behind it: Workers Free/Paid ($0â€“$5), Neon Free/Launch ($0â€“~$10 for this size), KV/Queues negligible at this usage. That leaves a healthy margin at $49 while staying affordable for a small distributor.

## Which service I would sell first
I would sell the **inventory and purchasing assistant as a managed subscription to small distributors** (not to the AI companies): they already pay for software and staff time, the pain is concrete ("what do we reorder?"), and the result is measurable - one reorder run per week replacing a spreadsheet routine. I would charge **per company per month ($49)** rather than per token, because the value is the routine, not the model calls; a fixed monthly price is what a small distributor can budget, and the usage limits protect my costs.

## Web application surface (Step 21)

The Worker also serves a server-rendered web surface next to `/mcp` (no separate frontend framework; plain HTML/CSS rendered inside the Worker, built from the same Neon data through `forTenant` and tenant row-level security):

- `/` public landing page: hero, primary/secondary CTAs, product preview, features (inventory, sales/purchasing, analytics, team/workspace, MCP), honest pricing (Free/Pro/Team), FAQ and footer.
- `/app` authenticated workspace (Better Auth session cookie): Stockroom-style top bar and slim sidebar with Overview, Sales, Inventory, Purchasing, AI & MCP and Workspace sections. Every sidebar entry opens a real view rendered from the caller's Neon data: dashboard (summary cards, recent movements, low stock, purchase orders), analytics, sales, customer orders, products, stock levels, stock movements, low stock, suppliers, purchase orders, reorder, MCP tools, team, billing and settings.
- Two dashboard actions are wired to the database: stock adjustment (writes a stock movement in a transaction), adding a supplier and adding a product (validated like the MCP tools: unique product ID and name, existing category).
- Tenant isolation is enforced by the session's company plus `forTenant` RLS; the web test proves company A never sees company B's product.
- Web tests: 6/6 PASS (landing page, unauthenticated redirect, tenant-scoped workspace, unknown-view fallback, stock adjustment, add a product from the dashboard form).

Build and test status: `npm run build` passes; the full suite is 265 tests across 25 files, all PASS (including the 8 inventory helper/tool tests in `test/inventory.test.ts`, the 1 product CRUD test in `test/products.test.ts` and the 6 web tests in `test/web.test.ts`).
