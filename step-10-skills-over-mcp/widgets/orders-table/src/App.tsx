import { useEffect, useState } from "react";
import { connectApp, getErrorText, getStructured, type ToolResult } from "../../shared/mcp-app";

type Order = {
  order_id?: string;
  order_date?: string;
  customer_id?: string;
  customer_name?: string;
  line_count?: number | string;
  order_total?: number | string;
};
type OrdersPayload = { orgId?: string; orders?: Order[]; nextCursor?: string | null; hasMore?: boolean };

export function OrdersTableApp() {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<OrdersPayload | null>(null);

  useEffect(() => {
    connectApp({
      onToolResult: (result: ToolResult) => {
        setLoading(false);
        const err = getErrorText(result);
        if (err) { setError(err); return; }
        const sc = getStructured<OrdersPayload>(result);
        if (!sc) { setError("No order data received."); return; }
        setError(null);
        setData(sc);
      },
    });
    // If host never sends a result, keep loading state visible rather than blank.
  }, []);

  const orders = Array.isArray(data?.orders) ? data!.orders : [];

  return (
    <div className="widget">
      <h2>Recent Orders</h2>
      <div className="subtle">Company-scoped orders from Stockroom. Only data for your signed-in company is shown.</div>
      <div className="card">
        {loading && <div className="loading" role="status">Loading orders…</div>}
        {!loading && error && <div className="error" role="alert">{error}</div>}
        {!loading && !error && orders.length === 0 && <div className="empty">No orders found for this company.</div>}
        {!loading && !error && orders.length > 0 && (
          <>
            <div className="table-wrap">
              <table aria-label="Orders table">
                <thead>
                  <tr>
                    <th>Order</th>
                    <th>Date</th>
                    <th>Customer</th>
                    <th>Lines</th>
                    <th>Total</th>
                  </tr>
                </thead>
                <tbody>
                  {orders.map((o, i) => (
                    <tr key={String(o.order_id ?? i)}>
                      <td>{String(o.order_id ?? "—")}</td>
                      <td>{String(o.order_date ?? "—")}</td>
                      <td>{o.customer_name ? `${o.customer_name} (${o.customer_id ?? ""})` : String(o.customer_id ?? "—")}</td>
                      <td>{String(o.line_count ?? "—")}</td>
                      <td>{o.order_total != null ? `$${Number(o.order_total).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="subtle" style={{ marginTop: 10, marginBottom: 0 }}>
              Showing {orders.length} order{orders.length === 1 ? "" : "s"}{data?.hasMore ? " · more available (use cursor in tool call)" : ""}.
            </div>
          </>
        )}
      </div>
    </div>
  );
}
