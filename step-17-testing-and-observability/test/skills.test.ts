import { env, SELF } from "cloudflare:test";
import { SignJWT, importJWK } from "jose";
import { Pool, neonConfig } from "@neondatabase/serverless";
import { beforeAll, describe, expect, it } from "vitest";
import { authQuery, firstRow } from "./pg";

neonConfig.poolQueryViaFetch = true;

type JsonRpc = {
  result?: any;
  error?: any;
};
const meta = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientInfo": { name: "step10-skills-test", version: "1" },
  "io.modelcontextprotocol/clientCapabilities": {},
};
const MCP_URL = "http://localhost/mcp";
const RESOURCE = "http://localhost:8787/mcp";
const ISSUER = "http://localhost:8787/api/auth";

let privateKey: CryptoKey | Uint8Array;
let keyAlg = "EdDSA";
let keyId: string | undefined;

function mcpNameFor(method: string, params: Record<string, unknown>): string | undefined {
  if (method === "tools/call" && typeof params.name === "string") return params.name;
  if ((method === "resources/read" || method === "resources/subscribe" || method === "resources/unsubscribe") && typeof params.uri === "string") return params.uri;
  if (method.startsWith("tasks/") && typeof params.taskId === "string") return params.taskId;
  return undefined;
}

async function rpc(method: string, params: Record<string, unknown>, id: number, name?: string, token?: string) {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    host: "localhost",
    "MCP-Protocol-Version": "2026-07-28",
    "Mcp-Method": method,
  };
  const mcpName = name ?? mcpNameFor(method, params);
  if (mcpName) headers["Mcp-Name"] = mcpName;
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await SELF.fetch(MCP_URL, {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params: { ...params, _meta: meta } }),
  });
  return { status: res.status, body: ((await res.json().catch(() => null)) as JsonRpc | null) ?? {} };
}
function callTool(name: string, args: Record<string, unknown>, id: number, token?: string) {
  return rpc("tools/call", { name, arguments: args }, id, name, token);
}
async function loadSigningKey() {
  await SELF.fetch("http://localhost/api/auth/jwks", { method: "GET" });
  const row = await firstRow<{
    id: string; privateKey: string; alg: string | null;
  }>('SELECT id, "privateKey", alg FROM jwks LIMIT 1');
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
  const res = await SELF.fetch("http://localhost/api/auth/sign-up/email", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "T", email, password: "password123" }),
  });
  const body = (await res.json().catch(() => null)) as { user?: { id: string } } | null;
  const userId = body?.user?.id;
  if (!userId) throw new Error("signup failed");
  const member = await firstRow<{ organizationId: string; role: string }>('SELECT "organizationId", role FROM member WHERE "userId"=$1 LIMIT 1', [userId]);
  if (!member) throw new Error("no member");
  return { userId, orgId: member.organizationId, role: member.role };
}
function ownerPool() {
  const url = (env as any).DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL missing");
  return new Pool({ connectionString: url, max: 2 });
}

async function ensurePlaybookColumns() {
  const pool = ownerPool();
  const client = await pool.connect();
  try {
    await client.query(`ALTER TABLE company_settings ADD COLUMN IF NOT EXISTS sales_target text NOT NULL DEFAULT ''`);
    await client.query(`ALTER TABLE company_settings ADD COLUMN IF NOT EXISTS product_terms text NOT NULL DEFAULT ''`);
    await client.query(`ALTER TABLE company_settings ADD COLUMN IF NOT EXISTS signoff_steps jsonb NOT NULL DEFAULT '[]'::jsonb`);
    await client.query(`ALTER TABLE company_settings ADD COLUMN IF NOT EXISTS playbook_updated_at timestamptz NOT NULL DEFAULT now()`);
  } finally {
    client.release();
    await pool.end();
  }
}

describe("Step 10 Skills over MCP", () => {
  let orgA = "", orgB = "";
  let adminA = "", adminB = "";
  let tokenA = "", tokenB = "";
  let memberTokenA = "";
  const sfx = Date.now().toString().slice(-7);

  beforeAll(async () => {
    const mig = await SELF.fetch("http://localhost/migrate", {
      method: "POST",
      headers: { Authorization: `Bearer ${(env as any).MIGRATE_SECRET || "dev-only-migrate-secret"}` },
    });
    expect(mig.status).toBe(200);
    await loadSigningKey();
    await ensurePlaybookColumns();

    const a = await signUp(`s10a-${sfx}@example.com`);
    const b = await signUp(`s10b-${sfx}@example.com`);
    orgA = a.orgId; orgB = b.orgId;
    adminA = a.userId; adminB = b.userId;
    tokenA = await mintToken(adminA, orgA);
    tokenB = await mintToken(adminB, orgB);

    // Create a member (not admin) in orgA for authorization tests
    const memberId = `member-s10-${sfx}`;
    await authQuery(
      `INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") VALUES ($1, $2, $3, false, now(), now()) ON CONFLICT DO NOTHING`,
      [memberId, "Member", `s10m-${sfx}@example.com`],
    );
    await authQuery(
      `INSERT INTO member (id, "organizationId", "userId", role, "createdAt") VALUES ($1, $2, $3, 'member', now()) ON CONFLICT DO NOTHING`,
      [`mem-${sfx}`, orgA, memberId],
    );
    memberTokenA = await mintToken(memberId, orgA);

    // Seed distinct playbooks as plain data
    const pA = await callTool("update_company_playbook", {
      sales_target: "Company A target $50,000 monthly",
      product_terms: "Company A terms: net 30.",
      signoff_steps: ["A manager review", "A finance sign-off"],
    }, 10, tokenA);
    expect(pA.body.result?.isError).toBeFalsy();

    const pB = await callTool("update_company_playbook", {
      sales_target: "Company B target €20,000 quarterly",
      product_terms: "Company B terms: prepaid.",
      signoff_steps: ["B owner approval"],
    }, 11, tokenB);
    expect(pB.body.result?.isError).toBeFalsy();
  }, 120000);

  it("1. Shared skill discovery - skills/list includes monthly-sales-review", async () => {
    const r = await rpc("skills/list", {}, 1, undefined, tokenA);
    expect(r.status).toBe(200);
    const skills = r.body.result?.skills ?? [];
    const names = skills.map((s: any) => s.frontmatter?.name);
    expect(names).toContain("monthly-sales-review");
  });

  it("2. Shared skill retrieval - skills/get returns monthly-sales-review", async () => {
    const r = await rpc("skills/get", { uri: "skill://monthly-sales-review/SKILL.md" }, 2, undefined, tokenA);
    expect(r.status).toBe(200);
    const skill = r.body.result?.skill;
    expect(skill?.frontmatter?.name).toBe("monthly-sales-review");
    expect(skill?.uri).toBe("skill://monthly-sales-review/SKILL.md");
    expect(Array.isArray(skill?.resources)).toBe(true);
  });

  it("3. Company-specific skill discovery - skills/list includes company-playbook", async () => {
    const r = await rpc("skills/list", {}, 3, undefined, tokenA);
    const skills = r.body.result?.skills ?? [];
    const names = skills.map((s: any) => s.frontmatter?.name);
    expect(names).toContain("company-playbook");
  });

  it("4. Company-specific skill retrieval - company-playbook contains only that company's data", async () => {
    const a = await rpc("skills/get", { uri: "skill://company-playbook/SKILL.md" }, 4, undefined, tokenA);
    const b = await rpc("skills/get", { uri: "skill://company-playbook/SKILL.md" }, 5, undefined, tokenB);
    expect(a.body.result?.skill?.frontmatter?.name).toBe("company-playbook");
    expect(b.body.result?.skill?.frontmatter?.name).toBe("company-playbook");
    // Content isolation verified through resources/read below and digests
    expect(JSON.stringify(a.body.result)).not.toContain(orgB);
    expect(JSON.stringify(b.body.result)).not.toContain(orgA);
  });

  it("5. Skill resource reading - resources/read returns skill files", async () => {
    const shared = await rpc("resources/read", { uri: "skill://monthly-sales-review/SKILL.md" }, 6, undefined, tokenA);
    expect(shared.status).toBe(200);
    const text = shared.body.result?.contents?.[0]?.text ?? "";
    expect(text).toContain("name: monthly-sales-review");
    expect(text).toContain("get_sales_summary");
    expect(text).toContain("Never invent sales figures");

    const playbook = await rpc("resources/read", { uri: "skill://company-playbook/SKILL.md" }, 7, undefined, tokenA);
    expect(playbook.status).toBe(200);
    const ptext = playbook.body.result?.contents?.[0]?.text ?? "";
    expect(ptext).toContain("name: company-playbook");
    expect(ptext).toContain("Company A target $50,000 monthly");
    expect(ptext).not.toContain("Company B target");
  });

  it("6. Tenant A cannot access Tenant B's playbook content", async () => {
    const read = await rpc("resources/read", { uri: "skill://company-playbook/SKILL.md" }, 8, undefined, tokenA);
    const text = JSON.stringify(read.body.result ?? {});
    expect(text).toContain("Company A target");
    expect(text).not.toContain("Company B target");
    expect(text).not.toContain(orgB);

    const list = await rpc("skills/list", {}, 9, undefined, tokenA);
    expect(JSON.stringify(list.body.result ?? {})).not.toContain(orgB);
  });

  it("7. Tenant B cannot access Tenant A's playbook content", async () => {
    const read = await rpc("resources/read", { uri: "skill://company-playbook/SKILL.md" }, 10, undefined, tokenB);
    const text = JSON.stringify(read.body.result ?? {});
    expect(text).toContain("Company B target");
    expect(text).not.toContain("Company A target");
    expect(text).not.toContain(orgA);
  });

  it("8. Member cannot update company playbook", async () => {
    const r = await callTool("update_company_playbook", { sales_target: "hijack" }, 11, memberTokenA);
    expect(r.body.result?.isError).toBe(true);
    const text = (r.body.result?.content?.[0]?.text ?? "").toLowerCase();
    expect(text).toMatch(/admin|role|forbidden|not authorized/);
  });

  it("9. Admin can update their own company playbook", async () => {
    const r = await callTool("update_company_playbook", {
      sales_target: "Company A target $60,000 monthly",
      signoff_steps: ["A manager review", "A finance sign-off", "A CEO sign-off"],
    }, 12, tokenA);
    expect(r.body.result?.isError).toBeFalsy();
    expect(r.body.result?.structuredContent?.sales_target).toContain("$60,000");
    expect(r.body.result?.structuredContent?.signoff_steps).toHaveLength(3);
  });

  it("10. Invalid and oversized settings are rejected", async () => {
    const tooLong = await callTool("update_company_playbook", { sales_target: "x".repeat(201) }, 13, tokenA);
    expect(tooLong.body.result?.isError).toBe(true);

    const badSteps = await callTool("update_company_playbook", { signoff_steps: ["ok", ""] }, 14, tokenA);
    expect(badSteps.body.result?.isError).toBe(true);

    const tooMany = await callTool("update_company_playbook", { signoff_steps: Array.from({ length: 11 }, (_, i) => `step ${i}`) }, 15, tokenA);
    expect(tooMany.body.result?.isError).toBe(true);

    const badType = await rpc("tools/call", { name: "update_company_playbook", arguments: { signoff_steps: "not-array" } }, 16, "update_company_playbook", tokenA);
    expect(badType.body.result?.isError || badType.body.error).toBeTruthy();
  });

  it("11. Cache scope is private for company-specific content", async () => {
    const list = await rpc("skills/list", {}, 17, undefined, tokenA);
    expect(list.body.result?.cacheScope).toBe("private");

    const get = await rpc("skills/get", { uri: "skill://company-playbook/SKILL.md" }, 18, undefined, tokenA);
    expect(get.body.result?.cacheScope).toBe("private");
  });

  it("12. Skill digest changes when settings change", async () => {
    const before = await rpc("skills/get", { uri: "skill://company-playbook/SKILL.md" }, 19, undefined, tokenA);
    const digestBefore = before.body.result?.skill?.resources?.[0]?.digest;
    expect(typeof digestBefore).toBe("string");

    const upd = await callTool("update_company_playbook", { product_terms: "Company A terms: net 45, updated." }, 20, tokenA);
    expect(upd.body.result?.isError).toBeFalsy();

    const after = await rpc("skills/get", { uri: "skill://company-playbook/SKILL.md" }, 21, undefined, tokenA);
    const digestAfter = after.body.result?.skill?.resources?.[0]?.digest;
    expect(typeof digestAfter).toBe("string");
    expect(digestAfter).not.toBe(digestBefore);
  }, 30000);

  it("13. Existing Step 09 tools and widgets still work", async () => {
    const tools = await rpc("tools/list", {}, 22, undefined, tokenA);
    const names = (tools.body.result?.tools ?? []).map((t: any) => t.name);
    expect(names).toContain("list_orders");
    expect(names).toContain("get_sales_summary");
    expect(names).toContain("open_order_form");
    expect(names).toContain("create_order");

    const resources = await rpc("resources/list", {}, 23, undefined, tokenA);
    const uris = (resources.body.result?.resources ?? []).map((r: any) => r.uri);
    expect(uris).toContain("ui://widgets/orders-table.html");
    expect(uris).toContain("ui://widgets/sales-chart.html");
    expect(uris).toContain("ui://widgets/order-form.html");

    const open = await callTool("open_order_form", {}, 24, tokenA);
    expect(open.body.result?.isError).toBeFalsy();
  });

  it("14. Authentication and authorization remain enforced", async () => {
    const noAuthList = await rpc("skills/list", {}, 25);
    // Protected MCP endpoint should reject unauthenticated requests
    expect([401, 403]).toContain(noAuthList.status);

    const noAuthTool = await callTool("update_company_playbook", { sales_target: "x" }, 26);
    expect([401, 403]).toContain(noAuthTool.status);
  });
});

