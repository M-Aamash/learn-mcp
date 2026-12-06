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
  await client.query("COMMIT");
  console.log(`Seeded demo data into org ${orgId}`);
} catch (e) {
  await client.query("ROLLBACK");
  throw e;
} finally {
  client.release();
  await pool.end();
}
