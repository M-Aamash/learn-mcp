import { env, SELF } from "cloudflare:test";
import { SignJWT, importJWK } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { WIDGET_HTML } from "../src/widgets/generated";
import { taskViewOf } from "../widgets/task-status/src/state";
import { firstRow } from "./pg";

type JsonRpc = {
  result?: {
    content?: Array<{ text?: string }>;
    structuredContent?: any;
    isError?: boolean;
    tools?: Array<{ name: string; description?: string; _meta?: Record<string, unknown> }>;
    resources?: Array<{ uri: string; name?: string; mimeType?: string }>;
  };
  error?: any;
};

const meta = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientInfo": { name: "step09-widget-test", version: "1" },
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
  const res = await SELF.fetch(MCP_URL, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id, method, params: { ...params, _meta: meta } }) });
  return { status: res.status, body: ((await res.json().catch(() => null)) as JsonRpc | null) ?? {} };
}
function callTool(name: string, args: Record<string, unknown>, id: number, token?: string) {
  return rpc("tools/call", { name, arguments: args }, id, name, token);
}
async function loadSigningKey() {
  await SELF.fetch("http://localhost/api/auth/jwks", { method: "GET" });
  const row = await firstRow<{ id: string; privateKey: string; alg: string | null }>('SELECT id, "privateKey", alg FROM jwks LIMIT 1');
  if (!row) throw new Error("no jwks");
  const jwk = JSON.parse(row.privateKey) as Record<string, unknown>;
  keyAlg = (row.alg ?? (jwk.alg as string) ?? "EdDSA");
  keyId = row.id;
  privateKey = await importJWK(jwk, keyAlg);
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

describe("Step 09 MCP Apps widgets", () => {
  let token = "";
  let orgId = "";
  let userId = "";

  beforeAll(async () => {
    const mig = await SELF.fetch("http://localhost/migrate", {
      method: "POST",
      headers: { Authorization: `Bearer ${(env as any).MIGRATE_SECRET || "dev-only-migrate-secret"}` },
    });
    expect(mig.status).toBe(200);
    await loadSigningKey();
    const sfx = Date.now().toString().slice(-7);
    const a = await signUp(`w9-${sfx}@example.com`);
    userId = a.userId; orgId = a.orgId;
    token = await mintToken(userId, orgId);
  }, 120000);

  it("builds self-contained widget HTML bundles", () => {
    for (const key of ["orders-table", "sales-chart", "order-form", "task-status"]) {
      const html = WIDGET_HTML[key];
      expect(typeof html).toBe("string");
      expect(html.length).toBeGreaterThan(200);
      expect(html).toContain("<html");
      expect(html).toContain("</html>");
    }
  });

  it("registers the three ui:// widget resources", async () => {
    const r = await rpc("resources/list", {}, 1, undefined, token);
    expect(r.status).toBe(200);
    const uris = (r.body.result?.resources ?? []).map((x) => x.uri);
    expect(uris).toContain("ui://widgets/orders-table.html");
    expect(uris).toContain("ui://widgets/sales-chart.html");
    expect(uris).toContain("ui://widgets/order-form.html");
    expect(uris).toContain("ui://widget/task-status.html");
  });

  it("links tools to widget resources in tool metadata", async () => {
    const r = await rpc("tools/list", {}, 2, undefined, token);
    const tools = r.body.result?.tools ?? [];
    const byName = new Map(tools.map((t) => [t.name, t]));
    const ordersMeta = (byName.get("list_orders")?._meta as any)?.ui;
    const salesMeta = (byName.get("get_sales_summary")?._meta as any)?.ui;
    const formMeta = (byName.get("open_order_form")?._meta as any)?.ui;
    expect(ordersMeta?.resourceUri).toBe("ui://widgets/orders-table.html");
    expect(salesMeta?.resourceUri).toBe("ui://widgets/sales-chart.html");
    expect(formMeta?.resourceUri).toBe("ui://widgets/order-form.html");
    const taskMeta = (byName.get("get_report_status")?._meta as any)?.ui;
    expect(taskMeta?.resourceUri).toBe("ui://widget/task-status.html");
    // Legacy flat key for compatibility
    expect((byName.get("list_orders")?._meta as any)?.["ui/resourceUri"]).toBe("ui://widgets/orders-table.html");
  });

  it("serves the task-status widget with the MCP Apps MIME type", async () => {
    const res = await rpc("resources/read", { uri: "ui://widget/task-status.html" }, 30, "ui://widget/task-status.html", token);
    expect(res.status).toBe(200);
    const content = res.body.result?.contents?.[0] as { mimeType?: string; text?: string } | undefined;
    expect(content?.mimeType).toBe("text/html;profile=mcp-app");
    expect(content?.text).toContain("Task status");
  });
  it("returns structured order data for OrdersTable", async () => {
    const r = await callTool("list_orders", { limit: 5 }, 3, token);
    expect(r.body.result?.isError).toBeFalsy();
    const sc = r.body.result?.structuredContent;
    expect(sc?.orgId).toBe(orgId);
    expect(Array.isArray(sc?.orders)).toBe(true);
    expect(typeof sc?.hasMore).toBe("boolean");
  });

  it("returns structured sales summary for SalesChart", async () => {
    const r = await callTool("get_sales_summary", { group_by: "month", limit: 6 }, 4, token);
    expect(r.body.result?.isError).toBeFalsy();
    const sc = r.body.result?.structuredContent;
    expect(sc?.orgId).toBe(orgId);
    expect(sc?.group_by).toBe("month");
    expect(Array.isArray(sc?.rows)).toBe(true);
  });

  it("open_order_form returns ready state without exposing tenant override", async () => {
    const r = await callTool("open_order_form", {}, 5, token);
    expect(r.body.result?.isError).toBeFalsy();
    const sc = r.body.result?.structuredContent;
    expect(sc?.orgId).toBe(orgId);
    expect(sc?.ready).toBe(true);
  });

  it("create_order validates required fields and returns useful errors", async () => {
    const r = await callTool("create_order", { order_id: "BAD-1", customer_id: "NOPE", order_date: "2026-01-01", items: [{ product_id: "NOPE", quantity: 1 }] }, 6, token);
    expect(r.body.result?.isError).toBe(true);
    const text = r.body.result?.content?.[0]?.text ?? "";
    expect(text.toLowerCase()).toMatch(/not found|unable|check/);
  });

  it("rejects unauthenticated widget-linked tool calls", async () => {
    const r = await callTool("list_orders", { limit: 1 }, 7);
    // Auth middleware may reject with HTTP 401; accept either 401 or JSON-RPC error.
    if (r.status === 401) {
      expect(r.status).toBe(401);
    } else {
      expect(r.status).toBe(200);
      expect(r.body.result?.isError).toBe(true);
    }
  });

  it("widget HTML bundles stay within a sensible size limit", () => {
    for (const key of ["orders-table", "sales-chart", "order-form", "task-status"]) {
      const bytes = new TextEncoder().encode(WIDGET_HTML[key]).length;
      // Self-contained React+ext-apps bundles can be several hundred KB; keep under 2MB.
      expect(bytes).toBeLessThan(2_000_000);
    }
  });
});


describe("TaskStatus widget states", () => {
  it("maps every task state to a view", () => {
    expect(taskViewOf({ status: "running" })).toMatchObject({ tone: "working", label: "Working" });
    expect(taskViewOf({ status: "awaiting_approval" })).toMatchObject({ tone: "working", stage: 3 });
    expect(taskViewOf({ status: "input_required", input_request: { key: "confirm-range", message: "24 months of orders" } }))
      .toMatchObject({ tone: "input_required", label: "Input required", detail: "24 months of orders" });
    expect(taskViewOf({ status: "published" })).toMatchObject({ tone: "completed", label: "Completed", stage: 4 });
    expect(taskViewOf({ status: "failed", reason: "db down" })).toMatchObject({ tone: "failed", detail: "db down" });
    expect(taskViewOf({ status: "refused", reason: "range declined" })).toMatchObject({ tone: "failed", detail: "range declined" });
    expect(taskViewOf({ status: "cancelled", reason: "user removed" })).toMatchObject({ tone: "cancelled", detail: "user removed" });
  });
});



