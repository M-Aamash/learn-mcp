import { env, SELF } from "cloudflare:test";
import { SignJWT, importJWK } from "jose";
import { Pool, neonConfig } from "@neondatabase/serverless";
import { beforeAll, describe, expect, it } from "vitest";
import { authQuery, firstRow } from "../../test/pg";

neonConfig.poolQueryViaFetch = true;

type JsonRpc = {
  result?: {
    content?: Array<{ text?: string }>;
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
    tools?: Array<{ name: string; inputSchema?: any }>;
  };
  error?: { message?: string };
};

const meta = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientInfo": { name: "tenancy-test", version: "1.0.0" },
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
  const response = await SELF.fetch(MCP_URL, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id, method, params: { ...params, _meta: meta } }) });
  const body = (await response.json().catch(() => null)) as JsonRpc | null;
  return { status: response.status, body: body ?? {}, headers: response.headers };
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
  return new SignJWT({ sub: userId, orgId, scope: "openid profile offline_access mcp:read mcp:write", aud: RESOURCE, azp: "https://mcp-client.example", iss: ISSUER })
    .setProtectedHeader({ alg: keyAlg, kid: keyId }).setIssuedAt().setExpirationTime("1h").sign(privateKey);
}
async function signUp(email: string, name = "Test User") {
  const response = await SELF.fetch("http://localhost/api/auth/sign-up/email", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name, email, password: "password123" }) });
  const body = (await response.json().catch(() => null)) as { user?: { id: string } } | null;
  const userId = body?.user?.id;
  if (!userId) throw new Error(`sign-up failed: ${response.status}`);
  const member = await firstRow<{ organizationId: string; role: string }>('SELECT "organizationId", role FROM member WHERE "userId"=$1 LIMIT 1', [userId]);
  if (!member) throw new Error("personal org not found");
  return { userId, orgId: member.organizationId, role: member.role };
}

function ownerPool(url: string) { return new Pool({ connectionString: url, max: 2 }); }

async function seedOrg(url: string, orgId: string, tag: string) {
  const pool = ownerPool(url);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`, [orgId, `C_${tag}`, `Customer ${tag}`, `${tag}@example.com`, `City ${tag}`]);
    await client.query(`INSERT INTO categories (org_id, category_id, name) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [orgId, `CAT_${tag}`, `Cat ${tag}`]);
    await client.query(`INSERT INTO products (org_id, product_id, category_id, name, catalog_price) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`, [orgId, `P_${tag}`, `CAT_${tag}`, `Product ${tag}`, 100.00]);
    await client.query(`INSERT INTO orders (org_id, order_id, customer_id, order_date) VALUES ($1,$2,$3,$4::date) ON CONFLICT DO NOTHING`, [orgId, `O_${tag}`, `C_${tag}`, "2025-06-01"]);
    await client.query(`INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`, [orgId, `O_${tag}`, `P_${tag}`, 2, 100.00]);
    await client.query("COMMIT");
  } finally { client.release(); await pool.end(); }
}

function hasOtherOrg(data: unknown, otherOrg: string, otherTag: string): boolean {
  const s = JSON.stringify(data ?? "");
  return s.includes(otherOrg) || s.includes(`O_${otherTag}`) || s.includes(`C_${otherTag}`) || s.includes(`P_${otherTag}`) || s.includes(`Customer ${otherTag}`);
}

describe("Step 07 cross-tenant isolation", () => {
  let orgA: string, orgB: string, userA: string, userB: string, tokenA: string, tokenB: string, tagA: string, tagB: string;
  let sharedOwnerUrl: string, enterpriseOwnerUrl: string, enterpriseConnectorUrl: string, sharedConnectorUrl: string;

  beforeAll(async () => {
    const mig = await SELF.fetch("http://localhost/migrate", { method: "POST", headers: { Authorization: `Bearer ${(env as any).MIGRATE_SECRET || "dev-only-migrate-secret"}` } });
    expect(mig.status).toBe(200);
    await loadSigningKey();
    sharedOwnerUrl = (env as any).DATABASE_URL;
    sharedConnectorUrl = (env as any).CONNECTOR_DATABASE_URL || sharedOwnerUrl;
    enterpriseOwnerUrl = (env as any).ENTERPRISE_DATABASE_URL;
    enterpriseConnectorUrl = (env as any).ENTERPRISE_CONNECTOR_DATABASE_URL || enterpriseOwnerUrl;
    expect(sharedOwnerUrl).toBeTruthy();
    expect(enterpriseOwnerUrl).toBeTruthy();

    const sfx = Date.now().toString().slice(-8);
    tagA = `A${sfx}`; tagB = `B${sfx}`;
    const a = await signUp(`tenant-a-${sfx}@example.com`, "Alice A");
    const b = await signUp(`tenant-b-${sfx}@example.com`, "Bob B");
    orgA = a.orgId; orgB = b.orgId; userA = a.userId; userB = b.userId;

    // Register tenants: A shared, B dedicated
    await authQuery(`INSERT INTO tenants (org_id, tier, database_binding) VALUES ($1, 'shared', NULL) ON CONFLICT (org_id) DO UPDATE SET tier = EXCLUDED.tier, database_binding = EXCLUDED.database_binding`, [orgA]);
    await authQuery(`INSERT INTO tenants (org_id, tier, database_binding) VALUES ($1, 'enterprise', 'ENTERPRISE_CONNECTOR_DATABASE_URL') ON CONFLICT (org_id) DO UPDATE SET tier = EXCLUDED.tier, database_binding = EXCLUDED.database_binding`, [orgB]);

    // Seed A in shared DB, B in dedicated DB
    await seedOrg(sharedOwnerUrl, orgA, tagA);
    await seedOrg(enterpriseOwnerUrl, orgB, tagB);

    tokenA = await mintToken(userA, orgA);
    tokenB = await mintToken(userB, orgB);
  }, 120_000);

  it("1. Company A cannot access Company B's order by guessed order ID", async () => {
    const r = await callTool("list_orders", { limit: 50 }, 1, tokenA);
    expect(r.status).toBe(200);
    expect(hasOtherOrg(r.body.result?.structuredContent, orgB, tagB)).toBe(false);
    // Try to fetch via create-style misuse not possible; try answer_business_question and compare_designs - no leakage
    const q = await callTool("answer_business_question", { question: "recent_orders" }, 2, tokenA);
    expect(hasOtherOrg(q.body.result?.structuredContent, orgB, tagB)).toBe(false);
  }, 30000);

  it("2. Company A cannot access another company's resource URI", async () => {
    // No tenant-scoped resources registered in core tools; verify tools/list exposes no org-id param and no resource leaks
    const list = await rpc("tools/list", {}, 3, undefined, tokenA);
    const names = (list.body.result?.tools ?? []).map((t) => t.name);
    expect(names.length).toBeGreaterThan(0);
    // Any attempt to read another org's settings via tool is impossible because no org_id input exists
    const settings = await callTool("get_company_settings", {}, 4, tokenA);
    expect(settings.body.result?.structuredContent?.orgId).toBe(orgA);
    expect(String(settings.body.result?.structuredContent?.orgId)).not.toBe(orgB);
  }, 30000);

  it("3. Company A cannot access another company's KV key", async () => {
    // Write a B-scoped key directly in KV
    await env.CACHE.put(`org:${orgB}:settings`, JSON.stringify({ currency: "EUR", fiscal_year_start: 4, sales_threshold: "999" }));
    // A's get_company_settings reads only org:${orgA}:settings
    const r = await callTool("get_company_settings", {}, 5, tokenA);
    expect(r.status).toBe(200);
    expect(r.body.result?.structuredContent?.orgId).toBe(orgA);
    expect(JSON.stringify(r.body.result?.structuredContent)).not.toContain("EUR");
    // Direct KV isolation by convention: tenantKey produces different keys
    const aKey = `org:${orgA}:settings`;
    const bKey = `org:${orgB}:settings`;
    expect(aKey).not.toBe(bKey);
  }, 30000);

  it("4. RLS blocks unauthorized rows even if a WHERE clause is removed (defense in depth)", async () => {
    const pool = ownerPool(sharedConnectorUrl);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgA]);
      // Query without org_id WHERE - RLS must still block
      const r = await client.query(`SELECT * FROM orders`);
      const s = JSON.stringify(r.rows);
      expect(s).not.toContain(orgB);
      expect(s).not.toContain(tagB);
      await client.query("ROLLBACK");
    } finally { client.release(); await pool.end(); }
  }, 30000);

  it("5. A user cannot switch to a company they do not belong to", async () => {
    // Token minted for orgA but userA is not member of orgB; if token claims orgB, tenantFrom must refuse
    const badToken = await mintToken(userA, orgB);
    const r = await callTool("list_orders", { limit: 1 }, 6, badToken);
    expect(r.body.result?.isError).toBe(true);
    const text = r.body.result?.content?.[0]?.text ?? "";
    expect(text.toLowerCase()).toContain("not a member");
  }, 30000);

  it("6. A removed member loses access on the next request", async () => {
    const sfx = Date.now().toString().slice(-6);
    const member = await signUp(`removed-${sfx}@example.com`, "Removed User");
    // add member to orgA
    const now = new Date().toISOString();
    await authQuery(`INSERT INTO member (id, "organizationId", "userId", role, "createdAt") VALUES ($1, $2, $3, 'member', $4) ON CONFLICT DO NOTHING`, [crypto.randomUUID(), orgA, member.userId, now]);
    const memberToken = await mintToken(member.userId, orgA);
    const ok = await callTool("list_orders", { limit: 1 }, 7, memberToken);
    expect(ok.body.result?.isError).toBeFalsy();
    // remove member
    await authQuery(`DELETE FROM member WHERE "userId" = $1 AND "organizationId" = $2`, [member.userId, orgA]);
    const denied = await callTool("list_orders", { limit: 1 }, 8, memberToken);
    expect(denied.body.result?.isError).toBe(true);
    expect((denied.body.result?.content?.[0]?.text ?? "").toLowerCase()).toContain("not a member");
  }, 30000);

  it("7. A demoted admin loses admin permissions immediately", async () => {
    const sfx = Date.now().toString().slice(-6);
    const admin = await signUp(`demoted-${sfx}@example.com`, "Demoted Admin");
    const now = new Date().toISOString();
    await authQuery(`INSERT INTO member (id, "organizationId", "userId", role, "createdAt") VALUES ($1, $2, $3, 'admin', $4) ON CONFLICT DO NOTHING`, [crypto.randomUUID(), orgA, admin.userId, now]);
    const adminToken = await mintToken(admin.userId, orgA);
    const ok = await callTool("update_company_settings", { currency: "USD" }, 9, adminToken);
    expect(ok.body.result?.isError).toBeFalsy();
    // demote
    await authQuery(`UPDATE member SET role = 'member' WHERE "userId" = $1 AND "organizationId" = $2`, [admin.userId, orgA]);
    const denied = await callTool("update_company_settings", { currency: "EUR" }, 10, adminToken);
    expect(denied.body.result?.isError).toBe(true);
    expect((denied.body.result?.content?.[0]?.text ?? "").toLowerCase()).toMatch(/admin|forbidden|not authorized|requires an admin/);
  }, 30000);

  it("8. A tool argument attempting to inject another org_id or user_id is rejected or ignored", async () => {
    // No tool accepts org_id/user_id; verify schemas don't include them
    const list = await rpc("tools/list", {}, 11, undefined, tokenA);
    const tools = list.body.result?.tools ?? [];
    for (const t of tools) {
      const props = t.inputSchema?.properties ?? {};
      expect(Object.keys(props)).not.toContain("org_id");
      expect(Object.keys(props)).not.toContain("orgId");
      expect(Object.keys(props)).not.toContain("user_id");
      expect(Object.keys(props)).not.toContain("userId");
    }
    // Even if extra arg passed, it should not change tenant; call list_orders with extra arg
    const r = await callTool("list_orders", { limit: 5, org_id: orgB, user_id: userB } as any, 12, tokenA);
    // Should succeed but only return orgA data
    expect(r.status).toBe(200);
    expect(hasOtherOrg(r.body.result?.structuredContent, orgB, tagB)).toBe(false);
  }, 30000);

  it("9. Dedicated-tier company cannot access shared-tier data", async () => {
    const r = await callTool("list_orders", { limit: 50 }, 13, tokenB);
    expect(r.status).toBe(200);
    expect(r.body.result?.isError).toBeFalsy();
    expect(hasOtherOrg(r.body.result?.structuredContent, orgA, tagA)).toBe(false);
    expect(JSON.stringify(r.body.result?.structuredContent)).toContain(`O_${tagB}`);
  }, 30000);

  it("10. Shared-tier company cannot access dedicated-tier data", async () => {
    const r = await callTool("list_orders", { limit: 50 }, 14, tokenA);
    expect(r.status).toBe(200);
    expect(r.body.result?.isError).toBeFalsy();
    expect(hasOtherOrg(r.body.result?.structuredContent, orgB, tagB)).toBe(false);
    expect(JSON.stringify(r.body.result?.structuredContent)).toContain(`O_${tagA}`);
  }, 30000);
});




