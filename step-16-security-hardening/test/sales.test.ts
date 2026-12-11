import { env, SELF } from "cloudflare:test";
import { SignJWT, importJWK } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { firstRow } from "./pg";

type JsonRpc = {
  result?: {
    content?: Array<{ text?: string }>;
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
    tools?: Array<{ name: string }>;
  };
  error?: { message?: string };
};

const meta = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientInfo": { name: "step-06-test", version: "1.0.0" },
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
  return new SignJWT({
    sub: userId, orgId, scope: "openid profile offline_access mcp:read mcp:write", aud: RESOURCE, azp: "https://mcp-client.example", iss: ISSUER,
  }).setProtectedHeader({ alg: keyAlg, kid: keyId }).setIssuedAt().setExpirationTime("1h").sign(privateKey);
}

async function signUp(email: string) {
  const response = await SELF.fetch("http://localhost/api/auth/sign-up/email", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "Test User", email, password: "password123" }),
  });
  const body = (await response.json().catch(() => null)) as { user?: { id: string } } | null;
  const userId = body?.user?.id;
  if (!userId) throw new Error(`sign-up failed: ${response.status}`);
  const member = await firstRow<{ organizationId: string; role: string }>('SELECT "organizationId", role FROM member WHERE "userId"=$1 LIMIT 1', [userId]);
  if (!member) throw new Error("personal org not found");
  return { userId, orgId: member.organizationId, role: member.role };
}

describe("step 08 production data tools", () => {
  beforeAll(async () => {
    const response = await SELF.fetch("http://localhost/migrate", { method: "POST", headers: { Authorization: `Bearer ${(env as any).MIGRATE_SECRET || "dev-only-migrate-secret"}` } });
    expect(response.status).toBe(200);
    await loadSigningKey();
  }, 30_000);

  it("runs Better Auth migrations on D1", async () => {
    const response = await SELF.fetch("http://localhost/migrate", { method: "POST", headers: { Authorization: `Bearer ${(env as any).MIGRATE_SECRET || "dev-only-migrate-secret"}` } });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { ok: boolean };
    expect(body.ok).toBe(true);
  });

  it("rejects an unauthenticated MCP request with 401", async () => {
    const { status, headers } = await rpc("tools/list", {}, 1);
    expect(status).toBe(401);
    expect(headers.get("www-authenticate")).toContain("resource_metadata");
  });

  it("serves protected resource metadata", async () => {
    const response = await SELF.fetch("http://localhost/.well-known/oauth-protected-resource", { method: "GET" });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { resource?: string };
    expect(body.resource).toBe("http://localhost:8787/mcp");
  });

  it("exposes required tools and preserves greet/get_time", async () => {
    const suffix = Date.now();
    const user = await signUp(`user-step06-${suffix}@example.com`);
    const token = await mintToken(user.userId, user.orgId);
    const list = await rpc("tools/list", {}, 2, undefined, token);
    expect(list.status).toBe(200);
    const names = (list.body.result?.tools ?? []).map((t) => t.name);
    for (const n of ["greet","get_time","describe_schema","answer_business_question","compare_designs","list_orders","get_sales_summary","create_order"]) {
      expect(names).toContain(n);
    }
    const greet = await callTool("greet", { name: "Aamash" }, 3, token);
    expect(greet.status).toBe(200);
    expect(greet.body.result?.content?.[0]?.text).toContain("Aamash");
    const time = await callTool("get_time", { timezone: "UTC" }, 4, token);
    expect(time.status).toBe(200);
    expect(time.body.result?.content?.[0]?.text).toContain("UTC");
  }, 30000);
});



