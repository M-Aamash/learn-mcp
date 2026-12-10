import { useEffect, useMemo, useState } from "react";
import { connectApp, getErrorText, getStructured, type ToolResult } from "../../shared/mcp-app";

type Column = { key: string; label?: string };
type Section = { title?: string; columns?: Column[]; rows?: Array<Record<string, unknown>> };
type Payload = { orgId?: string; title?: string; totals?: Record<string, string | number>; sections?: Section[]; note?: string };

function cell(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "number") return value.toLocaleString(undefined, { maximumFractionDigits: 2 });
  return String(value);
}

export function ReportViewApp() {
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
        if (!sc) { setError("No report data received."); return; }
        setError(null);
        setData(sc);
      },
    });
  }, []);

  const sections = useMemo(() => (Array.isArray(data?.sections) ? data!.sections! : []), [data]);
  const totals = useMemo(() => Object.entries(data?.totals ?? {}), [data]);

  return (
    <div className="widget">
      <h2>{data?.title ?? "Report"}</h2>
      <div className="subtle">Company-scoped report from Stockroom.</div>
      {loading && <div className="loading" role="status">Loading report…</div>}
      {!loading && error && <div className="error" role="alert">{error}</div>}
      {!loading && !error && totals.length > 0 && (
        <div className="card" style={{ marginBottom: 10 }}>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))", gap: 8 }}>
            {totals.map(([label, value]) => (
              <div key={label}>
                <div className="subtle" style={{ margin: 0 }}>{label.replace(/_/g, " ")}</div>
                <div style={{ fontWeight: 700 }}>{cell(value)}</div>
              </div>
            ))}
          </div>
        </div>
      )}
      {!loading && !error && sections.length === 0 && <div className="empty">No report sections.</div>}
      {!loading && !error && sections.map((section, si) => (
        <div className="card" key={`${section.title ?? "section"}-${si}`} style={{ marginBottom: 10 }}>
          {section.title && <h3 style={{ margin: "0 0 6px", fontSize: 14 }}>{section.title}</h3>}
          {(section.rows ?? []).length === 0 ? (
            <div className="empty">No rows.</div>
          ) : (
            <div className="table-wrap">
              <table aria-label={section.title ?? "Report section"}>
                <thead>
                  <tr>{(section.columns ?? []).map((c) => <th key={c.key}>{c.label ?? c.key}</th>)}</tr>
                </thead>
                <tbody>
                  {(section.rows ?? []).map((row, ri) => (
                    <tr key={ri}>{(section.columns ?? []).map((c) => <td key={c.key}>{cell(row[c.key])}</td>)}</tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ))}
      {data?.note && <div className="subtle">{data.note}</div>}
    </div>
  );
}
