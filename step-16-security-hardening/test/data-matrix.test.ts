import { env, SELF } from "cloudflare:test";
import { SignJWT, importJWK } from "jose";
import { Pool, neonConfig } from "@neondatabase/serverless";
import { beforeAll, describe, expect, it } from "vitest";
import { firstRow } from "./pg";

neonConfig.poolQueryViaFetch = true;

type JsonRpc = {
  result?: {
    content?: Array<{ text?: string }>;
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
  };
};

const meta = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientInfo": { name: "step-06-matrix", version: "1.0.0" },
  "io.modelcontextprotocol/clientCapabilities": {},
};
const MCP_URL = "http://localhost/mcp";
const RESOURCE = "http://localhost:8787/mcp";
const ISSUER = "http://localhost:8787/api/auth";

let privateKey: CryptoKey | Uint8Array;
let keyAlg = "EdDSA";
let keyId: string | undefined;

async function rpc(method: string, params: Record<string, unknown>, id: number, name?: string, token?: string) {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    host: "localhost",
    "MCP-Protocol-Version": "2026-07-28",
    "Mcp-Method": method,
  };
  if (name) headers["Mcp-Name"] = name;
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await SELF.fetch(MCP_URL, {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params: { ...params, _meta: meta } }),
  });
  const body = (await response.json().catch(() => null)) as JsonRpc | null;
  return { status: response.status, body: body ?? {} };
}
function callTool(name: string, args: Record<string, unknown>, id: number, token?: string) {
  return rpc("tools/call", { name, arguments: args }, id, name, token);
}
async function loadSigningKey() {
  await SELF.fetch("http://localhost/api/auth/jwks", { method: "GET" });
  const row = await firstRow<{ id: string; privateKey: string; alg: string | null }>('SELECT id, "privateKey", alg FROM jwks LIMIT 1');
  if (!row) throw new Error("no jwks key found");
  const jwk = JSON.parse(row.privateKey) as Record<string, unknown>;
  keyAlg = (row.alg ?? (jwk.alg as string) ?? "EdDSA");
  keyId = row.id;
  privateKey = await importJWK(jwk, keyAlg);
}
async function mintToken(userId: string, orgId: string) {
  return new SignJWT({
    sub: userId, orgId, scope: "openid profile offline_access mcp:read mcp:write", aud: RESOURCE, azp: "https://mcp-client.example", iss: ISSUER,
  }).setProtectedHeader({ alg: keyAlg, kid: keyId }).setIssuedAt().setExpirationTime("1h").sign(privateKey);
}
async function signUp(email: string) {
  const response = await SELF.fetch("http://localhost/api/auth/sign-up/email", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "Matrix User", email, password: "password123" }),
  });
  const body = (await response.json().catch(() => null)) as { user?: { id: string } } | null;
  const userId = body?.user?.id;
  if (!userId) throw new Error(`sign-up failed: ${response.status}`);
  const member = await firstRow<{ organizationId: string; role: string }>('SELECT "organizationId", role FROM member WHERE "userId"=$1 LIMIT 1', [userId]);
  if (!member) throw new Error("personal org not found");
  return { userId, orgId: member.organizationId };
}

function ownerPool() {
  const url = (env as any).DATABASE_URL || (env as any).MIGRATION_DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL not set for matrix test");
  return new Pool({ connectionString: url, max: 2 });
}

async function seedOrg(orgId: string, tag: string) {
  const pool = ownerPool();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
      [orgId, `C_${tag}`, `Customer ${tag}`, `${tag}@example.com`, `City ${tag}`]);
    await client.query(`INSERT INTO categories (org_id, category_id, name) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`,
      [orgId, `CAT_${tag}`, `Cat ${tag}`]);
    await client.query(`INSERT INTO products (org_id, product_id, category_id, name, catalog_price) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
      [orgId, `P_${tag}`, `CAT_${tag}`, `Product ${tag}`, 100.00]);
    await client.query(`INSERT INTO orders (org_id, order_id, customer_id, order_date) VALUES ($1,$2,$3,$4::date) ON CONFLICT DO NOTHING`,
      [orgId, `O_${tag}`, `C_${tag}`, "2025-06-01"]);
    await client.query(`INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
      [orgId, `O_${tag}`, `P_${tag}`, 2, 100.00]);
    await client.query(`INSERT INTO staging.flat_sales (row_id, order_id, order_date, customer_name, customer_email, customer_city, product_name, category_name, unit_price, quantity, org_id)
      VALUES ($1,$2,$3::date,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT DO NOTHING`,
      [900000 + parseInt(tag.replace(/\D/g,'').slice(-5) || '1',10), `O_${tag}`, "2025-06-01", `Customer ${tag}`, `${tag}@example.com`, `City ${tag}`, `Product ${tag}`, `Cat ${tag}`, 100.00, 2, orgId]);
    await client.query("COMMIT");
  } finally {
    client.release();
    await pool.end();
  }
}

function hasOtherOrg(data: unknown, otherOrg: string, otherTag: string): boolean {
  const s = JSON.stringify(data ?? "");
  return s.includes(otherOrg) || s.includes(`O_${otherTag}`) || s.includes(`C_${otherTag}`) || s.includes(`P_${otherTag}`) || s.includes(`Customer ${otherTag}`);
}

describe("step 08 data matrix - tenant isolation", () => {
  let orgA: string, orgB: string, tokenA: string, tagA: string, tagB: string;

  beforeAll(async () => {
    const res = await SELF.fetch("http://localhost/migrate", { method: "POST", headers: { Authorization: `Bearer ${(env as any).MIGRATE_SECRET || "dev-only-migrate-secret"}` } });
    expect(res.status).toBe(200);
    await loadSigningKey();
    const sfx = Date.now().toString().slice(-8);
    tagA = `A${sfx}`;
    tagB = `B${sfx}`;
    const a = await signUp(`matrix-a-${sfx}@example.com`);
    const b = await signUp(`matrix-b-${sfx}@example.com`);
    orgA = a.orgId; orgB = b.orgId;
    tokenA = await mintToken(a.userId, a.orgId);
    await seedOrg(orgA, tagA);
    await seedOrg(orgB, tagB);
  }, 60_000);

  it("list_orders returns only caller org rows", async () => {
    const r = await callTool("list_orders", { limit: 50 }, 10, tokenA);
    expect(r.status).toBe(200);
    expect(r.body.result?.isError).toBeFalsy();
    expect(hasOtherOrg(r.body.result?.structuredContent, orgB, tagB)).toBe(false);
    expect(JSON.stringify(r.body.result?.structuredContent)).toContain(`O_${tagA}`);
  }, 30000);

  it("get_sales_summary returns only caller org rows", async () => {
    for (const group_by of ["month","product","customer"] as const) {
      const r = await callTool("get_sales_summary", { group_by, limit: 50 }, 11, tokenA);
      expect(r.status).toBe(200);
      expect(r.body.result?.isError).toBeFalsy();
      expect(hasOtherOrg(r.body.result?.structuredContent, orgB, tagB)).toBe(false);
    }
  }, 30000);

  it("answer_business_question returns only caller org rows", async () => {
    const questions = ["monthly_revenue","top_products","best_customers","orders_by_city","category_revenue","recent_orders","average_order_value","product_catalog","customer_order_counts","units_sold_by_product"];
    for (const question of questions) {
      const r = await callTool("answer_business_question", { question }, 12, tokenA);
      expect(r.status).toBe(200);
      expect(hasOtherOrg(r.body.result?.structuredContent, orgB, tagB)).toBe(false);
    }
  }, 60000);

  it("describe_schema and compare_designs do not leak other org data", async () => {
    const d = await callTool("describe_schema", {}, 13, tokenA);
    expect(d.status).toBe(200);
    // schema is structural; no org data rows
    const c = await callTool("compare_designs", { question: "customer_city" }, 14, tokenA);
    expect(c.status).toBe(200);
    expect(hasOtherOrg(c.body.result?.structuredContent, orgB, tagB)).toBe(false);
  }, 30000);

  it("create_order cannot write into another org's customer/product space", async () => {
    // Try to create order referencing orgB's customer - should fail as not found
    const r = await callTool("create_order", {
      order_id: `OX_${tagA}`, customer_id: `C_${tagB}`, order_date: "2025-07-01",
      items: [{ product_id: `P_${tagA}`, quantity: 1 }],
    }, 15, tokenA);
    expect(r.body.result?.isError).toBe(true);
    const text = r.body.result?.content?.[0]?.text ?? "";
    expect(text).toContain("not found"); // identical not-found
    expect(text).not.toContain(tagB);
    expect(text).not.toContain(orgB);
  }, 30000);

  it("direct SQL as connector with RLS sees only own org (every business table)", async () => {
    const connectorUrl = (env as any).CONNECTOR_DATABASE_URL || (env as any).DATABASE_URL;
    const pool = new Pool({ connectionString: connectorUrl, max: 2 });
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgA]);
      for (const table of ["customers","categories","products","orders","order_items","staging.flat_sales","staging.sales_1nf","staging.orders_2nf","staging.order_items_2nf"]) {
        const r = await client.query(`SELECT * FROM ${table}`);
        const s = JSON.stringify(r.rows);
        expect(s).not.toContain(orgB);
        expect(s).not.toContain(`O_${tagB}`);
      }
      await client.query("ROLLBACK");
    } finally {
      client.release();
      await pool.end();
    }
  }, 30000);

  it("fails closed when no tenant is set (no rows visible)", async () => {
    const connectorUrl = (env as any).CONNECTOR_DATABASE_URL || (env as any).DATABASE_URL;
    const pool = new Pool({ connectionString: connectorUrl, max: 2 });
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      // no set_config -> current_setting returns null -> no rows
      for (const table of ["customers","categories","products","orders","order_items","staging.flat_sales","staging.sales_1nf","staging.orders_2nf","staging.order_items_2nf"]) {
        const r = await client.query(`SELECT * FROM ${table}`);
        expect(r.rows.length).toBe(0);
      }
      await client.query("ROLLBACK");
    } finally {
      client.release();
      await pool.end();
    }
  }, 30000);
});



