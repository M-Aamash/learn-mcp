import { env, SELF } from "cloudflare:test";
import { SignJWT, importJWK } from "jose";
import { Pool, neonConfig } from "@neondatabase/serverless";
import { beforeAll, describe, expect, it } from "vitest";
import { firstRow } from "./pg";

neonConfig.poolQueryViaFetch = true;

type JsonRpc = { result?: { content?: Array<{ text?: string }>; structuredContent?: any; isError?: boolean }; error?: any };
const meta = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientInfo": { name: "w9-tenant", version: "1" }, "io.modelcontextprotocol/clientCapabilities": {} };
const MCP_URL = "http://localhost/mcp";
const RESOURCE = "http://localhost:8787/mcp";
const ISSUER = "http://localhost:8787/api/auth";

let privateKey: CryptoKey | Uint8Array; let keyAlg = "EdDSA"; let keyId: string | undefined;

async function rpc(method: string, params: Record<string, unknown>, id: number, name?: string, token?: string) {
  const headers: Record<string, string> = { "content-type": "application/json", accept: "application/json, text/event-stream", host: "localhost", "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": method };
  if (name) headers["Mcp-Name"] = name; if (token) headers.Authorization = `Bearer ${token}`;
  const res = await SELF.fetch(MCP_URL, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id, method, params: { ...params, _meta: meta } }) });
  return { status: res.status, body: ((await res.json().catch(() => null)) as JsonRpc | null) ?? {} };
}
function callTool(name: string, args: Record<string, unknown>, id: number, token?: string) { return rpc("tools/call", { name, arguments: args }, id, name, token); }

async function loadSigningKey() {
  await SELF.fetch("http://localhost/api/auth/jwks", { method: "GET" });
  const row = await firstRow<{ id: string; privateKey: string; alg: string | null }>('SELECT id, "privateKey", alg FROM jwks LIMIT 1');
  if (!row) throw new Error("no jwks");
  const jwk = JSON.parse(row.privateKey) as Record<string, unknown>;
  keyAlg = (row.alg ?? (jwk.alg as string) ?? "EdDSA"); keyId = row.id; privateKey = await importJWK(jwk, keyAlg);
}
async function mintToken(userId: string, orgId: string) {
  return new SignJWT({ sub: userId, orgId, scope: "openid profile offline_access mcp:read mcp:write", aud: RESOURCE, azp: "https://mcp-client.example", iss: ISSUER })
    .setProtectedHeader({ alg: keyAlg, kid: keyId }).setIssuedAt().setExpirationTime("1h").sign(privateKey);
}
async function signUp(email: string) {
  const res = await SELF.fetch("http://localhost/api/auth/sign-up/email", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "T", email, password: "password123" }) });
  const body = (await res.json().catch(() => null)) as { user?: { id: string } } | null;
  const userId = body?.user?.id;
  if (!userId) throw new Error("signup failed");
  const member = await firstRow<{ organizationId: string; role: string }>('SELECT "organizationId", role FROM member WHERE "userId"=$1 LIMIT 1', [userId]);
  if (!member) throw new Error("no member");
  return { userId, orgId: member.organizationId, role: member.role };
}
function ownerPool() { const url = (env as any).DATABASE_URL; if (!url) throw new Error("DATABASE_URL missing"); return new Pool({ connectionString: url, max: 2 }); }

describe("Step 09 widget tenant isolation", () => {
  let orgA = "", orgB = "", tokenA = "", tokenB = "";
  const sfx = Date.now().toString().slice(-7);
  const ordA = `W9A-${sfx}`;
  const ordB = `W9B-${sfx}`;

  beforeAll(async () => {
    const mig = await SELF.fetch("http://localhost/migrate", { method: "POST", headers: { Authorization: `Bearer ${(env as any).MIGRATE_SECRET || "dev-only-migrate-secret"}` } });
    expect(mig.status).toBe(200);
    await loadSigningKey();
    const a = await signUp(`w9ta-${sfx}@example.com`);
    const b = await signUp(`w9tb-${sfx}@example.com`);
    orgA = a.orgId; orgB = b.orgId;
    tokenA = await mintToken(a.userId, orgA);
    tokenB = await mintToken(b.userId, orgB);

    const pool = ownerPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(`INSERT INTO categories (org_id,category_id,name) VALUES ($1,'cat-gadgets','Gadgets') ON CONFLICT DO NOTHING`, [orgA]);
      await client.query(`INSERT INTO categories (org_id,category_id,name) VALUES ($1,'cat-gadgets','Gadgets') ON CONFLICT DO NOTHING`, [orgB]);
      await client.query(`INSERT INTO customers (org_id,customer_id,name,email,city) VALUES ($1,$2,'A Customer',$3,'Test City') ON CONFLICT DO NOTHING`, [orgA, `CA-${sfx}`, `ca-${sfx}@example.com`]);
      await client.query(`INSERT INTO customers (org_id,customer_id,name,email,city) VALUES ($1,$2,'B Customer',$3,'Test City') ON CONFLICT DO NOTHING`, [orgB, `CB-${sfx}`, `cb-${sfx}@example.com`]);
      await client.query(`INSERT INTO products (org_id,product_id,name,category_id,catalog_price) VALUES ($1,$2,'A Widget','cat-gadgets',10.00) ON CONFLICT DO NOTHING`, [orgA, `PA-${sfx}`]);
      await client.query(`INSERT INTO products (org_id,product_id,name,category_id,catalog_price) VALUES ($1,$2,'B Widget','cat-gadgets',20.00) ON CONFLICT DO NOTHING`, [orgB, `PB-${sfx}`]);
      await client.query(`INSERT INTO orders (org_id,order_id,customer_id,order_date) VALUES ($1,$2,$3,'2026-01-01'::date) ON CONFLICT DO NOTHING`, [orgA, ordA, `CA-${sfx}`]);
      await client.query(`INSERT INTO orders (org_id,order_id,customer_id,order_date) VALUES ($1,$2,$3,'2026-01-02'::date) ON CONFLICT DO NOTHING`, [orgB, ordB, `CB-${sfx}`]);
      await client.query(`INSERT INTO order_items (org_id,order_id,product_id,quantity,unit_price) VALUES ($1,$2,$3,1,10.00) ON CONFLICT DO NOTHING`, [orgA, ordA, `PA-${sfx}`]);
      await client.query(`INSERT INTO order_items (org_id,order_id,product_id,quantity,unit_price) VALUES ($1,$2,$3,1,20.00) ON CONFLICT DO NOTHING`, [orgB, ordB, `PB-${sfx}`]);
      await client.query("COMMIT");
    } finally { client.release(); await pool.end(); }
  }, 120000);

  it("OrdersTable data: Company A cannot see Company B orders", async () => {
    const r = await callTool("list_orders", { limit: 50 }, 1, tokenA);
    expect(r.body.result?.isError).toBeFalsy();
    const sc = r.body.result?.structuredContent;
    expect(sc.orgId).toBe(orgA);
    const s = JSON.stringify(sc);
    expect(s).toContain(ordA);
    expect(s).not.toContain(ordB);
    expect(s).not.toContain(orgB);
  }, 30000);

  it("SalesChart data: Company A summary excludes Company B", async () => {
    const r = await callTool("get_sales_summary", { group_by: "month", limit: 20 }, 2, tokenA);
    expect(r.body.result?.isError).toBeFalsy();
    const sc = r.body.result?.structuredContent;
    expect(sc.orgId).toBe(orgA);
    expect(JSON.stringify(sc)).not.toContain(orgB);
  }, 30000);

  it("OrderForm workflow: create_order cannot create using other tenant customer/product", async () => {
    const r = await callTool("create_order", { order_id: `W9X-${sfx}`, customer_id: `CB-${sfx}`, order_date: "2026-01-03", items: [{ product_id: `PB-${sfx}`, quantity: 1 }] }, 3, tokenA);
    expect(r.body.result?.isError).toBe(true);
    expect(JSON.stringify(r.body.result)).not.toContain(orgB);
  }, 30000);

  it("open_order_form is scoped to authenticated company", async () => {
    const r = await callTool("open_order_form", {}, 4, tokenA);
    expect(r.body.result?.isError).toBeFalsy();
    expect(r.body.result?.structuredContent?.orgId).toBe(orgA);
    expect(JSON.stringify(r.body.result)).not.toContain(orgB);
  }, 30000);

  it("unauthenticated widget workflow is rejected", async () => {
    const r = await callTool("list_orders", { limit: 1 }, 5);
    if (r.status === 401) {
      expect(r.status).toBe(401);
    } else {
      expect(r.body.result?.isError).toBe(true);
    }
  });
});

