import { beforeAll, describe, expect, it } from "vitest";
import {
  aggregateOrderRows,
  canReadMorePages,
  canSendApproval,
  emptyTotals,
  isPageOverLimit,
  jsonBytes,
  MAX_PAGE_RESULT_BYTES,
  mergeTotals,
  REPORT_MAX_PAGES,
  summaryFromTotals,
  resolveReportRange,
  decideInputEvent,
} from "../src/report";
import {
  checkPublishAuthorization,
  finalizeReport,
  markApprovalTimeout,
  requestRangeConfirmation,
  clearRangeConfirmation,
  starterMembership,
  membershipState,
  RANGE_CONFIRM_KEY,
  type MemberLookup,
  type QueryRunner,
} from "../src/report-workflow";

// A tiny fake of the Neon client: records SQL and returns scripted rows.
function fakeClient(handler: (sql: string, params?: unknown[]) => Array<Record<string, unknown>>) {
  const calls: Array<{ sql: string; params?: unknown[] }> = [];
  const client: QueryRunner = {
    query: async (sql, params) => {
      calls.push({ sql, params });
      return { rows: handler(sql, params) };
    },
  };
  return { client, calls };
}

const ORG_A = "org-a-report-test";
const ORG_B = "org-b-report-test";
const APPROVER = "approver-report-test";
const STARTER = "starter-report-test";
const OUTSIDER = "outsider-report-test";

// In-memory membership directory for the publish-authorization tests.
const members = new Map<string, string>([
  [`${ORG_A}:${APPROVER}`, "admin"],
  [`${ORG_A}:${STARTER}`, "member"],
  [`${ORG_B}:${OUTSIDER}`, "admin"],
]);
const lookup: MemberLookup = async (orgId, userId) => {
  const role = members.get(`${orgId}:${userId}`);
  return role ? { role } : null;
};

beforeAll(() => {
  members.set(`${ORG_A}:${APPROVER}`, "admin");
  members.set(`${ORG_A}:${STARTER}`, "member");
  members.set(`${ORG_B}:${OUTSIDER}`, "admin");
});

describe("Step 13 report aggregates", () => {
  it("aggregates a page by order, month, product and customer", () => {
    const page = aggregateOrderRows(2, [
      { order_id: "o1", customer_id: "c1", month: "2026-01", product_id: "p1", quantity: "2", unit_price: "10.00" },
      { order_id: "o1", customer_id: "c1", month: "2026-01", product_id: "p2", quantity: 1, unit_price: 5 },
      { order_id: "o2", customer_id: "c2", month: "2026-02", product_id: "p1", quantity: "1", unit_price: "10.00" },
    ]);
    expect(page.orders).toBe(2);
    expect(page.revenue).toBe(35);
    expect(page.months).toEqual({
      "2026-01": { orders: 1, revenue: 25 },
      "2026-02": { orders: 1, revenue: 10 },
    });
    expect(page.products).toEqual({
      p1: { units: 3, revenue: 30 },
      p2: { units: 1, revenue: 5 },
    });
    expect(page.customers).toEqual({
      c1: { orders: 1, revenue: 25 },
      c2: { orders: 1, revenue: 10 },
    });
  });

  it("merging pages is order-independent and repeatable", () => {
    const p1 = aggregateOrderRows(1, [
      { order_id: "o1", customer_id: "c1", month: "2026-01", product_id: "p1", quantity: 1, unit_price: 10 },
    ]);
    const p2 = aggregateOrderRows(2, [
      { order_id: "o2", customer_id: "c2", month: "2026-01", product_id: "p1", quantity: 2, unit_price: 10 },
      { order_id: "o3", customer_id: "c1", month: "2026-03", product_id: "p2", quantity: 1, unit_price: 7 },
    ]);
    const ab = mergeTotals(p1, p2);
    const ba = mergeTotals(p2, p1);
    expect(ab).toEqual(ba);
    expect(ab).toEqual(mergeTotals(mergeTotals(emptyTotals(), p1), p2));
    expect(ab.orders).toBe(3);
    expect(ab.revenue).toBe(37);
    expect(ab.months["2026-01"]).toEqual({ orders: 2, revenue: 30 });
  });

  it("summary lists are sorted and deterministic", () => {
    const totals = mergeTotals(
      aggregateOrderRows(1, [{ order_id: "o1", customer_id: "c2", month: "2026-02", product_id: "p2", quantity: 1, unit_price: 1 }]),
      aggregateOrderRows(1, [{ order_id: "o2", customer_id: "c1", month: "2026-01", product_id: "p1", quantity: 1, unit_price: 1 }]),
    );
    const summary = summaryFromTotals(totals);
    expect(summary.by_month.map((m) => m.month)).toEqual(["2026-01", "2026-02"]);
    expect(summary.by_customer.map((c) => c.customer_id)).toEqual(["c1", "c2"]);
    expect(summary.by_product.map((p) => p.product_id)).toEqual(["p1", "p2"]);
  });
});

describe("Step 13 report limits", () => {
  it("keeps page results under the Workflow 1 MiB step-result limit", () => {
    expect(jsonBytes({ small: "x".repeat(1000) })).toBeLessThan(MAX_PAGE_RESULT_BYTES);
    expect(isPageOverLimit({ small: "x".repeat(1000) })).toBe(false);
    // 600 KiB of text is over the 512 KiB guard but still under Workflow's 1 MiB limit.
    const big = { blob: "x".repeat(600 * 1024) };
    expect(isPageOverLimit(big)).toBe(true);
    expect(jsonBytes(big)).toBeLessThan(1024 * 1024);
    // Worst case: a page of 200 orders with many distinct products stays under the guard.
    const rows = Array.from({ length: 200 }, (_, i) => ({
      order_id: `o${i}`, customer_id: `c${i}`, month: "2026-01", product_id: `p${i}`, quantity: 1, unit_price: 1,
    }));
    expect(isPageOverLimit(aggregateOrderRows(200, rows))).toBe(false);
  });

  it("caps the page loop below the free-plan step limit", () => {
    expect(canReadMorePages(REPORT_MAX_PAGES - 1)).toBe(true);
    expect(canReadMorePages(REPORT_MAX_PAGES)).toBe(false);
  });
});

describe("Step 13 publish authorization", () => {
  it("allows an admin approver while the starter is a member", async () => {
    await expect(
      checkPublishAuthorization(lookup, { orgId: ORG_A, starterUserId: STARTER, approverUserId: APPROVER }),
    ).resolves.toEqual({ ok: true });
  });

  it("refuses a demoted approver", async () => {
    members.set(`${ORG_A}:${APPROVER}`, "member");
    const decision = await checkPublishAuthorization(lookup, { orgId: ORG_A, starterUserId: STARTER, approverUserId: APPROVER });
    expect(decision.ok).toBe(false);
    if (!decision.ok) expect(decision.reason).toContain('role is now "member"');

    // With that decision the publish update is never attempted.
    const { client, calls } = fakeClient(() => [{ report_id: "rep-1" }]);
    const outcome = await finalizeReport(client, { orgId: ORG_A, reportId: "rep-1", approverUserId: APPROVER, decision });
    expect(outcome.outcome).toBe("refused");
    expect(calls.every((c) => !c.sql.includes("status = 'published'"))).toBe(true);
    expect(calls[0].sql).toContain("status = 'refused'");
    expect(calls[0].params?.[2]).toContain('role is now "member"');
    members.set(`${ORG_A}:${APPROVER}`, "admin");
  });

  it("refuses when the approver is no longer a member", async () => {
    const decision = await checkPublishAuthorization(lookup, { orgId: ORG_A, starterUserId: STARTER, approverUserId: "not-a-member" });
    expect(decision).toEqual({ ok: false, reason: "The approving user is no longer a member of this company." });
  });

  it("refuses when the starter was removed", async () => {
    members.delete(`${ORG_A}:${STARTER}`);
    const decision = await checkPublishAuthorization(lookup, { orgId: ORG_A, starterUserId: STARTER, approverUserId: APPROVER });
    expect(decision).toEqual({ ok: false, reason: "The user who started this report is no longer a member of this company." });
    // Restore for other tests.
    members.set(`${ORG_A}:${STARTER}`, "member");
  });

  it("refuses an approver from another company", async () => {
    const decision = await checkPublishAuthorization(lookup, { orgId: ORG_A, starterUserId: STARTER, approverUserId: OUTSIDER });
    expect(decision.ok).toBe(false);
  });
});

describe("Step 13 publish idempotency", () => {
  it("publishes once and skips a duplicate approval", async () => {
    let first = true;
    const { client, calls } = fakeClient((sql) => {
      if (!sql.includes("status = 'published'")) return [];
      if (first) {
        first = false;
        return [{ report_id: "rep-2" }];
      }
      return [];
    });
    const input = { orgId: ORG_A, reportId: "rep-2", approverUserId: APPROVER, decision: { ok: true } as const };
    expect((await finalizeReport(client, input)).outcome).toBe("published");
    expect((await finalizeReport(client, input)).outcome).toBe("skipped");
    expect(calls.length).toBe(2);
    // Both calls used the guarded update: a second event cannot publish twice.
    expect(calls.every((c) => c.sql.includes("AND status = 'awaiting_approval'"))).toBe(true);
  });

  it("marks a timed-out approval expired only while it still waits", async () => {
    let waiting = true;
    const { client } = fakeClient(() => {
      if (!waiting) return [];
      waiting = false;
      return [{ report_id: "rep-3" }];
    });
    await expect(markApprovalTimeout(client, { orgId: ORG_A, reportId: "rep-3" })).resolves.toEqual({ expired: true });
    await expect(markApprovalTimeout(client, { orgId: ORG_A, reportId: "rep-3" })).resolves.toEqual({ expired: false });
  });

  it("only sends approvals for reports that are waiting", () => {
    expect(canSendApproval("awaiting_approval")).toEqual({ ok: true });
    expect(canSendApproval("published").ok).toBe(false);
    expect(canSendApproval("refused").ok).toBe(false);
    expect(canSendApproval("expired").ok).toBe(false);
    expect(canSendApproval("failed").ok).toBe(false);
    expect(canSendApproval("running").ok).toBe(false);
  });
});

describe("Step 14 multi-year range", () => {
  it("keeps a single year exactly as before", () => {
    const res = resolveReportRange(2026);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.range.from).toBe("2026-01-01");
    expect(res.range.to).toBe("2027-01-01");
    expect(res.range.months).toBe(12);
    expect(res.range.requiresConfirmation).toBe(false);
  });

  it("treats exactly 12 months as no confirmation", () => {
    const res = resolveReportRange(2026, 2026);
    expect(res.ok && res.range.months).toBe(12);
    expect(res.ok && res.range.requiresConfirmation).toBe(false);
  });

  it("requires confirmation over 12 months", () => {
    const res = resolveReportRange(2026, 2027);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.range.months).toBe(24);
    expect(res.range.years).toBe(2);
    expect(res.range.from).toBe("2026-01-01");
    expect(res.range.to).toBe("2028-01-01");
    expect(res.range.requiresConfirmation).toBe(true);
  });

  it("rejects a reversed or out-of-range span", () => {
    expect(resolveReportRange(2027, 2026).ok).toBe(false);
    expect(resolveReportRange(1999).ok).toBe(false);
    expect(resolveReportRange(2026, 2101).ok).toBe(false);
  });
});

describe("Step 14 input event decisions", () => {
  it("accepts only an explicit confirmation for the outstanding key", () => {
    expect(decideInputEvent(RANGE_CONFIRM_KEY, { key: RANGE_CONFIRM_KEY, response: { action: "accept", content: { confirm: true } } }))
      .toEqual({ action: "accept" });
  });

  it("declines when the user declines or does not confirm", () => {
    expect(decideInputEvent(RANGE_CONFIRM_KEY, { key: RANGE_CONFIRM_KEY, response: { action: "decline" } }).action).toBe("decline");
    expect(decideInputEvent(RANGE_CONFIRM_KEY, { key: RANGE_CONFIRM_KEY, response: { action: "accept", content: { confirm: false } } }).action).toBe("decline");
    expect(decideInputEvent(RANGE_CONFIRM_KEY, { key: RANGE_CONFIRM_KEY, response: { action: "cancel" } }).action).toBe("decline");
  });

  it("ignores a stale or duplicate event with another key", () => {
    const res = decideInputEvent(RANGE_CONFIRM_KEY, { key: "confirm-range-old", response: { action: "accept", content: { confirm: true } } });
    expect(res.action).toBe("ignore");
  });

  it("reports a timeout when no event arrives", () => {
    expect(decideInputEvent(RANGE_CONFIRM_KEY, null)).toEqual({ action: "timeout" });
  });
});

describe("Step 14 range confirmation persistence", () => {
  function fakeClient(handler: (sql: string, params?: unknown[]) => Array<Record<string, unknown>>) {
    const calls: Array<{ sql: string; params?: unknown[] }> = [];
    const client: QueryRunner = { query: async (sql, params) => { calls.push({ sql, params }); return { rows: handler(sql, params) }; } };
    return { client, calls };
  }

  it("persists a unique outstanding request with an elicitation form", async () => {
    const { client, calls } = fakeClient(() => [{ report_id: "rep-1" }]);
    const res = await requestRangeConfirmation(client, { orgId: "org-a", reportId: "rep-1", months: 24, years: 2 });
    expect(res.requested).toBe(true);
    const stored = JSON.parse(String(calls[0].params?.[2]));
    expect(stored.key).toBe(RANGE_CONFIRM_KEY);
    expect(stored.method).toBe("elicitation/create");
    expect(stored.params.mode).toBe("form");
    expect(stored.params.requestedSchema.properties.confirm.type).toBe("boolean");
    expect(calls[0].sql).toContain("status = 'input_required'");
  });

  it("clears the request only while it is still outstanding", async () => {
    let waiting = true;
    const { client } = fakeClient(() => {
      if (!waiting) return [];
      waiting = false;
      return [{ report_id: "rep-1" }];
    });
    await expect(clearRangeConfirmation(client, { orgId: "org-a", reportId: "rep-1", status: "running" })).resolves.toEqual({ updated: true });
    await expect(clearRangeConfirmation(client, { orgId: "org-a", reportId: "rep-1", status: "running" })).resolves.toEqual({ updated: false });
  });

  it("re-checks the starter's membership and treats a failed lookup as unknown", async () => {
    await expect(starterMembership(async () => ({ role: "admin" }))).resolves.toBe("member");
    await expect(starterMembership(async () => null)).resolves.toBe("removed");
    // A lookup error must never look like membership.
    await expect(membershipState(async () => { throw new Error("database unavailable"); })).resolves.toBe("unknown");
    await expect(starterMembership(async () => { throw new Error("database unavailable"); })).resolves.toBe("unknown");
  });
});

