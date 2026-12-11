import { useState } from "react";
import { getApp, getErrorText, getStructured, type ToolResult } from "../../shared/mcp-app";

type Item = { product_id: string; quantity: string };
type CreateResult = { ok?: boolean; order_id?: string; item_count?: number; orgId?: string; error?: string };

function today() {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function validate(orderId: string, customerId: string, orderDate: string, items: Item[]): string | null {
  if (!orderId.trim()) return "Order ID is required.";
  if (!/^[A-Za-z0-9_-]+$/.test(orderId.trim())) return "Order ID may only contain letters, numbers, _ and -.";
  if (orderId.trim().length > 64) return "Order ID must be 64 characters or fewer.";
  if (!customerId.trim()) return "Customer ID is required.";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(orderDate)) return "Order date must be YYYY-MM-DD.";
  if (items.length < 1) return "At least one line item is required.";
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (!it.product_id.trim()) return `Item ${i + 1}: Product ID is required.`;
    const qty = Number(it.quantity);
    if (!Number.isInteger(qty) || qty < 1 || qty > 10000) return `Item ${i + 1}: Quantity must be a whole number between 1 and 10000.`;
  }
  return null;
}

export function OrderFormApp() {
  const [orderId, setOrderId] = useState("");
  const [customerId, setCustomerId] = useState("");
  const [orderDate, setOrderDate] = useState(today());
  const [items, setItems] = useState<Item[]>([{ product_id: "", quantity: "1" }]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const updateItem = (idx: number, patch: Partial<Item>) => {
    setItems((prev) => prev.map((it, i) => (i === idx ? { ...it, ...patch } : it)));
  };
  const addItem = () => setItems((prev) => [...prev, { product_id: "", quantity: "1" }]);
  const removeItem = (idx: number) => setItems((prev) => prev.length === 1 ? prev : prev.filter((_, i) => i !== idx));

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (pending) return; // duplicate-submit guard
    setError(null);
    setSuccess(null);
    const validationError = validate(orderId, customerId, orderDate, items);
    if (validationError) { setError(validationError); return; }

    const args = {
      order_id: orderId.trim(),
      customer_id: customerId.trim(),
      order_date: orderDate,
      items: items.map((it) => ({ product_id: it.product_id.trim(), quantity: Number(it.quantity) })),
    };

    setPending(true);
    try {
      const app = getApp();
      // Ensure app is connected before calling tools through host.
      if (!(app as any).isConnected?.()) {
        await app.connect().catch(() => undefined);
      }
      const result = await app.callServerTool({ name: "create_order", arguments: args }) as ToolResult;
      const err = getErrorText(result);
      if (err) { setError(err); return; }
      const sc = getStructured<CreateResult>(result);
      if (sc?.ok) {
        setSuccess(`Order ${sc.order_id ?? args.order_id} created with ${sc.item_count ?? args.items.length} item(s).`);
        setOrderId("");
        setItems([{ product_id: "", quantity: "1" }]);
      } else {
        const text = result.content?.find((c) => c.type === "text")?.text;
        setError(text || "Order was not created. Please check the details and try again.");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create order.");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="widget">
      <h2>Create Order</h2>
      <div className="subtle">Creates an order in your signed-in company. Tenant is resolved from your authenticated session; no company/user IDs are sent by this form.</div>
      <form className="card" onSubmit={onSubmit} noValidate>
        <div className="row">
          <div className="field">
            <label htmlFor="order_id">Order ID *</label>
            <input id="order_id" value={orderId} onChange={(e) => setOrderId(e.target.value)} placeholder="ORD-1001" autoComplete="off" />
          </div>
          <div className="field">
            <label htmlFor="customer_id">Customer ID *</label>
            <input id="customer_id" value={customerId} onChange={(e) => setCustomerId(e.target.value)} placeholder="CUST-001" autoComplete="off" />
          </div>
          <div className="field">
            <label htmlFor="order_date">Order date *</label>
            <input id="order_date" type="date" value={orderDate} onChange={(e) => setOrderDate(e.target.value)} />
          </div>
        </div>

        <div style={{ marginBottom: 8, fontSize: 12, color: "var(--muted)" }}>Line items</div>
        {items.map((it, idx) => (
          <div className="row" key={idx} style={{ alignItems: "end", marginBottom: 8 }}>
            <div className="field" style={{ marginBottom: 0 }}>
              <label htmlFor={`product_${idx}`}>Product ID *</label>
              <input id={`product_${idx}`} value={it.product_id} onChange={(e) => updateItem(idx, { product_id: e.target.value })} placeholder="PROD-001" autoComplete="off" />
            </div>
            <div className="field" style={{ marginBottom: 0 }}>
              <label htmlFor={`qty_${idx}`}>Quantity *</label>
              <input id={`qty_${idx}`} type="number" min={1} max={10000} value={it.quantity} onChange={(e) => updateItem(idx, { quantity: e.target.value })} />
            </div>
            <div className="field" style={{ marginBottom: 0 }}>
              <button type="button" className="secondary" onClick={() => removeItem(idx)} disabled={items.length === 1 || pending}>Remove</button>
            </div>
          </div>
        ))}
        <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
          <button type="button" className="secondary" onClick={addItem} disabled={pending}>Add item</button>
          <button type="submit" disabled={pending}>{pending ? "Creating…" : "Create order"}</button>
        </div>

        {error && <div className="msg error" role="alert">{error}</div>}
        {success && <div className="msg success" role="status">{success}</div>}
      </form>
    </div>
  );
}
