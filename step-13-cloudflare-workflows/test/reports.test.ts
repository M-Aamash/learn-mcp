import { env } from "cloudflare:test";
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
} from "../src/report";
import {
  checkPublishAuthorization,
  finalizeReport,
  markApprovalTimeout,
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

beforeAll(async () => {
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS member (
      id TEXT PRIMARY KEY,
      organizationId TEXT NOT NULL,
      userId TEXT NOT NULL,
      role TEXT NOT NULL,
      createdAt TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
  ).run();
  const now = new Date().toISOString();
  const rows: Array<[string, string, string, string]> = [
    [`m1-${APPROVER}`, ORG_A, APPROVER, "admin"],
    [`m2-${STARTER}`, ORG_A, STARTER, "member"],
    [`m3-${OUTSIDER}`, ORG_B, OUTSIDER, "admin"],
  ];
  for (const [id, org, user, role] of rows) {
    await env.DB.prepare(
      `INSERT OR REPLACE INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)`,
    )
      .bind(id, org, user, role, now)
      .run();
  }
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
      checkPublishAuthorization(env.DB, { orgId: ORG_A, starterUserId: STARTER, approverUserId: APPROVER }),
    ).resolves.toEqual({ ok: true });
  });

  it("refuses a demoted approver", async () => {
    await env.DB.prepare(`UPDATE member SET role = 'member' WHERE userId = ? AND organizationId = ?`).bind(APPROVER, ORG_A).run();
    const decision = await checkPublishAuthorization(env.DB, { orgId: ORG_A, starterUserId: STARTER, approverUserId: APPROVER });
    expect(decision.ok).toBe(false);
    if (!decision.ok) expect(decision.reason).toContain('role is now "member"');

    // With that decision the publish update is never attempted.
    const { client, calls } = fakeClient(() => [{ report_id: "rep-1" }]);
    const outcome = await finalizeReport(client, { orgId: ORG_A, reportId: "rep-1", approverUserId: APPROVER, decision });
    expect(outcome.outcome).toBe("refused");
    expect(calls.every((c) => !c.sql.includes("status = 'published'"))).toBe(true);
    expect(calls[0].sql).toContain("status = 'refused'");
    expect(calls[0].params?.[2]).toContain('role is now "member"');
    await env.DB.prepare(`UPDATE member SET role = 'admin' WHERE userId = ? AND organizationId = ?`).bind(APPROVER, ORG_A).run();
  });

  it("refuses when the approver is no longer a member", async () => {
    const decision = await checkPublishAuthorization(env.DB, { orgId: ORG_A, starterUserId: STARTER, approverUserId: "not-a-member" });
    expect(decision).toEqual({ ok: false, reason: "The approving user is no longer a member of this company." });
  });

  it("refuses when the starter was removed", async () => {
    await env.DB.prepare(`DELETE FROM member WHERE userId = ? AND organizationId = ?`).bind(STARTER, ORG_A).run();
    const decision = await checkPublishAuthorization(env.DB, { orgId: ORG_A, starterUserId: STARTER, approverUserId: APPROVER });
    expect(decision).toEqual({ ok: false, reason: "The user who started this report is no longer a member of this company." });
    // Restore for other tests.
    await env.DB.prepare(
      `INSERT OR REPLACE INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'member', ?)`,
    ).bind(`m2-${STARTER}`, ORG_A, STARTER, new Date().toISOString()).run();
  });

  it("refuses an approver from another company", async () => {
    const decision = await checkPublishAuthorization(env.DB, { orgId: ORG_A, starterUserId: STARTER, approverUserId: OUTSIDER });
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
