// Step 13: the generate_sales_report Workflow.
// Each stage is a named step whose result is saved, so a crash or redeploy resumes the
// run instead of rebuilding the report. Steps are written to be safe to retry.
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { forTenant } from "./tenant-db";
import {
  aggregateOrderRows,
  canReadMorePages,
  emptyTotals,
  isPageOverLimit,
  mergeTotals,
  summaryFromTotals,
  REPORT_PAGE_ORDERS,
  type OrderItemRow,
  type ReportTotals,
} from "./report";

export type ReportParams = {
  reportId: string;
  year: number;
  orgId: string;
  userId: string;
  requestId: string;
};

export type ApprovalPayload = { approverUserId: string; approvedAt?: string };

// One approval event per run; a manager has a day to act.
export const REPORT_APPROVAL_TIMEOUT = "24 hours";
export const REPORT_APPROVAL_EVENT = "report-approved";

const STEP_OPTS = {
  retries: { limit: 5, delay: "10 seconds", backoff: "exponential" as const },
  timeout: "5 minutes",
} as const;

function yearWindow(year: number): { from: string; to: string } {
  return { from: `${year}-01-01`, to: `${year + 1}-01-01` };
}

// A minimal query surface so the finalize logic can be unit tested with a fake client.
export type QueryRunner = {
  query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>;
};

export type PublishDecision = { ok: true } | { ok: false; reason: string };

// Re-checked at publish time: approval can arrive long after the request that started
// the report, and roles may have changed since.
export async function checkPublishAuthorization(
  db: D1Database,
  input: { orgId: string; starterUserId: string; approverUserId: string },
): Promise<PublishDecision> {
  const approver = await db
    .prepare("SELECT role FROM member WHERE userId = ? AND organizationId = ?")
    .bind(input.approverUserId, input.orgId)
    .first<{ role: string }>();
  if (!approver) {
    return { ok: false, reason: "The approving user is no longer a member of this company." };
  }
  if (approver.role !== "admin" && approver.role !== "owner") {
    return { ok: false, reason: `The approving user's role is now "${approver.role}", so they may no longer publish reports.` };
  }
  const starter = await db
    .prepare("SELECT 1 AS present FROM member WHERE userId = ? AND organizationId = ?")
    .bind(input.starterUserId, input.orgId)
    .first<{ present: number }>();
  if (!starter) {
    return { ok: false, reason: "The user who started this report is no longer a member of this company." };
  }
  return { ok: true };
}

// The only place a report becomes published. The guarded UPDATE is what makes a
// duplicate approval safe: the second attempt matches no row and changes nothing.
export async function finalizeReport(
  client: QueryRunner,
  input: { orgId: string; reportId: string; approverUserId: string; decision: PublishDecision },
): Promise<{ outcome: "published" | "refused" | "skipped"; reason?: string }> {
  if (!input.decision.ok) {
    const refused = await client.query(
      `UPDATE reports SET status = 'refused', reason = $3, current_step = 'refused', updated_at = now()
       WHERE org_id = $1 AND report_id = $2 AND status = 'awaiting_approval'
       RETURNING report_id`,
      [input.orgId, input.reportId, input.decision.reason],
    );
    return refused.rows.length > 0
      ? { outcome: "refused", reason: input.decision.reason }
      : { outcome: "skipped" };
  }
  const published = await client.query(
    `UPDATE reports SET status = 'published', current_step = 'published',
       approver_user_id = $3, approved_at = now(), published_at = now(), updated_at = now()
     WHERE org_id = $1 AND report_id = $2 AND status = 'awaiting_approval'
     RETURNING report_id`,
    [input.orgId, input.reportId, input.approverUserId],
  );
  return published.rows.length > 0 ? { outcome: "published" } : { outcome: "skipped" };
}

// Approval window closed: mark it expired only if it is still waiting.
export async function markApprovalTimeout(
  client: QueryRunner,
  input: { orgId: string; reportId: string },
): Promise<{ expired: boolean }> {
  const res = await client.query(
    `UPDATE reports SET status = 'expired', reason = 'No approval was received within 24 hours.',
       current_step = 'expired', updated_at = now()
     WHERE org_id = $1 AND report_id = $2 AND status = 'awaiting_approval'
     RETURNING report_id`,
    [input.orgId, input.reportId],
  );
  return { expired: res.rows.length > 0 };
}

export class SalesReportWorkflow extends WorkflowEntrypoint<Env, ReportParams> {
  async run(event: Readonly<WorkflowEvent<ReportParams>>, step: WorkflowStep): Promise<unknown> {
    const p = event.payload;
    const tenant = { orgId: p.orgId };
    const { from, to } = yearWindow(p.year);

    await step.do("prepare-report", STEP_OPTS, async () =>
      forTenant(tenant, async (client) => {
        const res = await client.query(
          `UPDATE reports SET current_step = 'reading orders', updated_at = now()
           WHERE org_id = $1 AND report_id = $2 AND status = 'running' RETURNING report_id`,
          [p.orgId, p.reportId],
        );
        return { prepared: res.rows.length > 0 };
      }),
    );

    let totals: ReportTotals = emptyTotals();
    let after = "";
    let pageSize = REPORT_PAGE_ORDERS;
    let pages = 0;
    let done = false;
    let overflow = false;

    while (!done && !overflow) {
      if (!canReadMorePages(pages)) {
        overflow = true;
        break;
      }
      // Step names include the page counter and page size, so replays follow exactly the
      // same sequence of saved steps and never re-read a page that already finished.
      const page = await step.do(`read-orders-${pages}-${pageSize}`, STEP_OPTS, async () =>
        forTenant(tenant, async (client) => {
          const ids = await client.query(
            `SELECT order_id FROM orders
             WHERE org_id = $1 AND order_date >= $2::date AND order_date < $3::date AND order_id > $4
             ORDER BY order_id LIMIT $5`,
            [p.orgId, from, to, after, pageSize],
          );
          const orderIds = ids.rows.map((r) => String((r as { order_id: string }).order_id));
          if (orderIds.length === 0) {
            return { totals: emptyTotals(), lastOrderId: null as string | null, pageOrders: 0, tooBig: false };
          }
          const rows = await client.query(
            `SELECT o.order_id, o.customer_id, to_char(o.order_date, 'YYYY-MM') AS month,
                    oi.product_id, oi.quantity, oi.unit_price
             FROM orders o
             JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
             WHERE o.org_id = $1 AND o.order_id = ANY($2::text[])
             ORDER BY o.order_id, oi.product_id`,
            [p.orgId, orderIds],
          );
          const pageTotals = aggregateOrderRows(orderIds.length, rows.rows as OrderItemRow[]);
          const tooBig = isPageOverLimit(pageTotals);
          return {
            // Never hand a too-big object back as a step result: that is exactly the
            // 1 MiB limit we are guarding. The caller halves the page instead.
            totals: tooBig ? emptyTotals() : pageTotals,
            lastOrderId: orderIds[orderIds.length - 1],
            pageOrders: orderIds.length,
            tooBig,
          };
        }),
      );

      pages++;
      if (page.tooBig) {
        if (pageSize <= 1) {
          overflow = true;
          break;
        }
        pageSize = Math.max(1, Math.floor(pageSize / 2));
        continue;
      }
      totals = mergeTotals(totals, page.totals);
      if (page.pageOrders < pageSize) done = true;
      else after = page.lastOrderId ?? "";
    }

    if (overflow) {
      await step.do("mark-too-large", STEP_OPTS, async () =>
        forTenant(tenant, async (client) => {
          await client.query(
            `UPDATE reports SET status = 'failed', reason = $3, current_step = 'failed', updated_at = now()
             WHERE org_id = $1 AND report_id = $2 AND status = 'running'`,
            [
              p.orgId,
              p.reportId,
              `This year has too much data for one report (over ${REPORT_PAGE_ORDERS} orders per page after splitting, or too many pages). Narrow the year or contact support.`,
            ],
          );
        }),
      );
      return { reportId: p.reportId, outcome: "failed", reason: "report too large" };
    }

    const saved = await step.do("save-report", STEP_OPTS, async () => {
      const summary = summaryFromTotals(totals);
      return forTenant(tenant, async (client) => {
        const res = await client.query(
          `UPDATE reports SET summary = $3::jsonb, status = 'awaiting_approval',
             current_step = 'waiting for approval', updated_at = now()
           WHERE org_id = $1 AND report_id = $2 AND status = 'running' RETURNING report_id`,
          [p.orgId, p.reportId, JSON.stringify(summary)],
        );
        return { saved: res.rows.length > 0 };
      });
    });
    if (!saved.saved) return { reportId: p.reportId, outcome: "skipped" };

    let approval: ApprovalPayload | null = null;
    try {
      const approvalEvent = await step.waitForEvent<ApprovalPayload>("wait-for-approval", {
        type: REPORT_APPROVAL_EVENT,
        timeout: REPORT_APPROVAL_TIMEOUT,
      });
      approval = approvalEvent.payload;
    } catch {
      await step.do("mark-expired", STEP_OPTS, async () =>
        forTenant(tenant, async (client) => markApprovalTimeout(client, { orgId: p.orgId, reportId: p.reportId })),
      );
      return { reportId: p.reportId, outcome: "expired" };
    }

    return step.do("publish-report", STEP_OPTS, async () => {
      const approverUserId = approval?.approverUserId;
      if (!approverUserId) {
        return forTenant(tenant, async (client) => {
          const res = await client.query(
            `UPDATE reports SET status = 'refused', reason = $3, current_step = 'refused', updated_at = now()
             WHERE org_id = $1 AND report_id = $2 AND status = 'awaiting_approval'`,
            [p.orgId, p.reportId, "The approval event did not identify an approver."],
          );
          return { outcome: "refused", updated: (res as { rows: unknown[] }).rows.length };
        });
      }
      const decision = await checkPublishAuthorization(this.env.DB, {
        orgId: p.orgId,
        starterUserId: p.userId,
        approverUserId,
      });
      return forTenant(tenant, async (client) =>
        finalizeReport(client, { orgId: p.orgId, reportId: p.reportId, approverUserId, decision }),
      );
    });
  }
}
