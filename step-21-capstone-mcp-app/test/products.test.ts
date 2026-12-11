import { env, SELF } from "cloudflare:test";
import { SignJWT, importJWK } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { firstRow, ownerQuery } from "./pg";

describe("product CRUD over MCP", () => {
  const MCP_URL = "http://localhost/mcp";
  const RESOURCE = "http://localhost:8787/mcp";
  const ISSUER = "http://localhost:8787/api/auth";
  let tokenA = "";
  let tokenB = "";
  let orgA = "";
  let orgB = "";
  let privKey: CryptoKey | Uint8Array;
  let keyAlg = "EdDSA";
  let keyId: string | undefined;

  async function rpc(method: string, params: Record<string, unknown>, id: number, name?: string, token = tokenA) {
    const meta = {
      "io.modelcontextprotocol/protocolVersion": "2026-07-28",
      "io.modelcontextprotocol/clientInfo": { name: "step21-test", version: "1" },
      "io.modelcontextprotocol/clientCapabilities": {},
    };
    const headers: Record<string, string> = {
      "content-type": "application/json", accept: "application/json, text/event-stream",
      host: "localhost", "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": method,
      Authorization: `Bearer ${token}`,
    };
    if (name) headers["Mcp-Name"] = name;
    const res = await SELF.fetch(MCP_URL, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id, method, params: { ...params, _meta: meta } }) });
    return ((await res.json().catch(() => null)) as any) ?? {};
  }
  const call = (name: string, args: Record<string, unknown>, id: number, token?: string) => rpc("tools/call", { name, arguments: args }, id, name, token);

  async function mint(userId: string, orgId: string) {
    return new SignJWT({ sub: userId, orgId, scope: "openid profile offline_access mcp:read mcp:write", aud: RESOURCE, azp: "https://mcp-client.example", iss: ISSUER })
      .setProtectedHeader({ alg: keyAlg, kid: keyId }).setIssuedAt().setExpirationTime("1h").sign(privKey);
  }
  async function signUp(email: string) {
    const res = await SELF.fetch("http://localhost/api/auth/sign-up/email", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "T", email, password: "password123" }) });
    const body = (await res.json()) as { user?: { id: string } };
    const member = await firstRow<{ organizationId: string }>('SELECT "organizationId" FROM member WHERE "userId"=$1 LIMIT 1', [body.user?.id]);
    if (!member) throw new Error("no member");
    return { userId: body.user!.id, orgId: member.organizationId };
  }

  beforeAll(async () => {
    const mig = await SELF.fetch("http://localhost/migrate", { method: "POST", headers: { Authorization: `Bearer ${(env as any).MIGRATE_SECRET || "dev-only-migrate-secret"}` } });
    expect(mig.status).toBe(200);
    await SELF.fetch("http://localhost/api/auth/jwks", { method: "GET" });
    const key = await firstRow<{ id: string; privateKey: string; alg: string | null }>('SELECT id, "privateKey", alg FROM jwks LIMIT 1');
    if (!key) throw new Error("no jwks");
    const jwk = JSON.parse(key.privateKey) as Record<string, unknown>;
    keyAlg = key.alg ?? (jwk.alg as string) ?? "EdDSA";
    keyId = key.id;
    privKey = await importJWK(jwk, keyAlg);

    const a = await signUp(`prod-a-${Date.now()}@example.com`);
    const b = await signUp(`prod-b-${Date.now()}@example.com`);
    orgA = a.orgId; orgB = b.orgId;
    tokenA = await mint(a.userId, orgA);
    tokenB = await mint(b.userId, orgB);

    for (const [org, onHand] of [[orgA, 3], [orgB, 99]] as const) {
      await ownerQuery(`INSERT INTO categories (org_id, category_id, name) VALUES ($1,'cat-inv','Inv') ON CONFLICT DO NOTHING`, [org]);
      await ownerQuery(`INSERT INTO products (org_id, product_id, category_id, name, catalog_price) VALUES ($1,'prod-inv','cat-inv','Inv Product',10) ON CONFLICT DO NOTHING`, [org]);
      await ownerQuery(`INSERT INTO suppliers (org_id, supplier_id, name, terms_days) VALUES ($1,'sup-inv','Inv Supplier',30) ON CONFLICT DO NOTHING`, [org]);
      await ownerQuery(`INSERT INTO stock_items (org_id, product_id, supplier_id, on_hand, reorder_at, unit_cost) VALUES ($1,'prod-inv','sup-inv',$2,5,8) ON CONFLICT (org_id, product_id) DO UPDATE SET on_hand = EXCLUDED.on_hand`, [org, onHand]);
    }
  }, 180000);

  it("creates products with validation, updates them, and refuses unsafe deletes", async () => {
    // Create a new product in the caller's company.
    const c = await call("create_product", { product_id: "prod-new", category_id: "cat-inv", name: "New Product", catalog_price: 5 }, 1);
    expect(c.result?.isError).toBeFalsy();
    expect(c.result?.structuredContent?.product_id).toBe("prod-new");

    // Duplicate product ID is refused.
    const c2 = await call("create_product", { product_id: "prod-new", category_id: "cat-inv", name: "Other", catalog_price: 1 }, 2);
    expect(c2.result?.isError).toBe(true);
    expect(c2.result?.content?.[0]?.text).toContain("already exists");

    // Unknown category is refused.
    const c3 = await call("create_product", { product_id: "prod-x", category_id: "cat-nope", name: "X", catalog_price: 1 }, 3);
    expect(c3.result?.isError).toBe(true);
    expect(c3.result?.content?.[0]?.text).toContain("Category not found");

    // Duplicate product name is refused.
    const c4 = await call("create_product", { product_id: "prod-y", category_id: "cat-inv", name: "Inv Product", catalog_price: 1 }, 4);
    expect(c4.result?.isError).toBe(true);
    expect(c4.result?.content?.[0]?.text).toContain("already exists");

    // Update the new product's price.
    const u = await call("update_product", { product_id: "prod-new", catalog_price: 9 }, 5);
    expect(u.result?.isError).toBeFalsy();

    // Update with no fields is refused.
    const u2 = await call("update_product", { product_id: "prod-new" }, 6);
    expect(u2.result?.isError).toBe(true);
    expect(u2.result?.content?.[0]?.text).toContain("at least one");

    // Update of an unknown product is refused.
    const u3 = await call("update_product", { product_id: "nope", name: "Z" }, 7);
    expect(u3.result?.isError).toBe(true);
    expect(u3.result?.content?.[0]?.text).toContain("not found");

    // prod-inv has stock, so it cannot be deleted.
    const d = await call("delete_product", { product_id: "prod-inv" }, 8);
    expect(d.result?.isError).toBe(true);
    expect(d.result?.content?.[0]?.text).toContain("referenced");

    // The new product has no references, so it can be deleted.
    const d2 = await call("delete_product", { product_id: "prod-new" }, 9);
    expect(d2.result?.isError).toBeFalsy();

    // Another company cannot see or update this company's product.
    const t = await call("update_product", { product_id: "prod-new", catalog_price: 1 }, 10, tokenB);
    expect(t.result?.isError).toBe(true);
    expect(t.result?.content?.[0]?.text).toContain("not found");
  });
});
