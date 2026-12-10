# Step 19 — Generative UI: Intent-Driven Sales Dashboard: Notes

**Live `/mcp` URL:** not deployed yet (deployment requires approval).

## Status
- **Local implementation:** complete (composable widget library, intent map, dashboard tools, skill update, 20-prompt eval set).
- **Build/typecheck:** PASS (`npm run build`).
- **Automated tests:** `test/dashboard.test.ts` 6/6 PASS; full suite result in the final report.
- **Automated eval run:** NOT RUN - it calls the Claude API and costs money (needs `ANTHROPIC_API_KEY`), and this workspace has a strict $0 budget.
- **Manual pass in Claude/ChatGPT:** NOT DONE.
- **Deployment:** NOT done.

## Composable widget library
Small, well-described widgets with consistent props (all read `structuredContent` through `widgets/shared/mcp-app.ts`, all use the shared theme variables, all render text through React so data is never executed).

| Role | Widget resource | Used by |
| --- | --- | --- |
| KPI card | `ui://widgets/kpi-card.html` | `get_kpi_summary` |
| Table | `ui://widgets/orders-table.html` | `list_orders` |
| Chart | `ui://widgets/sales-chart.html` | `get_sales_summary` |
| Form | `ui://widgets/order-form.html` | `open_order_form` |
| Report | `ui://widgets/report-view.html` | `get_sales_report_view` |
| Task status | `ui://widget/task-status.html` | `get_report_status` |

## 10 example intents → tools/widgets (also `evals/dashboard-intents.json`)
1. Quick health check → `get_kpi_summary` → KPICard
2. Full sales report → `get_sales_report_view` → ReportView
3. Revenue trend → `get_sales_summary` → SalesChart
4. Recent orders → `list_orders` → OrdersTable
5. Order entry → `open_order_form` → OrderForm
6. Year-end report job → `start_sales_report` + `get_report_status` → TaskStatus
7. Recent business events → `list_recent_events`
8. Bulk import → `bulk_import_orders` + `get_import_status`
9. Draft order flow → `add_to_draft` + `view_draft`
10. Company playbook → `get_company_settings` (+ `company-playbook` skill)

The `monthly-sales-review` skill now contains the same intent-to-UI map so the model picks the smallest widget set that answers the question.

## Evaluation
- `evals/dashboard-prompts.json` has 20 realistic prompts with the expected tool and widget.
- Automated: `npm run evals -- dashboard-prompts.json` (needs `ANTHROPIC_API_KEY`, `EVAL_MCP_URL`, `EVAL_MCP_TOKEN`; costs a little per run - not run here).
- Manual: ask each prompt in claude.ai/Claude Desktop and ChatGPT, record which tool and widget appeared, and compare with the expected values. A prompt passes when the expected tool is called and its widget renders.

## Reflection: where generative UI helps and where a fixed UI is better
- **Helps:** open-ended questions ("how did we do last quarter?"), mixed requests that need a KPI + table + report, occasional tasks (imports, reports) where a dedicated screen would be overkill, and different clients with different widget support.
- **Fixed UI is better:** frequent, habitual flows (order entry), anything requiring precise, auditable input (draft submission, member removal confirmations), very high-frequency dashboards where a stable layout is faster to scan, and when a widget's content cannot be trusted to be readable by the model.
- **Rule of thumb:** let the model choose the *view*, keep the *actions* behind explicit, validated tools with confirmations.

## Resources (Step 19 only, Free tier)
- Neon project `morning-poetry-77865408`, branch `step-19` = `br-red-smoke-bdpeerk8` (parent `br-steep-shadow-bdzxu7bf` = Step 18), endpoint `ep-fancy-truth-bdc0vt67.c-8.us-east-2.aws.neon.tech`.
- KV `learn-mcp-step-19-cache` (`c072c3a452434e408c3f55945492941d`), staging `c448366ac199446c9f8408d28670a81a`, production `942334282aa549f49cfa9a56b2ee292a`.
- Queues `order-imports-19*`, `events-19*` (dev/staging/production + DLQs).
- Workflow `learn-mcp-step-19-sales-report*`, Durable Object `USER_STATE`, Worker `learn-mcp-step-19`.

## Known limitations
- Intent-to-widget selection is evaluated only by the eval set; no automated model run happened here.
- Widget rendering in real clients is unverified.
- Real client support for Tasks/Events/MCP Apps varies; the fallback tools still work.
