import { env, SELF } from "cloudflare:test";
import { SignJWT, importJWK } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { WIDGET_HTML } from "../src/widgets/generated";
import intents from "../evals/dashboard-intents.json";
import prompts from "../evals/dashboard-prompts.json";
import { firstRow } from "./pg";

const WIDGETS = new Set([null, "OrdersTable", "SalesChart", "OrderForm", "TaskStatus", "KPICard", "ReportView"]);
const TOOLS = new Set([
  "get_kpi_summary", "get_sales_report_view", "get_sales_summary", "list_orders", "open_order_form",
  "start_sales_report", "get_report_status", "approve_report", "list_recent_events", "subscribe_events",
  "bulk_import_orders", "get_import_status", "add_to_draft", "view_draft", "clear_draft", "submit_draft",
  "create_order", "get_company_settings", "update_company_settings", "update_company_playbook",
  "invite_member", "remove_member", "list_my_companies", "describe_schema", "query_table",
  "search_products", "add_policy_document", "run_named_query", "compare_queries", "greet", "get_time",
]);

describe("Step 19 generative UI library", () => {
  it("builds the KPI card and report view widget bundles", () => {
    for (const key of ["kpi-card", "report-view"]) {
      const html = WIDGET_HTML[key];
      expect(typeof html).toBe("string");
      expect(html).toContain("<html");
      expect(html).toContain("</html>");
    }
  });

  it("maps 10 example intents to real tools and widgets", () => {
    expect(intents.length).toBe(10);
    expect(new Set(intents.map((i) => i.intent)).size).toBe(10);
    for (const item of intents) {
      expect(item.prompt.length).toBeGreaterThan(5);
      expect(item.tools.length).toBeGreaterThan(0);
      for (const tool of item.tools) expect(TOOLS.has(tool)).toBe(true);
      for (const widget of item.widgets) expect(WIDGETS.has(widget)).toBe(true);
      expect(item.skill === null || ["monthly-sales-review", "company-playbook"].includes(item.skill)).toBe(true);
    }
  });

  it("has 20 evaluation prompts with unique IDs and valid expectations", () => {
    expect(prompts.length).toBe(20);
    expect(new Set(prompts.map((p) => p.id)).size).toBe(20);
    for (const p of prompts) {
      expect(p.prompt.length).toBeGreaterThan(5);
      expect(TOOLS.has(p.expected_tool)).toBe(true);
      expect(WIDGETS.has(p.expected_widget)).toBe(true);
    }
    // Two different intents must expect two different widgets.
    expect(new Set(prompts.map((p) => p.expected_widget).filter(Boolean)).size).toBeGreaterThanOrEqual(3);
  });
});

describe("Step 19 dashboard tools over MCP", () => {
  const MCP_URL = "http://localhost/mcp";
  const RESOURCE = "http://localhost:8787/mcp";
  const ISSUER = "http://localhost:8787/api/auth";
  let token = "";

  async function rpc(method: string, params: Record<string, unknown>, id: number, name?: string) {
    const meta = {
      "io.modelcontextprotocol/protocolVersion": "2026-07-28",
      "io.modelcontextprotocol/clientInfo": { name: "step19-test", version: "1" },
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

  beforeAll(async () => {
    const mig = await SELF.fetch("http://localhost/migrate", { method: "POST", headers: { Authorization: `Bearer ${(env as any).MIGRATE_SECRET || "dev-only-migrate-secret"}` } });
    expect(mig.status).toBe(200);
    await SELF.fetch("http://localhost/api/auth/jwks", { method: "GET" });
    const key = await firstRow<{ id: string; privateKey: string; alg: string | null }>('SELECT id, "privateKey", alg FROM jwks LIMIT 1');
    if (!key) throw new Error("no jwks");
    const jwk = JSON.parse(key.privateKey) as Record<string, unknown>;
    const alg = key.alg ?? (jwk.alg as string) ?? "EdDSA";
    const privateKey = await importJWK(jwk, alg);
    const email = `dash-${Date.now()}@example.com`;
    const signup = await SELF.fetch("http://localhost/api/auth/sign-up/email", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Dash", email, password: "password123" }),
    });
    const body = (await signup.json()) as { user?: { id: string } };
    const member = await firstRow<{ organizationId: string }>('SELECT "organizationId" FROM member WHERE "userId"=$1 LIMIT 1', [body.user?.id]);
    token = await new SignJWT({ sub: body.user?.id, orgId: member?.organizationId, scope: "openid profile offline_access mcp:read mcp:write", aud: RESOURCE, azp: "https://mcp-client.example", iss: ISSUER })
      .setProtectedHeader({ alg, kid: key.id }).setIssuedAt().setExpirationTime("1h").sign(privateKey);
  }, 120000);

  it("registers both dashboard widgets as ui:// resources", async () => {
    const res = await rpc("resources/list", {}, 1);
    const uris = (res.result?.resources ?? []).map((r: { uri: string }) => r.uri);
    expect(uris).toContain("ui://widgets/kpi-card.html");
    expect(uris).toContain("ui://widgets/report-view.html");
  });

  it("links the dashboard tools to their widgets", async () => {
    const res = await rpc("tools/list", {}, 2);
    const byName = new Map((res.result?.tools ?? []).map((t: { name: string }) => [t.name, t]));
    expect((byName.get("get_kpi_summary") as any)?._meta?.ui?.resourceUri).toBe("ui://widgets/kpi-card.html");
    expect((byName.get("get_sales_report_view") as any)?._meta?.ui?.resourceUri).toBe("ui://widgets/report-view.html");
  });

  it("returns KPI and report structured content for an empty company", async () => {
    const kpi = await rpc("tools/call", { name: "get_kpi_summary", arguments: { year: 2026 } }, 3, "get_kpi_summary");
    expect(kpi.result?.isError, JSON.stringify(kpi.result)).toBeFalsy();
    expect(Array.isArray(kpi.result?.structuredContent?.metrics)).toBe(true);
    expect(kpi.result?.structuredContent?.metrics?.length).toBe(4);

    const report = await rpc("tools/call", { name: "get_sales_report_view", arguments: {} }, 4, "get_sales_report_view");
    expect(report.result?.isError).toBeFalsy();
    expect(Array.isArray(report.result?.structuredContent?.sections)).toBe(true);
    expect(report.result?.structuredContent?.sections?.length).toBe(3);
  });
});

