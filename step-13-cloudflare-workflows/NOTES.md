# Step 13 — Cloudflare Workflows: Notes

**Live `/mcp` URL:** `https://learn-mcp-step-13.aamashkhan118.workers.dev/mcp`

## Status
- **Local implementation:** complete (`generate_sales_report` Workflow, `start_sales_report`, `get_report_status`, `approve_report`).
- **Build/typecheck:** PASS (`npm run build`).
- **Automated tests:** PASS — full suite **12 files, 111/111 tests** against the Step 13 Neon branch (13 new Step 13 report tests + all Step 09–12 suites).
- **Provisioning:** complete (Step 13 resources only).
- **Migration 011:** applied to the Step 13 Neon branch (`neondb` and `dedicated_tenant`), RLS forced with tenant policy.
- **Deployment:** PASS on 2026-12-06. Worker `learn-mcp-step-13`, Version ID `b8483e63-588b-4733-9334-d6c577381791`. Workflow `learn-mcp-step-13-sales-report` created. D1 Better Auth migrations applied via `/migrate` (`ok:true`).
- **Live sanity:** unauthenticated `/mcp` 401; OAuth metadata 200; root 200.
- **Manual Claude/ChatGPT report run:** pending (needs a test account on Step 13's D1).
- **Commit/tag/push/submit:** NOT done.

## Step 13 resources
- Neon branch `step-13`: `br-curly-frog-bdgizsb3` (parent `br-gentle-feather-bdt21nm6` = Step 12), endpoint `ep-misty-feather-bdfju3kw.c-8.us-east-2.aws.neon.tech`.
- D1 `learn-mcp-step-13-auth`: `dc611ce1-9439-4530-940d-8e5ae34df132` (10th database, the account limit).
- KV `learn-mcp-step-13-cache`: `daa15480785a4621b6dba43466a6a145`.
- Queues `order-imports-13`, `order-imports-13-dlq`.
- Workflow `learn-mcp-step-13-sales-report` (binding `SALES_REPORT_WORKFLOW`).
- Worker `learn-mcp-step-13`.
- Secrets (names only, fresh values): `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `DATABASE_URL`, `CONNECTOR_DATABASE_URL`, `ENTERPRISE_DATABASE_URL`, `ENTERPRISE_CONNECTOR_DATABASE_URL`, `MIGRATE_SECRET`.

## Architecture
- Copied from Step 12. The MCP handler stays stateless; the Workflow runs in the same Worker.
- `SalesReportWorkflow` (`src/report-workflow.ts`) is bound as `SALES_REPORT_WORKFLOW`.
- Shared tenant DB routing moved to `src/tenant-db.ts` so tools and Workflow steps open Neon identically (`forTenant`: one transaction, `app.tenant_id` set locally, RLS enforced).
- Pure aggregation and limits live in `src/report.ts`.

## Workflow `generate_sales_report`
Params (the step 7 tenant envelope plus the report identity): `{ reportId, year, orgId, userId, requestId }`.

| Stage | Step name | What it does / saves |
| --- | --- | --- |
| Prepare | `prepare-report` | Sets `current_step = 'reading orders'` on the report row. |
| Read pages | `read-orders-<page>-<size>` | Keyset pages of 200 orders (`order_id > last`), aggregated in the step to month/product/customer maps. Read-only, so retries are safe. |
| Compute/save | `save-report` | Merges page totals, writes the sorted summary to `reports.summary`, status `awaiting_approval`. Upsert-style guarded update is idempotent. |
| Wait | `wait-for-approval` | `step.waitForEvent("report-approved", timeout 24 hours)`. A waiting instance uses no CPU and does not count toward concurrency limits. |
| Publish | `publish-report` | Re-checks the approver and starter in D1, then a guarded `UPDATE ... WHERE status = 'awaiting_approval'`. |
| Failure paths | `mark-too-large`, `mark-expired` | Status `failed` / `expired` with a clear reason. |

## Safeguards (requested)
1. **Step 12 Neon branch:** `br-gentle-feather-bdt21nm6` (verified: parent `br-cool-surf-bd2xgh2h` = Step 11). Step 13's branch will be created from it at provisioning time.
2. **D1 limit:** 9 D1 databases exist (Steps 04–12). Step 13's own D1 would be the 10th, exactly the account limit, so it is allowed but leaves no headroom for Step 14. Nothing was created.
3. **Worst-case step count:** one step per page plus ~10 fixed steps; `REPORT_MAX_PAGES = 900` keeps a run under the free-plan 1,024-step limit (900 pages = up to 180,000 orders).
4. **Step-result size:** pages return aggregates only. A page over 512 KiB (`MAX_PAGE_RESULT_BYTES`, half the 1 MiB limit) is not returned at all; the loop halves the page size and retries. At page size 1 a still-too-large page fails the report with a clear reason. The accumulated totals live in the run's state (100 MB free-plan limit), bounded in practice by the company's distinct customers and catalog products.
5. **Idempotent steps:** deterministic step names and order, read-only page steps, guarded report updates, and a publish update that only matches `awaiting_approval`.
6. **Approver re-check:** `checkPublishAuthorization` reads D1 at publish time and requires the approver to still be `admin`/`owner`.
7. **Starter re-check:** the same helper requires the starter to still be a member.
8. **Refused, never published:** on failure `finalizeReport` writes `status = 'refused'` with the reason and never runs the publish update.
9. **Tests:** aggregation, page-size guard, step cap, demoted approver, removed starter, foreign-company approver, duplicate approval, timeout, and approval eligibility. See `test/reports.test.ts`.

## Retry policy
`STEP_OPTS`: 5 retries, 10s initial delay, exponential backoff, 5-minute timeout per step. Retried steps are safe because of the idempotency above.

## MCP tools
- `start_sales_report` (write, rate-limited): records the report and creates the Workflow instance (`id = report_id`), returning the run ID immediately.
- `get_report_status` (read-only): the caller's company reports only; status, current step, error, and the summary once published.
- `approve_report` (write, admin/owner at request time): sends the approval event only for a report that is waiting.

## Migration 011 (`db/migrations/011_reports.sql`)
Additive: `reports` table (PK `(org_id, report_id)`), one index, grants to `step06_connector`, RLS enabled + forced with a tenant policy. Not applied anywhere yet.

## Resources required (approval before provisioning)
- Neon branch `step-13` from `br-gentle-feather-bdt21nm6`.
- D1 `learn-mcp-step-13-auth` (10th database, the account limit).
- KV `learn-mcp-step-13-cache`.
- Queues `order-imports-13`, `order-imports-13-dlq`.
- Workflow `learn-mcp-step-13-sales-report`.
- Worker `learn-mcp-step-13`.
- Secrets (names only): `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `DATABASE_URL`, `CONNECTOR_DATABASE_URL`, `ENTERPRISE_DATABASE_URL`, `ENTERPRISE_CONNECTOR_DATABASE_URL`, `MIGRATE_SECRET`.

## Remaining manual tasks
- Approve and provision the resources above; replace the placeholder IDs in `wrangler.toml`.
- Run migration 011 on the Step 13 Neon branch; run D1 `/migrate` after deploy.
- Deploy, then verify in Claude/ChatGPT: start a report, poll status, approve, and confirm publish only after approval.
- Verify the demoted-approver case end to end on the deployment (automated tests cover the authorization helper).
- Screenshots, tag `step-13-done`, submission.
