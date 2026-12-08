// Step 13: pure helpers for the generate_sales_report Workflow.
// A page step returns only aggregates (never raw orders), so its saved result stays small.

// Orders read per page step. 200 orders is small enough that a page's aggregate maps
// stay far under the 1 MiB step-result limit, and large enough to keep step counts low.
export const REPORT_PAGE_ORDERS = 200;
// Workflow steps per run are capped (1,024 on the Workers free plan). With one step
// per page plus ~10 fixed steps, 900 pages leaves headroom.
export const REPORT_MAX_PAGES = 900;
// We refuse a page result above half of the 1 MiB limit instead of risking a failed step.
export const MAX_PAGE_RESULT_BYTES = 512 * 1024;

export type MoneyBucket = { orders: number; revenue: number };
export type UnitBucket = { units: number; revenue: number };

export type ReportTotals = {
  orders: number;
  revenue: number;
  months: Record<string, MoneyBucket>;
  products: Record<string, UnitBucket>;
  customers: Record<string, MoneyBucket>;
};

export function emptyTotals(): ReportTotals {
  return { orders: 0, revenue: 0, months: {}, products: {}, customers: {} };
}

function addMoney(target: Record<string, MoneyBucket>, key: string, revenue: number, orders: number): void {
  const bucket = target[key] ?? { orders: 0, revenue: 0 };
  target[key] = { orders: bucket.orders + orders, revenue: Math.round((bucket.revenue + revenue) * 100) / 100 };
}

function addUnits(target: Record<string, UnitBucket>, key: string, units: number, revenue: number): void {
  const bucket = target[key] ?? { units: 0, revenue: 0 };
  target[key] = { units: bucket.units + units, revenue: Math.round((bucket.revenue + revenue) * 100) / 100 };
}

// Merge two aggregate sets. Merging is associative and commutative, so the total does
// not depend on page order and a replayed page cannot change the outcome.
export function mergeTotals(a: ReportTotals, b: ReportTotals): ReportTotals {
  const out: ReportTotals = {
    orders: a.orders + b.orders,
    revenue: Math.round((a.revenue + b.revenue) * 100) / 100,
    months: { ...a.months },
    products: { ...a.products },
    customers: { ...a.customers },
  };
  for (const [k, v] of Object.entries(b.months)) addMoney(out.months, k, v.revenue, v.orders);
  for (const [k, v] of Object.entries(b.products)) addUnits(out.products, k, v.units, v.revenue);
  for (const [k, v] of Object.entries(b.customers)) addMoney(out.customers, k, v.revenue, v.orders);
  return out;
}

export function jsonBytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).length;
}

export function isPageOverLimit(value: unknown, limit = MAX_PAGE_RESULT_BYTES): boolean {
  return jsonBytes(value) > limit;
}

export type ReportSummary = {
  totals: { orders: number; revenue: number };
  by_month: Array<{ month: string } & MoneyBucket>;
  by_product: Array<{ product_id: string } & UnitBucket>;
  by_customer: Array<{ customer_id: string } & MoneyBucket>;
};

// Convert the maps into sorted arrays so the saved report is deterministic.
export function summaryFromTotals(totals: ReportTotals): ReportSummary {
  return {
    totals: { orders: totals.orders, revenue: totals.revenue },
    by_month: Object.entries(totals.months).sort(([a], [b]) => a.localeCompare(b)).map(([month, v]) => ({ month, ...v })),
    by_product: Object.entries(totals.products).sort(([a], [b]) => a.localeCompare(b)).map(([product_id, v]) => ({ product_id, ...v })),
    by_customer: Object.entries(totals.customers).sort(([a], [b]) => a.localeCompare(b)).map(([customer_id, v]) => ({ customer_id, ...v })),
  };
}

// Worst-case step budget check: keep the page loop under the Workflow step limit.
export function canReadMorePages(pagesRead: number): boolean {
  return pagesRead < REPORT_MAX_PAGES;
}

export type ReportRange = {
  from: string;
  to: string;
  months: number;
  years: number;
  requiresConfirmation: boolean;
};

// One year is the normal report; anything longer asks the user to confirm first.
// The range is inclusive of both years and covers whole calendar years.
export function resolveReportRange(year: number, endYear?: number): { ok: true; range: ReportRange } | { ok: false; error: string } {
  const start = year;
  const end = endYear ?? year;
  if (!Number.isInteger(start) || start < 2000 || start > 2100) {
    return { ok: false, error: "year must be a whole year from 2000 to 2100." };
  }
  if (!Number.isInteger(end) || end < start || end > 2100) {
    return { ok: false, error: "end_year must be a whole year between year and 2100." };
  }
  const months = (end - start + 1) * 12;
  return {
    ok: true,
    range: {
      from: `${start}-01-01`,
      to: `${end + 1}-01-01`,
      months,
      years: end - start + 1,
      requiresConfirmation: months > 12,
    },
  };
}

export type InputEventPayload = {
  key?: string;
  // The elicitation answer. Only the fields this flow reads are typed.
  response?: { action?: string; content?: { confirm?: boolean } };
  eventId?: string;
};

export type InputDecision =
  | { action: "accept" }
  | { action: "decline"; reason: string }
  | { action: "ignore"; reason: string }
  | { action: "timeout" };

// The consumer-side guard: only the event matching the currently outstanding
// request key may move the Workflow on. A stale or duplicate event is ignored.
export function decideInputEvent(expectedKey: string, payload: InputEventPayload | null): InputDecision {
  if (payload === null) return { action: "timeout" };
  if (payload.key !== expectedKey) return { action: "ignore", reason: "The event key does not match the outstanding request." };
  const response = payload.response ?? {};
  if (response.action === "accept" && response.content?.confirm === true) return { action: "accept" };
  if (response.action === "accept") return { action: "decline", reason: "The extended range was not confirmed." };
  return { action: "decline", reason: "The extended range was declined." };
}

export type OrderItemRow = {
  order_id: string;
  customer_id: string;
  month: string;
  product_id: string;
  quantity: number | string;
  unit_price: number | string;
};

// Turn one page of joined order rows into aggregates. Per-order revenue is summed
// first so an order is counted once in its customer and month buckets.
export function aggregateOrderRows(orderCount: number, rows: OrderItemRow[]): ReportTotals {
  const t = emptyTotals();
  t.orders = orderCount;
  const orderRevenue = new Map<string, { customerId: string; month: string; revenue: number }>();
  for (const r of rows) {
    const qty = Number(r.quantity);
    const price = Number(r.unit_price);
    const revenue = Math.round(qty * price * 100) / 100;
    t.revenue = Math.round((t.revenue + revenue) * 100) / 100;
    addUnits(t.products, r.product_id, qty, revenue);
    const o = orderRevenue.get(r.order_id) ?? { customerId: r.customer_id, month: r.month, revenue: 0 };
    o.revenue = Math.round((o.revenue + revenue) * 100) / 100;
    orderRevenue.set(r.order_id, o);
  }
  for (const [, o] of orderRevenue) {
    addMoney(t.months, o.month, o.revenue, 1);
    addMoney(t.customers, o.customerId, o.revenue, 1);
  }
  return t;
}

// Approval is only meaningful while the report is waiting.
export function canSendApproval(status: string): { ok: true } | { ok: false; reason: string } {
  if (status === "awaiting_approval" || status === "approved") return { ok: true };
  if (status === "published") return { ok: false, reason: "This report is already published." };
  if (status === "refused") return { ok: false, reason: "This report was refused, so it cannot be approved." };
  if (status === "expired") return { ok: false, reason: "The approval window for this report has expired." };
  if (status === "failed") return { ok: false, reason: "This report failed to build, so it cannot be approved." };
  return { ok: false, reason: `This report is not waiting for approval (status: ${status}).` };
}
