import { useEffect, useMemo, useState } from "react";
import { connectApp, getErrorText, getStructured, type ToolResult } from "../../shared/mcp-app";

type Metric = { label?: string; value?: string | number; delta?: string | number; hint?: string };
type Payload = { orgId?: string; title?: string; metrics?: Metric[]; note?: string };

function fmt(v: string | number | undefined): string {
  if (typeof v === "number") return v.toLocaleString(undefined, { maximumFractionDigits: 2 });
  return String(v ?? "—");
}

export function KpiCardApp() {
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
        if (!sc) { setError("No KPI data received."); return; }
        setError(null);
        setData(sc);
      },
    });
  }, []);

  const metrics = useMemo(() => (Array.isArray(data?.metrics) ? data!.metrics! : []), [data]);

  return (
    <div className="widget">
      <h2>{data?.title ?? "Key metrics"}</h2>
      <div className="subtle">Company-scoped figures from Stockroom.</div>
      <div className="card">
        {loading && <div className="loading" role="status">Loading metrics…</div>}
        {!loading && error && <div className="error" role="alert">{error}</div>}
        {!loading && !error && metrics.length === 0 && <div className="empty">No metrics available.</div>}
        {!loading && !error && metrics.length > 0 && (
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))", gap: 10 }}>
            {metrics.map((m, i) => (
              <div key={`${m.label ?? "metric"}-${i}`} style={{ border: "1px solid var(--border)", borderRadius: "var(--radius)", padding: 10 }}>
                <div className="subtle" style={{ margin: 0 }}>{m.label ?? "Metric"}</div>
                <div style={{ fontSize: 22, fontWeight: 700 }}>{fmt(m.value)}</div>
                {m.delta !== undefined && <div style={{ color: Number(m.delta) >= 0 ? "var(--success)" : "var(--danger)", fontSize: 12 }}>{Number(m.delta) >= 0 ? "▲" : "▼"} {fmt(m.delta)}</div>}
                {m.hint && <div className="subtle" style={{ margin: 0 }}>{m.hint}</div>}
              </div>
            ))}
          </div>
        )}
        {data?.note && <div className="subtle" style={{ marginTop: 10, marginBottom: 0 }}>{data.note}</div>}
      </div>
    </div>
  );
}
