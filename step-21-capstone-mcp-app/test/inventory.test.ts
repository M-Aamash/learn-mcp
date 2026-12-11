import { env, SELF } from "cloudflare:test";
import { SignJWT, importJWK } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { canApprovePo, canTransitionPo, purchaseOrderTotal, stockStatus, suggestedQuantity } from "../src/inventory";
import { firstRow, ownerQuery } from "./pg";

describe("inventory helpers", () => {
  it("classifies stock", () => {
    expect(stockStatus({ on_hand: 0, reorder_at: 5 })).toBe("out");
    expect(stockStatus({ on_hand: 5, reorder_at: 5 })).toBe("low");
    expect(stockStatus({ on_hand: 6, reorder_at: 5 })).toBe("ok");
  });

  it("suggests enough to reach twice the reorder point", () => {
    expect(suggestedQuantity({ on_hand: 0, reorder_at: 5 })).toBe(10);
    expect(suggestedQuantity({ on_hand: 3, reorder_at: 5 })).toBe(7);
    expect(suggestedQuantity({ on_hand: 20, reorder_at: 5 })).toBe(0);
  });

  it("totals a purchase order", () => {
    expect(purchaseOrderTotal([{ quantity: 2, unit_cost: 8 }, { quantity: 1, unit_cost: 4.5 }])).toBe(20.5);
  });

  it("limits approval and state transitions", () => {
    expect(canApprovePo("admin")).toBe(true);
    expect(canApprovePo("manager")).toBe(true);
    expect(canApprovePo("member")).toBe(false);
    expect(canTransitionPo("pending_approval", "approved")).toBe(true);
    expect(canTransitionPo("received", "approved")).toBe(false);
  });
});

describe("inventory over MCP", () => {
  const MCP_URL = "http://localhost/mcp";
  const RESOURCE = "http://localhost:8787/mcp";
  const ISSUER = "http://localhost:8787/api/auth";
  let tokenA = "";
  let tokenB = "";
  let staffToken = "";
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

    const a = await signUp(`inv-a-${Date.now()}@example.com`);
    const b = await signUp(`inv-b-${Date.now()}@example.com`);
    orgA = a.orgId; orgB = b.orgId;
    tokenA = await mint(a.userId, orgA);
    tokenB = await mint(b.userId, orgB);
    const staffId = `staff-${Date.now()}`;
    await ownerQuery(`INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") VALUES ($1,'S',$2,false,now(),now()) ON CONFLICT DO NOTHING`, [staffId, `${staffId}@example.com`]);
    await ownerQuery(`INSERT INTO member (id, "organizationId", "userId", role, "createdAt") VALUES ($1,$2,$3,'member',now()) ON CONFLICT DO NOTHING`, [`m-${staffId}`, orgA, staffId]);
    staffToken = await mint(staffId, orgA);

    for (const [org, onHand] of [[orgA, 3], [orgB, 99]] as const) {
      await ownerQuery(`INSERT INTO categories (org_id, category_id, name) VALUES ($1,'cat-inv','Inv') ON CONFLICT DO NOTHING`, [org]);
      await ownerQuery(`INSERT INTO products (org_id, product_id, category_id, name, catalog_price) VALUES ($1,'prod-inv','cat-inv','Inv Product',10) ON CONFLICT DO NOTHING`, [org]);
      await ownerQuery(`INSERT INTO suppliers (org_id, supplier_id, name, terms_days) VALUES ($1,'sup-inv','Inv Supplier',30) ON CONFLICT DO NOTHING`, [org]);
      await ownerQuery(`INSERT INTO stock_items (org_id, product_id, supplier_id, on_hand, reorder_at, unit_cost) VALUES ($1,'prod-inv','sup-inv',$2,5,8) ON CONFLICT (org_id, product_id) DO UPDATE SET on_hand = EXCLUDED.on_hand`, [org, onHand]);
    }
  }, 180000);

  it("lists only the caller's company stock", async () => {
    const a = await call("list_inventory", { limit: 10 }, 1);
    const b = await call("list_inventory", { limit: 10 }, 2, tokenB);
    const itemsA = a.result?.structuredContent?.items ?? [];
    const itemsB = b.result?.structuredContent?.items ?? [];
    expect(itemsA.find((i: any) => i.product_id === "prod-inv")?.on_hand).toBe(3);
    expect(itemsB.find((i: any) => i.product_id === "prod-inv")?.on_hand).toBe(99);
    expect(JSON.stringify(a.result)).not.toContain('"on_hand":99');
  });

  it("runs the purchase order lifecycle and updates stock", async () => {
    const created = await call("create_purchase_order", { supplier_id: "sup-inv", lines: [{ product_id: "prod-inv", quantity: 4, unit_cost: 8 }] }, 3);
    expect(created.result?.isError).toBeFalsy();
    const poId = created.result?.structuredContent?.po_id as string;
    expect(created.result?.structuredContent?.total).toBe(32);

    const approved = await call("approve_purchase_order", { po_id: poId }, 4);
    expect(approved.result?.structuredContent?.status).toBe("approved");

    const received = await call("receive_purchase_order", { po_id: poId }, 5);
    expect(received.result?.structuredContent?.status).toBe("received");

    const inv = await call("list_inventory", { limit: 10 }, 6);
    expect(inv.result?.structuredContent?.items.find((i: any) => i.product_id === "prod-inv")?.on_hand).toBe(7);
  });

  it("refuses approval by a plain member", async () => {
    const created = await call("create_purchase_order", { supplier_id: "sup-inv", lines: [{ product_id: "prod-inv", quantity: 1, unit_cost: 8 }] }, 7);
    const poId = created.result?.structuredContent?.po_id as string;
    const denied = await call("approve_purchase_order", { po_id: poId }, 8, staffToken);
    expect(denied.result?.isError).toBe(true);
    expect(denied.result?.content?.[0]?.text).toContain("manager");
  });

  it("keeps purchase orders tenant-scoped", async () => {
    const created = await call("create_purchase_order", { supplier_id: "sup-inv", lines: [{ product_id: "prod-inv", quantity: 2, unit_cost: 8 }] }, 9);
    const poId = created.result?.structuredContent?.po_id as string;
    const foreign = await call("get_purchase_order", { po_id: poId }, 10, tokenB);
    expect(foreign.result?.isError).toBe(true);
  });
});
