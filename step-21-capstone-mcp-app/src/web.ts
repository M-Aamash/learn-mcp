// Step 21: the browser-facing SaaS surface (landing page and the workspace app).
// Server-rendered HTML from real Neon data; no hardcoded statistics.
import { env } from "cloudflare:workers";
import { auth } from "./auth";
import { authQuery } from "./auth-db";
import { forTenant } from "./tenant-db";
import { currentPeriod } from "./billing";

export function esc(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string));
}

const CSS = `
:root{--bg:#f6f7f9;--card:#fff;--fg:#111827;--muted:#6b7280;--line:#e5e7eb;--accent:#2563eb;--ok:#16a34a;--warn:#d97706;--bad:#dc2626;--radius:10px}
*{box-sizing:border-box}body{margin:0;font-family:ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;background:var(--bg);color:var(--fg);font-size:14px;line-height:1.5}
a{color:var(--accent);text-decoration:none}a:hover{text-decoration:underline}
.topbar{display:flex;align-items:center;gap:12px;padding:10px 18px;background:var(--card);border-bottom:1px solid var(--line);position:sticky;top:0;z-index:10}
.brand{font-weight:800;letter-spacing:-.02em;font-size:16px;color:var(--fg)}
.brand span{color:var(--accent)}
.search{flex:1;max-width:420px;padding:7px 10px;border:1px solid var(--line);border-radius:8px;background:#f9fafb;font-size:13px}
.layout{display:flex;min-height:calc(100vh - 50px)}
.sidebar{width:226px;flex:0 0 226px;background:var(--card);border-right:1px solid var(--line);padding:14px 10px}
.sidebar h4{margin:14px 8px 6px;font-size:11px;text-transform:uppercase;letter-spacing:.08em;color:var(--muted)}
.sidebar a{display:block;padding:6px 10px;border-radius:7px;color:var(--fg);font-size:13px}
.sidebar a:hover{background:#f3f4f6;text-decoration:none}
.sidebar a.on{background:#eff6ff;color:var(--accent);font-weight:600}
.main{flex:1;min-width:0;padding:18px 22px 40px}
.crumbs{color:var(--muted);font-size:12px;margin-bottom:4px}
.h1{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin:2px 0 16px}
.h1 h1{font-size:20px;margin:0}
.pill{font-size:11px;padding:2px 8px;border-radius:999px;background:#eff6ff;color:var(--accent);font-weight:600}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px;margin-bottom:16px}
.card{background:var(--card);border:1px solid var(--line);border-radius:var(--radius);padding:14px;box-shadow:0 1px 2px rgba(16,24,40,.04)}
.kpi .label{color:var(--muted);font-size:12px}.kpi .value{font-size:24px;font-weight:750;letter-spacing:-.02em}
.row2{display:grid;grid-template-columns:2fr 1fr;gap:12px}
@media(max-width:900px){.row2{grid-template-columns:1fr}.sidebar{display:none}.main{padding:14px}}
h3{margin:0 0 10px;font-size:13px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted)}
table{width:100%;border-collapse:collapse;font-size:13px}
th,td{text-align:left;padding:8px 6px;border-bottom:1px solid var(--line);vertical-align:top}
th{color:var(--muted);font-weight:600;font-size:11px;text-transform:uppercase;letter-spacing:.04em}
.table-wrap{overflow-x:auto}
.empty{padding:22px;text-align:center;color:var(--muted)}
.tag{display:inline-block;font-size:11px;font-weight:600;padding:2px 7px;border-radius:999px;background:#f3f4f6;color:var(--muted)}
.tag.ok{background:#ecfdf3;color:var(--ok)}.tag.warn{background:#fffbeb;color:var(--warn)}.tag.bad{background:#fef2f2;color:var(--bad)}
form.inline{display:flex;gap:8px;flex-wrap:wrap;align-items:end;margin:0 0 12px}
form.inline label{display:flex;flex-direction:column;font-size:12px;color:var(--muted);gap:4px}
input,select{padding:7px 9px;border:1px solid var(--line);border-radius:8px;font:inherit;background:#fff}
button{padding:8px 14px;border:0;border-radius:8px;background:var(--accent);color:#fff;font-weight:600;cursor:pointer}
button.ghost{background:#fff;color:var(--fg);border:1px solid var(--line)}
.hero{padding:64px 22px 40px;text-align:center;background:linear-gradient(180deg,#fff, var(--bg))}
.hero h1{font-size:40px;line-height:1.15;margin:0 auto 12px;max-width:760px;letter-spacing:-.03em}
.hero p{max-width:620px;margin:0 auto 22px;color:var(--muted);font-size:16px}
.cta{display:inline-flex;gap:10px;flex-wrap:wrap;justify-content:center}
.btn{display:inline-block;padding:10px 18px;border-radius:9px;background:var(--accent);color:#fff;font-weight:600}
.btn.secondary{background:#fff;color:var(--fg);border:1px solid var(--line)}
.section{padding:36px 22px;max-width:1080px;margin:0 auto}
.section h2{font-size:24px;margin:0 0 8px;letter-spacing:-.02em}
.section p.lead{color:var(--muted);max-width:720px}
.features{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:14px;margin-top:18px}
.feature{background:var(--card);border:1px solid var(--line);border-radius:var(--radius);padding:16px}
.feature h3{font-size:14px;text-transform:none;letter-spacing:0;color:var(--fg);margin-bottom:6px}
.price-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:14px;margin-top:18px}
.price{background:var(--card);border:1px solid var(--line);border-radius:var(--radius);padding:18px}
.price .amount{font-size:28px;font-weight:800;letter-spacing:-.03em}
.price ul{padding-left:18px;color:var(--muted)}
.faq details{background:var(--card);border:1px solid var(--line);border-radius:var(--radius);padding:12px 14px;margin-bottom:8px}
footer{border-top:1px solid var(--line);background:var(--card);padding:26px 22px;color:var(--muted);display:flex;gap:16px;flex-wrap:wrap;justify-content:space-between}
.notice{padding:10px 12px;border-radius:8px;background:#eff6ff;border:1px solid #bfdbfe;color:#1e40af;margin-bottom:12px}
`;

function page(title: string, body: string): Response {
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>${CSS}</style></head><body>${body}</body></html>`,
    { status: 200, headers: { "content-type": "text/html; charset=utf-8" } },
  );
}

// ---------------------------------------------------------------------------
// Public landing page
// ---------------------------------------------------------------------------

export function landingPage(): Response {
  return page(
    "Stockroom Inventory",
    `<div class="topbar"><div class="brand">Stockroom <span>Inventory</span></div><div style="flex:1"></div><a class="btn secondary" href="/sign-in">Sign In</a> <a class="btn" href="/sign-in">Get Started</a></div>
<section class="hero">
  <h1>Know your stock. Reorder in seconds. Approve with confidence.</h1>
  <p>An AI-native inventory and purchasing workspace for small distributors and retailers. Ask in plain language and the right screen appears - stock, suppliers, purchase orders and analytics.</p>
  <div class="cta"><a class="btn" href="/sign-in">Get Started</a><a class="btn secondary" href="/sign-in">Sign In</a></div>
</section>
<section class="section">
  <h2>A dashboard that answers the question you asked</h2>
  <p class="lead">Live stock levels, low-stock warnings, supplier information and purchase orders - all scoped to your company and rendered from your own data.</p>
  <div class="features">
    <div class="feature"><h3>Inventory management</h3><p>Products, stock levels, movements and reorder points with a full history of every change.</p></div>
    <div class="feature"><h3>Sales &amp; purchasing</h3><p>Customer orders, suppliers and purchase orders with manager approval and receiving.</p></div>
    <div class="feature"><h3>Analytics &amp; reporting</h3><p>Inventory value, movement trends and best-selling products from your real database.</p></div>
    <div class="feature"><h3>Team &amp; workspace</h3><p>Companies, roles and memberships, with strict isolation between workspaces.</p></div>
    <div class="feature"><h3>Works with Claude and ChatGPT</h3><p>The same tools are available over MCP, so changes made in chat show up in the dashboard and vice versa.</p></div>
  </div>
</section>
<section class="section">
  <h2>Simple, honest pricing</h2>
  <p class="lead">Start free. Upgrade only when your team needs more.</p>
  <div class="price-grid">
    <div class="price"><div>Free</div><div class="amount">$0</div><ul><li>100 tool calls / month</li><li>1 workspace</li></ul></div>
    <div class="price"><div>Pro</div><div class="amount">$29<span style="font-size:13px;color:var(--muted)">/mo</span></div><ul><li>2,000 tool calls / month</li><li>Priority support</li></ul></div>
    <div class="price"><div>Team</div><div class="amount">$99<span style="font-size:13px;color:var(--muted)">/mo</span></div><ul><li>10,000 tool calls / month</li><li>SSO on request</li></ul></div>
  </div>
  <p class="lead" style="margin-top:10px;font-size:12px">Prices are the server's plan design; no payment is collected in this deployment.</p>
</section>
<section class="section"><h2>FAQ</h2><div class="faq">
  <details><summary>How does the AI choose a screen?</summary><p>Each tool has a clear description and an MCP Apps widget; the model picks the tool that matches your question, and the widget renders the result.</p></details>
  <details><summary>Is my company's data separate?</summary><p>Yes. Every query is scoped to your company with PostgreSQL row-level security, and tokens are checked for this server only.</p></details>
  <details><summary>Do I need a paid plan to try it?</summary><p>No. The Free plan covers 100 tool calls per month.</p></details>
  <details><summary>Does it work in both Claude and ChatGPT?</summary><p>The server follows the standard MCP protocol; the fallback tools work where an extension is not supported yet.</p></details>
</div></section>
<footer><div>Stockroom Inventory - built for small distributors and retailers.</div><div><a href="/">Home</a> · <a href="/sign-in">Sign in</a> · <a href="/mcp">MCP endpoint</a> · Contact: owner email</div></footer>`,
  );
}

// ---------------------------------------------------------------------------
// Workspace app
// ---------------------------------------------------------------------------

type Nav = { section: string; label: string; view: string };
const NAV: Nav[] = [
  { section: "Overview", label: "Dashboard", view: "dashboard" },
  { section: "Overview", label: "Analytics", view: "analytics" },
  { section: "Sales", label: "Sales", view: "sales" },
  { section: "Sales", label: "Customer Orders", view: "orders" },
  { section: "Inventory", label: "Products", view: "products" },
  { section: "Inventory", label: "Stock Levels", view: "stock" },
  { section: "Inventory", label: "Stock Movements", view: "movements" },
  { section: "Inventory", label: "Low Stock", view: "low-stock" },
  { section: "Purchasing", label: "Suppliers", view: "suppliers" },
  { section: "Purchasing", label: "Purchase Orders", view: "purchase-orders" },
  { section: "Purchasing", label: "Reorder", view: "reorder" },
  { section: "AI & MCP", label: "MCP Tools", view: "mcp-tools" },
  { section: "Workspace", label: "Team", view: "team" },
  { section: "Workspace", label: "Billing", view: "billing" },
  { section: "Workspace", label: "Settings", view: "settings" },
];
const VIEWS = new Set(NAV.map((n) => n.view));

type Table = { title: string; columns: string[]; rows: Array<Record<string, unknown>> };

function tableHtml(t: Table): string {
  if (t.rows.length === 0) return `<div class="card"><h3>${esc(t.title)}</h3><div class="empty">No records yet.</div></div>`;
  return `<div class="card"><h3>${esc(t.title)}</h3><div class="table-wrap"><table><thead><tr>${t.columns.map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead><tbody>${t.rows
    .map((r) => `<tr>${t.columns.map((c) => `<td>${esc(r[c])}</td>`).join("")}</tr>`)
    .join("")}</tbody></table></div></div>`;
}

function kpi(label: string, value: unknown): string {
  return `<div class="card kpi"><div class="label">${esc(label)}</div><div class="value">${esc(value)}</div></div>`;
}

async function viewData(orgId: string, view: string): Promise<string> {
  return forTenant({ orgId }, async (client) => {
    const q = (sql: string, params: unknown[] = []) => client.query(sql, params);
    if (view === "analytics" || view === "dashboard") {
      const totals = await q(`SELECT COALESCE(SUM(oi.quantity*oi.unit_price),0)::float8 AS revenue, COUNT(DISTINCT o.order_id)::int AS orders FROM orders o JOIN order_items oi ON oi.org_id=o.org_id AND oi.order_id=o.order_id WHERE o.org_id=$1`, [orgId]);
      const stock = await q(`SELECT count(*)::int AS products, COALESCE(SUM(on_hand),0)::int AS units, COALESCE(SUM(on_hand*unit_cost),0)::float8 AS value, count(*) FILTER (WHERE on_hand<=reorder_at)::int AS low FROM stock_items WHERE org_id=$1`, [orgId]);
      const pos = await q(`SELECT count(*)::int AS open FROM purchase_orders WHERE org_id=$1 AND status IN ('pending_approval','approved','sent')`, [orgId]);
      const sup = await q(`SELECT count(*)::int AS suppliers FROM suppliers WHERE org_id=$1`, [orgId]);
      const t = totals.rows[0] as Row; const st = stock.rows[0] as Row; const po = pos.rows[0] as Row; const sp = sup.rows[0] as Row;
      const kpis = `<div class="grid">${kpi("Total products", st.products)}${kpi("Low stock items", st.low)}${kpi("Active suppliers", sp.suppliers)}${kpi("Open purchase orders", po.open)}${kpi("Inventory value", Number(st.value).toFixed(2))}${kpi("Revenue", Number(t.revenue).toFixed(2))}${kpi("Orders", t.orders)}</div>`;
      if (view === "analytics") {
        const monthly = await q(`SELECT to_char(date_trunc('month',o.order_date),'YYYY-MM') AS month, COUNT(DISTINCT o.order_id)::int AS orders, SUM(oi.quantity*oi.unit_price)::float8 AS revenue FROM orders o JOIN order_items oi ON oi.org_id=o.org_id AND oi.order_id=o.order_id WHERE o.org_id=$1 GROUP BY 1 ORDER BY 1`, [orgId]);
        const best = await q(`SELECT p.name AS product, SUM(oi.quantity)::int AS units, SUM(oi.quantity*oi.unit_price)::float8 AS revenue FROM order_items oi JOIN orders o ON o.org_id=oi.org_id AND o.order_id=oi.order_id JOIN products p ON p.org_id=oi.org_id AND p.product_id=oi.product_id WHERE oi.org_id=$1 GROUP BY p.name ORDER BY units DESC LIMIT 10`, [orgId]);
        return kpis + `<div class="row2">${tableHtml({ title: "Sales by month", columns: ["month", "orders", "revenue"], rows: monthly.rows as Row[] })}${tableHtml({ title: "Best-selling products", columns: ["product", "units", "revenue"], rows: best.rows as Row[] })}</div>`;
      }
      const movements = await q(`SELECT m.created_at::date::text AS date, p.name AS product, m.reason AS type, m.delta AS quantity FROM stock_movements m JOIN products p ON p.org_id=m.org_id AND p.product_id=m.product_id WHERE m.org_id=$1 ORDER BY m.created_at DESC LIMIT 8`, [orgId]);
      const low = await q(`SELECT p.name AS product, s.on_hand, s.reorder_at FROM stock_items s JOIN products p ON p.org_id=s.org_id AND p.product_id=s.product_id WHERE s.org_id=$1 AND s.on_hand<=s.reorder_at ORDER BY s.on_hand LIMIT 8`, [orgId]);
      const orderList = await q(`SELECT po.po_id, sup.name AS supplier, po.status, po.total::float8 AS total FROM purchase_orders po JOIN suppliers sup ON sup.org_id=po.org_id AND sup.supplier_id=po.supplier_id WHERE po.org_id=$1 ORDER BY po.created_at DESC LIMIT 8`, [orgId]);
      return kpis + `<div class="row2">${tableHtml({ title: "Inventory overview - recent movements", columns: ["date", "product", "type", "quantity"], rows: movements.rows as Row[] })}${tableHtml({ title: "Low stock", columns: ["product", "on_hand", "reorder_at"], rows: low.rows as Row[] })}</div><div style="margin-top:12px">${tableHtml({ title: "Purchase orders", columns: ["po_id", "supplier", "status", "total"], rows: orderList.rows as Row[] })}</div>`;
    }
    if (view === "products") {
      const r = await q(`SELECT p.product_id AS sku, p.name, COALESCE(c.name,'-') AS category, p.catalog_price::float8 AS selling_price, COALESCE(s.on_hand,0) AS stock, COALESCE(s.reorder_at,0) AS reorder_at FROM products p LEFT JOIN categories c ON c.org_id=p.org_id AND c.category_id=p.category_id LEFT JOIN stock_items s ON s.org_id=p.org_id AND s.product_id=p.product_id WHERE p.org_id=$1 ORDER BY p.name LIMIT 100`, [orgId]);
      return tableHtml({ title: "Products", columns: ["sku", "name", "category", "selling_price", "stock", "reorder_at"], rows: r.rows as Row[] });
    }
    if (view === "stock") {
      const r = await q(`SELECT p.name AS product, s.on_hand, s.reorder_at, s.unit_cost::float8 AS unit_cost, CASE WHEN s.on_hand<=0 THEN 'out' WHEN s.on_hand<=s.reorder_at THEN 'low' ELSE 'ok' END AS status FROM stock_items s JOIN products p ON p.org_id=s.org_id AND p.product_id=s.product_id WHERE s.org_id=$1 ORDER BY p.name LIMIT 100`, [orgId]);
      return tableHtml({ title: "Stock levels", columns: ["product", "on_hand", "reorder_at", "unit_cost", "status"], rows: r.rows as Row[] });
    }
    if (view === "movements") {
      const r = await q(`SELECT m.created_at::text AS date, p.name AS product, m.reason AS type, m.delta AS quantity FROM stock_movements m JOIN products p ON p.org_id=m.org_id AND p.product_id=m.product_id WHERE m.org_id=$1 ORDER BY m.created_at DESC LIMIT 100`, [orgId]);
      return tableHtml({ title: "Stock movements", columns: ["date", "product", "type", "quantity"], rows: r.rows as Row[] });
    }
    if (view === "low-stock" || view === "reorder") {
      const r = await q(`SELECT p.name AS product, s.on_hand, s.reorder_at, GREATEST(s.reorder_at*2 - s.on_hand, 0)::int AS suggested, COALESCE(sup.name,'-') AS supplier FROM stock_items s JOIN products p ON p.org_id=s.org_id AND p.product_id=s.product_id LEFT JOIN suppliers sup ON sup.org_id=s.org_id AND sup.supplier_id=s.supplier_id WHERE s.org_id=$1 AND s.on_hand<=s.reorder_at ORDER BY s.on_hand LIMIT 100`, [orgId]);
      return tableHtml({ title: view === "reorder" ? "Reorder suggestions" : "Low stock", columns: ["product", "on_hand", "reorder_at", "suggested", "supplier"], rows: r.rows as Row[] });
    }
    if (view === "suppliers") {
      const r = await q(`SELECT supplier_id, name, email, terms_days FROM suppliers WHERE org_id=$1 ORDER BY name LIMIT 100`, [orgId]);
      return tableHtml({ title: "Suppliers", columns: ["supplier_id", "name", "email", "terms_days"], rows: r.rows as Row[] });
    }
    if (view === "purchase-orders") {
      const r = await q(`SELECT po.po_id, sup.name AS supplier, po.status, po.total::float8 AS total, po.created_at::date::text AS created FROM purchase_orders po JOIN suppliers sup ON sup.org_id=po.org_id AND sup.supplier_id=po.supplier_id WHERE po.org_id=$1 ORDER BY po.created_at DESC LIMIT 100`, [orgId]);
      return tableHtml({ title: "Purchase orders", columns: ["po_id", "supplier", "status", "total", "created"], rows: r.rows as Row[] });
    }
    if (view === "sales" || view === "orders") {
      const r = await q(`SELECT o.order_id, c.name AS customer, o.order_date::text AS date, COUNT(oi.product_id)::int AS lines, SUM(oi.quantity*oi.unit_price)::float8 AS total FROM orders o JOIN customers c ON c.org_id=o.org_id AND c.customer_id=o.customer_id JOIN order_items oi ON oi.org_id=o.org_id AND oi.order_id=o.order_id WHERE o.org_id=$1 GROUP BY o.order_id, c.name, o.order_date ORDER BY o.order_date DESC LIMIT 100`, [orgId]);
      return tableHtml({ title: view === "sales" ? "Sales" : "Customer orders", columns: ["order_id", "customer", "date", "lines", "total"], rows: r.rows as Row[] });
    }
    if (view === "settings") {
      const r = await q(`SELECT currency, fiscal_year_start, sales_threshold, sales_target, product_terms FROM company_settings WHERE org_id=$1`, [orgId]);
      return tableHtml({ title: "Company settings", columns: ["currency", "fiscal_year_start", "sales_threshold", "sales_target", "product_terms"], rows: r.rows as Row[] });
    }
    return "";
  });
}

async function workspaceData(orgId: string, userId: string, view: string): Promise<string> {
  if (view === "team") {
    const members = await authQuery<Record<string, unknown>>(`SELECT u.name, u.email, m.role, m."createdAt"::text AS joined FROM member m JOIN "user" u ON u.id=m."userId" WHERE m."organizationId"=$1 ORDER BY m."createdAt"`, [orgId]);
    return tableHtml({ title: "Team", columns: ["name", "email", "role", "joined"], rows: members });
  }
  if (view === "billing") {
    const rows = await authQuery<Record<string, unknown>>(
      `SELECT p.plan_id, p.name, p.monthly_limit, p.price_cents, COALESCE(cp.status,'active') AS status
       FROM plans p LEFT JOIN company_plans cp ON cp.org_id=$1 AND cp.plan_id=p.plan_id
       WHERE p.plan_id = COALESCE((SELECT plan_id FROM company_plans WHERE org_id=$1),'free')`,
      [orgId],
    );
    const usageStub = (env as unknown as { USER_STATE: DurableObjectNamespace }).USER_STATE.get(
      (env as unknown as { USER_STATE: DurableObjectNamespace }).USER_STATE.idFromName(`org:${orgId}`),
    );
    const usage = await (usageStub as unknown as { getUsage: (p: string) => Promise<{ used: number }> }).getUsage(currentPeriod());
    const row = rows[0] ?? {};
    return `<div class="card"><h3>Billing</h3><p><strong>${esc(row.name ?? "Free")}</strong> · ${esc(row.status ?? "active")} · ${usage.used}/${esc(row.monthly_limit ?? 100)} calls used in ${esc(currentPeriod())}</p><p class="empty" style="text-align:left;padding:8px 0">Upgrade links and Stripe checkout are shown by the <code>get_my_plan</code> / <code>upgrade_plan</code> MCP tools. No payment is collected in this deployment.</p></div>`;
  }
  if (view === "mcp-tools") {
    const tools = ["list_inventory", "list_low_stock", "get_inventory_kpis", "get_purchase_order", "list_suppliers", "adjust_stock", "create_purchase_order", "approve_purchase_order", "receive_purchase_order", "create_product", "update_product", "delete_product", "create_order", "list_orders", "get_sales_summary", "get_kpi_summary", "get_sales_report_view", "start_sales_report", "get_report_status", "approve_report", "list_recent_events", "subscribe_events", "get_my_plan", "upgrade_plan", "list_my_companies"];
    return `<div class="card"><h3>MCP tools</h3><p>The same tools the dashboard uses are exposed over MCP at <code>/mcp</code> (authenticated with OAuth).</p><div style="display:flex;flex-wrap:wrap;gap:6px">${tools.map((t) => `<span class="tag">${esc(t)}</span>`).join("")}</div></div>`;
  }
  return "";
}

type Row = Record<string, unknown>;

function layout(input: { user: { name?: string | null; email?: string | null }; orgId: string; orgName: string; view: string; content: string }): string {
  const nav = ["Overview", "Sales", "Inventory", "Purchasing", "AI & MCP", "Workspace"]
    .map((section) => {
      const items = NAV.filter((n) => n.section === section);
      if (items.length === 0) return "";
      return `<h4>${esc(section)}</h4>` + items.map((n) => `<a href="/app?view=${n.view}" class="${n.view === input.view ? "on" : ""}">${esc(n.label)}</a>`).join("");
    })
    .join("");
  return `<header class="topbar"><div class="brand">Stockroom <span>Inventory</span></div><input class="search" placeholder="Search products, suppliers, orders…" aria-label="Global search" /><div style="flex:1"></div><span class="pill">${esc(input.orgName)}</span><span class="tag">${esc(input.user.email)}</span></header>
<div class="layout"><aside class="sidebar" aria-label="Main navigation"><h4>Workspace</h4><div style="padding:6px 10px;font-weight:700">${esc(input.orgName)}</div>${nav}</aside>
<main class="main"><div class="crumbs">Workspace / ${esc(input.orgName)} / ${esc(input.view)}</div><div class="h1"><h1>${esc(input.view === "dashboard" ? "Dashboard" : input.view.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()))}</h1><span class="pill">${esc(input.orgName)}</span><span class="tag">${esc(input.view)}</span></div>${input.content}</main></div>`;
}

export async function appPage(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) return Response.redirect(new URL("/sign-in", url).toString(), 302);
  const userId = session.user.id;
  const active = (session.user as { activeOrganizationId?: string | null }).activeOrganizationId ?? null;
  const orgId = active ?? (await authQuery<{ organizationId: string }>(`SELECT "organizationId" FROM member WHERE "userId"=$1 ORDER BY "createdAt" LIMIT 1`, [userId]))[0]?.organizationId;
  if (!orgId) return page("Workspace", layout({ user: session.user, orgId: "", orgName: "No workspace", view: "dashboard", content: `<div class="card"><div class="empty">Create or join a company first through sign-in.</div></div>` }));

  const viewParam = url.searchParams.get("view") ?? "dashboard";
  const view = VIEWS.has(viewParam) ? viewParam : "dashboard";
  const member = await authQuery<{ role: string }>(`SELECT role FROM member WHERE "userId"=$1 AND "organizationId"=$2 LIMIT 1`, [userId, orgId]);
  const org = await authQuery<{ name: string }>(`SELECT name FROM organization WHERE id=$1`, [orgId]);
  const orgName = org[0]?.name ?? orgId;

  let notice = "";
  if (request.method === "POST") {
    const form = await request.formData();
    const action = String(form.get("action") ?? "");
    try {
      if (action === "adjust_stock") {
        const productId = String(form.get("product_id") ?? "").slice(0, 100);
        const delta = Number(form.get("delta") ?? 0);
        if (!productId || !Number.isInteger(delta) || delta === 0) notice = `<div class="notice">Enter a product and a non-zero whole-number delta.</div>`;
        else {
          const changed = await forTenant({ orgId }, async (client) => {
            const r = await client.query(`UPDATE stock_items SET on_hand=GREATEST(0,on_hand+$3), updated_at=now() WHERE org_id=$1 AND product_id=$2 RETURNING on_hand`, [orgId, productId, delta]);
            if (r.rows.length === 0) return null;
            await client.query(`INSERT INTO stock_movements (org_id, movement_id, product_id, delta, reason, user_id) VALUES ($1,$2,$3,$4,'adjust',$5)`, [orgId, `mv-${crypto.randomUUID()}`, productId, delta, userId]);
            return (r.rows[0] as { on_hand: number }).on_hand;
          });
          notice = changed === null ? `<div class="notice">Product not found in this workspace.</div>` : `<div class="notice">Stock updated: ${esc(productId)} is now ${esc(changed)}.</div>`;
        }
      } else if (action === "add_supplier") {
        const name = String(form.get("name") ?? "").trim().slice(0, 200);
        if (!name) notice = `<div class="notice">Supplier name is required.</div>`;
        else {
          await forTenant({ orgId }, (client) => client.query(`INSERT INTO suppliers (org_id, supplier_id, name, terms_days) VALUES ($1,$2,$3,30) ON CONFLICT DO NOTHING`, [orgId, `sup-${crypto.randomUUID().slice(0, 8)}`, name]));
          notice = `<div class="notice">Supplier added.</div>`;
        }
      } else if (action === "add_product") {
        const productId = String(form.get("product_id") ?? "").slice(0, 64);
        const categoryId = String(form.get("category_id") ?? "").slice(0, 64);
        const name = String(form.get("name") ?? "").trim().slice(0, 200);
        const catalogPrice = Number(form.get("catalog_price") ?? NaN);
        if (!productId || !categoryId || !name || !Number.isFinite(catalogPrice) || catalogPrice < 0 || catalogPrice > 1000000) notice = `<div class="notice">Enter a product ID, a category ID, a name and a non-negative price.</div>`;
        else {
          const ok = await forTenant({ orgId }, async (client) => {
            const cat = await client.query(`SELECT 1 FROM categories WHERE org_id=$1 AND category_id=$2`, [orgId, categoryId]);
            if (cat.rows.length === 0) return false;
            const dup = await client.query(`SELECT 1 FROM products WHERE org_id=$1 AND product_id=$2`, [orgId, productId]);
            if (dup.rows.length > 0) return false;
            const nameDup = await client.query(`SELECT 1 FROM products WHERE org_id=$1 AND name=$2`, [orgId, name]);
            if (nameDup.rows.length > 0) return false;
            await client.query(`INSERT INTO products (org_id, product_id, category_id, name, catalog_price, description) VALUES ($1,$2,$3,$4,$5,NULL)`, [orgId, productId, categoryId, name, catalogPrice]);
            return true;
          });
          notice = ok ? `<div class="notice">Product ${esc(productId)} added.</div>` : `<div class="notice">Product ID or name already exists, or the category is unknown.</div>`;
        }
      } else notice = `<div class="notice">Unknown action.</div>`;
    } catch {
      notice = `<div class="notice">That action could not be completed.</div>`;
    }
  }

  const actions = `<div class="card" style="margin-bottom:12px"><h3>Quick actions</h3>
    <form class="inline" method="post" action="/app?view=${esc(view)}"><input type="hidden" name="action" value="adjust_stock" />
      <label>Product ID<input name="product_id" required maxlength="100" /></label>
      <label>Delta<input name="delta" type="number" required step="1" /></label>
      <button type="submit">Adjust stock</button></form>
    <form class="inline" method="post" action="/app?view=${esc(view)}"><input type="hidden" name="action" value="add_supplier" />
      <label>Supplier name<input name="name" required maxlength="200" /></label>
      <button type="submit">Add supplier</button></form>
    <form class="inline" method="post" action="/app?view=${esc(view)}"><input type="hidden" name="action" value="add_product" />
      <label>Product ID<input name="product_id" required maxlength="64" /></label>
      <label>Category ID<input name="category_id" required maxlength="64" /></label>
      <label>Name<input name="name" required maxlength="200" /></label>
      <label>Price<input name="catalog_price" type="number" required min="0" step="0.01" /></label>
      <button type="submit">Add product</button></form></div>`;

  const content = view === "team" || view === "billing" || view === "mcp-tools"
    ? await workspaceData(orgId, userId, view)
    : await viewData(orgId, view);

  return page(
    `Stockroom Inventory - ${view}`,
    layout({ user: session.user, orgId, orgName: `${orgName}${member[0]?.role ? ` (${member[0].role})` : ""}`, view, content: notice + actions + content }),
  );
}
