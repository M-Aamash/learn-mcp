import { useEffect, useState } from "react";
import { connectApp, getErrorText, getStructured, type ToolResult } from "../../shared/mcp-app";
import { formatMoney, STAGES, taskViewOf, type ReportState } from "./state";

type TaskStatusPayload = { orgId?: string; reports?: ReportState[] };

const toneColor: Record<string, string> = {
  working: "var(--accent)",
  input_required: "var(--accent)",
  completed: "var(--success)",
  failed: "var(--danger)",
  cancelled: "var(--muted)",
};

const cardStyle = { marginBottom: 10 } as const;
const pillStyle = (tone: string) => ({
  display: "inline-block",
  padding: "2px 8px",
  borderRadius: 999,
  fontSize: 12,
  fontWeight: 600,
  color: toneColor[tone] ?? "var(--fg)",
  border: `1px solid ${toneColor[tone] ?? "var(--border)"}`,
});
const barsStyle = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))", gap: 8, marginTop: 10 } as const;

function Progress({ stage }: { stage: number }) {
  return (
    <ol aria-label="Report progress" style={{ listStyle: "none", padding: 0, margin: "10px 0 0", display: "flex", flexWrap: "wrap", gap: 8 }}>
      {STAGES.map((label, i) => {
        const done = i + 1 <= stage;
        return (
          <li key={label} aria-current={i + 1 === stage ? "step" : undefined} style={{ fontSize: 12, color: done ? "var(--fg)" : "var(--muted)" }}>
            <span aria-hidden="true">{done ? "●" : "○"} </span>
            {label}
          </li>
        );
      })}
    </ol>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div style={{ border: "1px solid var(--border)", borderRadius: "var(--radius)", padding: 8 }}>
      <div className="subtle" style={{ margin: 0 }}>{label}</div>
      <div style={{ fontWeight: 700 }}>{value}</div>
    </div>
  );
}

function ReportCard({ report }: { report: ReportState }) {
  const view = taskViewOf(report);
  const summary = report.summary;
  const months = Array.isArray(summary?.by_month) ? summary!.by_month! : [];
  const products = Array.isArray(summary?.by_product) ? summary!.by_product!.slice(0, 5) : [];
  const customers = Array.isArray(summary?.by_customer) ? summary!.by_customer!.slice(0, 5) : [];

  return (
    <section className="card" style={cardStyle} aria-label={`Report ${report.report_id ?? "unknown"}`}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
        <h3 style={{ margin: 0, fontSize: 14 }}>{report.report_id ?? "Report"}{report.year ? ` (${report.year})` : ""}</h3>
        <span style={pillStyle(view.tone)} role="status">{view.label}</span>
      </div>

      <p style={{ margin: "8px 0 0" }}>{view.detail}</p>
      {report.current_step && <div className="subtle" style={{ margin: "4px 0 0" }}>Current step: {report.current_step}{report.instance_status ? ` · Workflow: ${report.instance_status}` : ""}</div>}
      <Progress stage={view.stage} />

      {view.tone === "input_required" && report.input_request && (
        <div style={{ marginTop: 10, borderLeft: "3px solid var(--accent)", paddingLeft: 8 }} role="group" aria-label="Outstanding input request">
          <div style={{ fontWeight: 600 }}>Confirmation needed</div>
          <div>{report.input_request.message ?? "Please confirm to continue."}</div>
          <div className="subtle" style={{ margin: 0 }}>Request key: {report.input_request.key ?? "unknown"}</div>
        </div>
      )}

      {view.tone === "completed" && summary && (
        <div style={{ marginTop: 10 }}>
          <div style={barsStyle}>
            <Stat label="Orders" value={String(summary.totals?.orders ?? 0)} />
            <Stat label="Revenue" value={formatMoney(summary.totals?.revenue)} />
          </div>
          {months.length > 0 && (
            <div className="table-wrap" style={{ marginTop: 10 }}>
              <table aria-label="Revenue by month">
                <thead><tr><th>Month</th><th>Orders</th><th>Revenue</th></tr></thead>
                <tbody>
                  {months.map((m) => (
                    <tr key={m.month}><td>{m.month}</td><td>{m.orders}</td><td>{formatMoney(m.revenue)}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {products.length > 0 && (
            <div className="subtle" style={{ marginTop: 8 }}>
              Top products: {products.map((p) => `${p.product_id} (${p.units} units, ${formatMoney(p.revenue)})`).join("; ")}
            </div>
          )}
          {customers.length > 0 && (
            <div className="subtle" style={{ marginTop: 4 }}>
              Top customers: {customers.map((c) => `${c.customer_id} (${formatMoney(c.revenue)})`).join("; ")}
            </div>
          )}
        </div>
      )}

      {(view.tone === "failed" || view.tone === "cancelled") && (
        <div className="error" role="alert" style={{ textAlign: "left", padding: 8, marginTop: 8 }}>
          {report.reason ?? report.error ?? "No reason was recorded."}
        </div>
      )}
    </section>
  );
}

export function TaskStatusApp() {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<TaskStatusPayload | null>(null);

  useEffect(() => {
    connectApp({
      onToolResult: (result: ToolResult) => {
        setLoading(false);
        const err = getErrorText(result);
        if (err) { setError(err); return; }
        const sc = getStructured<TaskStatusPayload>(result);
        if (!sc) { setError("No report status received."); return; }
        setError(null);
        setData(sc);
      },
    });
  }, []);

  const reports = Array.isArray(data?.reports) ? data!.reports! : [];

  return (
    <div className="widget">
      <h2>Sales Report Status</h2>
      <div className="subtle">Company-scoped report tasks from Stockroom. Only your signed-in company's reports are shown.</div>
      {loading && <div className="loading" role="status" aria-live="polite">Loading report status…</div>}
      {!loading && error && <div className="error" role="alert">{error}</div>}
      {!loading && !error && reports.length === 0 && <div className="empty">No reports found for this company.</div>}
      {!loading && !error && reports.map((r, i) => <ReportCard key={r.report_id ?? i} report={r} />)}
    </div>
  );
}
