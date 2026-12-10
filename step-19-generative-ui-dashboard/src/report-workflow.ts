// Step 13: the generate_sales_report Workflow.
// Each stage is a named step whose result is saved, so a crash or redeploy resumes the
// run instead of rebuilding the report. Steps are written to be safe to retry.
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { forTenant } from "./tenant-db";
import { findMemberRole } from "./auth-db";
import {
  aggregateOrderRows,
  canReadMorePages,
  decideInputEvent,
  emptyTotals,
  isPageOverLimit,
  mergeTotals,
  resolveReportRange,
  summaryFromTotals,
  REPORT_PAGE_ORDERS,
  type InputEventPayload,
  type OrderItemRow,
  type ReportTotals,
} from "./report";

export type ReportParams = {
  reportId: string;
  year: number;
  // Optional: a multi-year report. Omitted means a single year (existing behavior).
  endYear?: number;
  orgId: string;
  userId: string;
  requestId: string;
};

export type ApprovalPayload = { approverUserId: string; approvedAt?: string };

// One approval event per run; a manager has a day to act.
export const REPORT_APPROVAL_TIMEOUT = "24 hours";
export const REPORT_APPROVAL_EVENT = "report-approved";

// Input requests (the Tasks input_required flow) use their own event and timeout.
export const REPORT_INPUT_EVENT = "report-input";
export const REPORT_INPUT_TIMEOUT = "24 hours";
// Unique for the task's lifetime: one range confirmation per report.
export const RANGE_CONFIRM_KEY = "confirm-range";
// A stale event is ignored and the run waits again; this bounds the loop.
const MAX_INPUT_ATTEMPTS = 5;

const STEP_OPTS = {
  retries: { limit: 5, delay: "10 seconds", backoff: "exponential" as const },
  timeout: "5 minutes",
} as const;

// Helpers for the range-confirmation state, kept small so they can be unit tested.
export async function requestRangeConfirmation(
  client: QueryRunner,
  input: { orgId: string; reportId: string; months: number; years: number },
): Promise<{ requested: boolean }> {
  const params = {
    mode: "form",
    message: `This report covers ${input.months} months (${input.years} year(s)). Confirm that you want to generate it.`,
    requestedSchema: {
      type: "object",
      properties: { confirm: { type: "boolean", title: "Generate this report?" } },
      required: ["confirm"],
    },
  };
  const res = await client.query(
    `UPDATE reports SET status = 'input_required', current_step = 'waiting for range confirmation',
       input_request = $3::jsonb, input_response = NULL, updated_at = now()
     WHERE org_id = $1 AND report_id = $2 AND status = 'running'
     RETURNING report_id`,
    [input.orgId, input.reportId, JSON.stringify({ key: RANGE_CONFIRM_KEY, method: "elicitation/create", params })],
  );
  return { requested: res.rows.length > 0 };
}

// Applied only while the request is still outstanding, so a late result cannot
// overwrite a newer state.
export async function clearRangeConfirmation(
  client: QueryRunner,
  input: { orgId: string; reportId: string; status: "running" | "refused" | "expired" | "cancelled" | "failed"; reason?: string },
): Promise<{ updated: boolean }> {
  const res = await client.query(
    `UPDATE reports SET status = $3, input_request = NULL, input_response = NULL,
       reason = $4, current_step = $3, updated_at = now()
     WHERE org_id = $1 AND report_id = $2 AND status = 'input_required'
     RETURNING report_id`,
    [input.orgId, input.reportId, input.status, input.reason ?? null],
  );
  return { updated: res.rows.length > 0 };
}

// A starter removed while the task waits must not continue. Lookup errors are
// reported as "unknown" and are never treated as proof of membership.
export type MembershipState = "member" | "removed" | "unknown";

export async function membershipState(lookup: () => Promise<{ role: string } | null>): Promise<MembershipState> {
  try {
    return (await lookup()) ? "member" : "removed";
  } catch {
    return "unknown";
  }
}

export async function starterMembership(lookup: () => Promise<{ role: string } | null>): Promise<MembershipState> {
  return membershipState(lookup);
}

// A minimal query surface so the finalize logic can be unit tested with a fake client.
export type QueryRunner = {
  query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>;
};

export type PublishDecision = { ok: true } | { ok: false; reason: string };

// Re-checked at publish time: approval can arrive long after the request that started
// the report, and roles may have changed since.
export type MemberLookup = (orgId: string, userId: string) => Promise<{ role: string } | null>;

export async function checkPublishAuthorization(
  lookup: MemberLookup,
  input: { orgId: string; starterUserId: string; approverUserId: string },
): Promise<PublishDecision> {
  const approver = await lookup(input.orgId, input.approverUserId);
  if (!approver) {
    return { ok: false, reason: "The approving user is no longer a member of this company." };
  }
  if (approver.role !== "admin" && approver.role !== "owner") {
    return { ok: false, reason: `The approving user's role is now "${approver.role}", so they may no longer publish reports.` };
  }
  const starter = await lookup(input.orgId, input.starterUserId);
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
    const resolved = resolveReportRange(p.year, p.endYear);
    if (!resolved.ok) {
      await step.do("mark-invalid-range", STEP_OPTS, async () =>
        forTenant(tenant, async (client) => {
          await client.query(
            `UPDATE reports SET status = 'failed', reason = $3, current_step = 'failed', updated_at = now()
             WHERE org_id = $1 AND report_id = $2 AND status IN ('running', 'preparing')`,
            [p.orgId, p.reportId, resolved.error],
          );
        }),
      );
      return { reportId: p.reportId, outcome: "failed", reason: resolved.error };
    }
    const { from, to, months, years, requiresConfirmation } = resolved.range;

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

    // A range over 12 months pauses the run for the user's answer. The event is
    // accepted only when its key matches the outstanding request (see decideInputEvent).
    if (requiresConfirmation) {
      const requested = await step.do("request-range-confirmation", STEP_OPTS, async () =>
        forTenant(tenant, (client) =>
          requestRangeConfirmation(client, { orgId: p.orgId, reportId: p.reportId, months, years }),
        ),
      );
      if (!requested.requested) return { reportId: p.reportId, outcome: "skipped" };

      let confirmed = false;
      for (let attempt = 0; attempt < MAX_INPUT_ATTEMPTS && !confirmed; attempt++) {
        let payload: InputEventPayload | null = null;
        try {
          const inputEvent = await step.waitForEvent<InputEventPayload>(`wait-for-range-confirmation-${attempt}`, {
            type: REPORT_INPUT_EVENT,
            timeout: REPORT_INPUT_TIMEOUT,
          });
          payload = inputEvent.payload;
        } catch {
          payload = null;
        }
        const decision = decideInputEvent(RANGE_CONFIRM_KEY, payload);
        if (decision.action === "timeout") {
          await step.do("mark-range-expired", STEP_OPTS, async () =>
            forTenant(tenant, (client) =>
              clearRangeConfirmation(client, {
                orgId: p.orgId,
                reportId: p.reportId,
                status: "expired",
                reason: "No confirmation was received within 24 hours.",
              }),
            ),
          );
          return { reportId: p.reportId, outcome: "expired" };
        }
        if (decision.action === "ignore") continue;
        if (decision.action === "decline") {
          await step.do("mark-range-refused", STEP_OPTS, async () =>
            forTenant(tenant, (client) =>
              clearRangeConfirmation(client, { orgId: p.orgId, reportId: p.reportId, status: "refused", reason: decision.reason }),
            ),
          );
          return { reportId: p.reportId, outcome: "refused", reason: decision.reason };
        }
        confirmed = true;
      }
      if (!confirmed) {
        await step.do("mark-range-unconfirmed", STEP_OPTS, async () =>
          forTenant(tenant, (client) =>
            clearRangeConfirmation(client, {
              orgId: p.orgId,
              reportId: p.reportId,
              status: "refused",
              reason: "No valid confirmation event was received.",
            }),
          ),
        );
        return { reportId: p.reportId, outcome: "refused" };
      }
      // Authority at run time: the starter may have been removed while waiting.
      // A failed lookup ("unknown") never continues the report.
      const starterState = await step.do("recheck-starter", STEP_OPTS, async () =>
        starterMembership(() => findMemberRole(p.orgId, p.userId)),
      );
      if (starterState !== "member") {
        const reason =
          starterState === "removed"
            ? "The user who started this report is no longer a member of this company."
            : "The membership of the user who started this report could not be verified, so the report was not continued.";
        await step.do("mark-starter-unavailable", STEP_OPTS, async () =>
          forTenant(tenant, (client) =>
            clearRangeConfirmation(client, {
              orgId: p.orgId,
              reportId: p.reportId,
              status: starterState === "removed" ? "cancelled" : "failed",
              reason,
            }),
          ),
        );
        return { reportId: p.reportId, outcome: starterState === "removed" ? "cancelled" : "failed", reason };
      }
      await step.do("resume-after-confirmation", STEP_OPTS, async () =>
        forTenant(tenant, (client) =>
          clearRangeConfirmation(client, { orgId: p.orgId, reportId: p.reportId, status: "running" }),
        ),
      );
    }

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
      const decision = await checkPublishAuthorization(findMemberRole, {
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


