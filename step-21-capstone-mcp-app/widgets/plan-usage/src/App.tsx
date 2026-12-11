import { useEffect, useMemo, useState } from "react";
import { connectApp, getErrorText, getStructured, type ToolResult } from "../../shared/mcp-app";

type Payload = {
  orgId?: string;
  plan_id?: string;
  name?: string;
  status?: string;
  monthly_limit?: number;
  used?: number;
  period?: string;
  upgrade_url?: string;
};

export function PlanUsageApp() {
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
        if (!sc) { setError("No plan data received."); return; }
        setError(null);
        setData(sc);
      },
    });
  }, []);

  const limit = Number(data?.monthly_limit ?? 0);
  const used = Number(data?.used ?? 0);
  const pct = useMemo(() => (limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 0), [limit, used]);
  const atLimit = limit > 0 && used >= limit;

  return (
    <div className="widget">
      <h2>Your plan</h2>
      <div className="subtle">Usage is counted per company, this calendar month.</div>
      <div className="card">
        {loading && <div className="loading" role="status">Loading plan…</div>}
        {!loading && error && <div className="error" role="alert">{error}</div>}
        {!loading && !error && data && (
          <>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
              <div style={{ fontWeight: 700 }}>{data.name ?? data.plan_id}</div>
              <div className="subtle" style={{ margin: 0 }}>{data.status === "cancelled" ? "cancelled" : "active"} · {data.period}</div>
            </div>
            <div style={{ height: 10, background: "var(--border)", borderRadius: 999, marginTop: 10, overflow: "hidden" }} role="img" aria-label={`${used} of ${limit} calls used`}>
              <div style={{ width: `${pct}%`, height: "100%", background: atLimit ? "var(--danger)" : "var(--accent)" }} />
            </div>
            <div style={{ marginTop: 6 }}>{used} / {limit} calls used ({pct}%)</div>
            {atLimit && <div className="error" role="alert" style={{ textAlign: "left", padding: 8 }}>Monthly limit reached. Upgrade to continue.</div>}
            {data.upgrade_url && (
              <div style={{ marginTop: 10 }}>
                {/* A link only: the checkout page opens outside the chat, never inside the widget. */}
                <a href={data.upgrade_url} target="_blank" rel="noopener noreferrer">View plans and upgrade</a>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
