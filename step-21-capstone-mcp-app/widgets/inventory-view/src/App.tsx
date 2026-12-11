import { useEffect, useState } from "react";
import { connectApp, getErrorText, getStructured, type ToolResult } from "../../shared/mcp-app";

type View = "stock" | "reorder" | "po";
type StockRow = { product_id?: string; name?: string; supplier_name?: string; on_hand?: number; reorder_at?: number; unit_cost?: number; status?: string; suggested_quantity?: number };
type PoLine = { product_id?: string; quantity?: number; unit_cost?: number };
type Payload = {
  orgId?: string;
  view?: View;
  title?: string;
  items?: StockRow[];
  po?: { po_id?: string; supplier_name?: string; status?: string; total?: number; lines?: PoLine[] };
};

export function InventoryViewApp() {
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
        if (!sc) { setError("No inventory data received."); return; }
        setError(null);
        setData(sc);
      },
    });
  }, []);

  const items = Array.isArray(data?.items) ? data!.items! : [];
  const po = data?.po;

  return (
    <div className="widget">
      <h2>{data?.title ?? "Inventory"}</h2>
      <div className="subtle">Company-scoped data from Stockroom Inventory.</div>
      <div className="card">
        {loading && <div className="loading" role="status">Loading…</div>}
        {!loading && error && <div className="error" role="alert">{error}</div>}
        {!loading && !error && data?.view === "po" && po && (
          <>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
              <div style={{ fontWeight: 700 }}>{po.po_id}</div>
              <div className="subtle" style={{ margin: 0 }}>{po.supplier_name} · {po.status}</div>
            </div>
            <div className="table-wrap" style={{ marginTop: 8 }}>
              <table aria-label="Purchase order lines">
                <thead><tr><th>Product</th><th>Qty</th><th>Unit cost</th><th>Line total</th></tr></thead>
                <tbody>
                  {(po.lines ?? []).map((l, i) => (
                    <tr key={`${l.product_id}-${i}`}>
                      <td>{l.product_id}</td><td>{l.quantity}</td><td>{Number(l.unit_cost).toFixed(2)}</td>
                      <td>{(Number(l.quantity) * Number(l.unit_cost)).toFixed(2)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div style={{ marginTop: 8, fontWeight: 700 }}>Total: {Number(po.total ?? 0).toFixed(2)}</div>
          </>
        )}
        {!loading && !error && data?.view !== "po" && (
          items.length === 0 ? <div className="empty">Nothing to show.</div> : (
            <div className="table-wrap">
              <table aria-label="Stock levels">
                <thead>
                  <tr><th>Product</th><th>Supplier</th><th>On hand</th><th>Reorder at</th><th>Status</th>{data?.view === "reorder" && <th>Suggested</th>}</tr>
                </thead>
                <tbody>
                  {items.map((it, i) => (
                    <tr key={`${it.product_id}-${i}`}>
                      <td>{it.name ?? it.product_id}</td>
                      <td>{it.supplier_name ?? "—"}</td>
                      <td>{it.on_hand}</td>
                      <td>{it.reorder_at}</td>
                      <td style={{ color: it.status === "ok" ? "var(--success)" : it.status === "low" ? "var(--accent)" : "var(--danger)" }}>{it.status}</td>
                      {data?.view === "reorder" && <td>{it.suggested_quantity}</td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        )}
      </div>
    </div>
  );
}
