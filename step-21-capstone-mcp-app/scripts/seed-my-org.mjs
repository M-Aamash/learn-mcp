import { neonConfig, Pool } from "@neondatabase/serverless";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ws from "ws";

neonConfig.webSocketConstructor = ws;
const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function loadDatabaseUrl() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  for (const file of [".dev.vars", ".env.local", ".env"]) {
    try {
      const content = await readFile(path.resolve(__dirname, "..", file), "utf8");
      for (const line of content.split(/\r?\n/)) {
        const m = line.match(/^\s*DATABASE_URL\s*=\s*"?([^"]+)"?\s*$/);
        if (m) return m[1];
      }
    } catch {}
  }
  throw new Error("DATABASE_URL not set");
}

const orgId = process.argv[2];
if (!orgId) {
  console.error("Usage: node scripts/seed-my-org.mjs <org-id>");
  process.exit(1);
}

const pool = new Pool({ connectionString: await loadDatabaseUrl() });
const client = await pool.connect();
try {
  await client.query("BEGIN");
  // RLS is forced on business tables; this transaction acts as the target tenant.
  await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
  // Copy demo-org rows into target org, rewriting IDs to avoid conflicts.
  await client.query(`INSERT INTO customers (org_id, customer_id, name, email, city)
    SELECT $1, customer_id, name, email, city FROM customers WHERE org_id = 'demo-org'
    ON CONFLICT (org_id, customer_id) DO NOTHING`, [orgId]);
  await client.query(`INSERT INTO categories (org_id, category_id, name)
    SELECT $1, category_id, name FROM categories WHERE org_id = 'demo-org'
    ON CONFLICT (org_id, category_id) DO NOTHING`, [orgId]);
  await client.query(`INSERT INTO products (org_id, product_id, category_id, name, catalog_price)
    SELECT $1, product_id, category_id, name, catalog_price FROM products WHERE org_id = 'demo-org'
    ON CONFLICT (org_id, product_id) DO NOTHING`, [orgId]);
  await client.query(`INSERT INTO orders (org_id, order_id, customer_id, order_date)
    SELECT $1, order_id, customer_id, order_date FROM orders WHERE org_id = 'demo-org'
    ON CONFLICT (org_id, order_id) DO NOTHING`, [orgId]);
  await client.query(`INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
    SELECT $1, order_id, product_id, quantity, unit_price FROM order_items WHERE org_id = 'demo-org'
    ON CONFLICT (org_id, order_id, product_id) DO NOTHING`, [orgId]);

  // Inventory demo data (Step 21): suppliers, stock for every product, movements and one PO.
  await client.query(`INSERT INTO suppliers (org_id, supplier_id, name, email, terms_days) VALUES
    ($1, 'sup-northwind', 'Northwind Wholesale', 'orders@northwind.example', 30),
    ($1, 'sup-contoso', 'Contoso Supply', 'sales@contoso.example', 15)
    ON CONFLICT (org_id, supplier_id) DO NOTHING`, [orgId]);
  await client.query(`INSERT INTO stock_items (org_id, product_id, supplier_id, on_hand, reorder_at, unit_cost)
    SELECT $1, p.product_id, 'sup-northwind',
           CASE WHEN row_number() OVER (ORDER BY p.product_id) % 4 = 0 THEN 3 ELSE 14 END,
           5, ROUND(p.catalog_price * 0.6, 2)
    FROM products p WHERE p.org_id = $1
    ON CONFLICT (org_id, product_id) DO NOTHING`, [orgId]);
  await client.query(`INSERT INTO stock_movements (org_id, movement_id, product_id, delta, reason, user_id)
    SELECT $1, 'mv-seed-' || s.product_id, s.product_id, s.on_hand, 'adjust', 'seed'
    FROM stock_items s WHERE s.org_id = $1
    ON CONFLICT (org_id, movement_id) DO NOTHING`, [orgId]);
  await client.query(`INSERT INTO purchase_orders (org_id, po_id, supplier_id, status, total, created_by)
    VALUES ($1, 'po-demo-1', 'sup-northwind', 'pending_approval', 0, 'seed')
    ON CONFLICT (org_id, po_id) DO NOTHING`, [orgId]);
  await client.query(`INSERT INTO purchase_order_lines (org_id, po_id, product_id, quantity, unit_cost)
    SELECT $1, 'po-demo-1', s.product_id, 10, s.unit_cost
    FROM stock_items s WHERE s.org_id = $1
    ORDER BY s.product_id LIMIT 2
    ON CONFLICT (org_id, po_id, product_id) DO NOTHING`, [orgId]);
  await client.query(`UPDATE purchase_orders po SET total = (
      SELECT COALESCE(SUM(l.quantity * l.unit_cost), 0) FROM purchase_order_lines l
      WHERE l.org_id = po.org_id AND l.po_id = po.po_id)
    WHERE po.org_id = $1 AND po.po_id = 'po-demo-1'`, [orgId]);

  await client.query("COMMIT");
  console.log(`Seeded demo data into org ${orgId}`);
} catch (e) {
  await client.query("ROLLBACK");
  throw e;
} finally {
  client.release();
  await pool.end();
}
