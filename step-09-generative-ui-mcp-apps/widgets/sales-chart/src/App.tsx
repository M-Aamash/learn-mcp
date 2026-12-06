import { useEffect, useMemo, useState } from "react";
import { connectApp, getErrorText, getStructured, type ToolResult } from "../../shared/mcp-app";

type Row = Record<string, unknown>;
type Payload = { orgId?: string; group_by?: string; from_date?: string | null; to_date?: string | null; rows?: Row[] };

function labelFor(row: Row, groupBy: string): string {
  if (groupBy === "month") return String(row.month ?? "Unknown");
  if (groupBy === "product") return String(row.product_name ?? row.product_id ?? "Unknown");
  if (groupBy === "customer") return String(row.customer_name ?? row.customer_id ?? "Unknown");
  return String(row.month ?? row.product_name ?? row.customer_name ?? row.product_id ?? row.customer_id ?? "Unknown");
}

function valueFor(row: Row): number {
  const v = row.revenue ?? row.order_total ?? row.total ?? 0;
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function detailFor(row: Row, groupBy: string): string {
  if (groupBy === "month") return `${row.order_count ?? 0} orders`;
  if (groupBy === "product") return `${row.units_sold ?? 0} units`;
  if (groupBy === "customer") return `${row.order_count ?? 0} orders`;
  return "";
}

export function SalesChartApp() {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<Payload | null>(null);

  useEffect(() => {
    connectApp({
      onToolResult: (result: ToolResult) => {
        setLoading(false);
        const err = getErrorText(result);
        if (err) { setError(err); return; }
        const sc = getStructured<Payload>(result);
        if (!sc) { setError("No sales data received."); return; }
        setError(null);
        setData(sc);
      },
    });
  }, []);

  const rows = Array.isArray(data?.rows) ? data!.rows : [];
  const groupBy = String(data?.group_by ?? "month");
  const max = useMemo(() => Math.max(1, ...rows.map(valueFor)), [rows]);

  return (
    <div className="widget">
      <h2>Sales Summary</h2>
      <div className="subtle">
        Company-scoped sales by {groupBy}{data?.from_date || data?.to_date ? ` · ${data?.from_date ?? "…"} to ${data?.to_date ?? "…"}` : ""}.
      </div>
      <div className="card">
        {loading && <div className="loading" role="status">Loading sales summary…</div>}
        {!loading && error && <div className="error" role="alert">{error}</div>}
        {!loading && !error && rows.length === 0 && <div className="empty">No sales data found for the selected period.</div>}
        {!loading && !error && rows.length > 0 && (
          <div className="bar-chart" role="img" aria-label={`Sales chart grouped by ${groupBy}`}>
            {rows.map((row, i) => {
              const value = valueFor(row);
              const pct = Math.max(2, (value / max) * 100);
              return (
                <div className="bar-row" key={i}>
                  <div className="bar-label" title={labelFor(row, groupBy)}>{labelFor(row, groupBy)}</div>
                  <div className="bar-track"><div className="bar-fill" style={{ width: `${pct}%` }} /></div>
                  <div className="bar-value">
                    ${value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    <div style={{ fontSize: 11, color: "var(--muted)" }}>{detailFor(row, groupBy)}</div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
