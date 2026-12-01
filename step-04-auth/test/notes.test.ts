import { env, SELF } from "cloudflare:test";
import { SignJWT, importJWK } from "jose";
import { beforeAll, describe, expect, it } from "vitest";

type JsonRpc = {
  result?: {
    content?: Array<{ text?: string }>;
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
    tools?: Array<{ name: string }>;
    prompts?: Array<{ name: string }>;
    resources?: Array<{ uri: string }>;
    resourceTemplates?: Array<{ uriTemplate: string }>;
  };
  error?: { message?: string };
};

const meta = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientInfo": { name: "step-04-test", version: "1.0.0" },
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
  // Ensure a JWKS key exists by hitting the JWKS endpoint.
  await SELF.fetch("http://localhost/api/auth/jwks", { method: "GET" });
  const row = await env.DB.prepare("SELECT id, privateKey, alg FROM jwks LIMIT 1").first<{ id: string; privateKey: string; alg: string | null }>();
  if (!row) throw new Error("no jwks key found");
  const jwk = JSON.parse(row.privateKey) as Record<string, unknown>;
  keyAlg = (row.alg ?? (jwk.alg as string) ?? "EdDSA");
  keyId = row.id;
  privateKey = await importJWK(jwk, keyAlg);
}

async function mintToken(userId: string, orgId: string) {
  return new SignJWT({
    sub: userId, orgId, scope: "openid profile offline_access mcp:read", aud: RESOURCE, azp: "https://mcp-client.example", iss: ISSUER,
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
  const member = await env.DB.prepare("SELECT organizationId, role FROM member WHERE userId = ? LIMIT 1")
    .bind(userId).first<{ organizationId: string; role: string }>();
  if (!member) throw new Error("personal org not found");
  return { userId, orgId: member.organizationId, role: member.role };
}

describe("step 04 auth", () => {
  beforeAll(async () => {
    const response = await SELF.fetch("http://localhost/migrate", { method: "POST", headers: { Authorization: "Bearer dev-only-migrate-secret" } });
    expect(response.status).toBe(200);
    await loadSigningKey();
  }, 30_000);

  it("runs Better Auth migrations on D1", async () => {
    const response = await SELF.fetch("http://localhost/migrate", { method: "POST", headers: { Authorization: "Bearer dev-only-migrate-secret" } });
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

  it("keeps notes private per user and refuses the admin tool for members", async () => {
    const suffix = Date.now();
    const userA = await signUp(`user-a-${suffix}@example.com`);
    const userB = await signUp(`user-b-${suffix}@example.com`);
    const tokenA = await mintToken(userA.userId, userA.orgId);
    const tokenB = await mintToken(userB.userId, userB.orgId);
    const created = await callTool("create_note", { text: "Called Acme Foods", customer: "Acme Foods", kind: "call" }, 2, tokenA);
    expect(created.status).toBe(200);
    const noteId = (created.body.result?.structuredContent?.note as { id: string })?.id;
    expect(noteId).toBeTruthy();

    const gotByB = await callTool("get_note", { id: noteId! }, 3, tokenB);
    expect(gotByB.body.result?.isError).toBe(true);

    const listedAsB = await callTool("list_notes", {}, 4, tokenB);
    const notesB = (listedAsB.body.result?.structuredContent?.notes ?? []) as Array<{ id: string }>;
    expect(notesB.some((n) => n.id === noteId)).toBe(false);

    await env.DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)")
      .bind(crypto.randomUUID(), userA.orgId, userB.userId, "member", new Date().toISOString()).run();
    const tokenBInA = await mintToken(userB.userId, userA.orgId);

    const refused = await callTool("list_company_members", {}, 5, tokenBInA);
    expect(refused.body.result?.isError).toBe(true);

    const adminList = await callTool("list_company_members", {}, 6, tokenA);
    expect(adminList.status).toBe(200);
    expect(adminList.body.result?.isError).toBeFalsy();
  }, 30000);

  it("exposes step 01 greet and get_time tools", async () => {
    const suffix = Date.now();
    const user = await signUp(`user-greet-${suffix}@example.com`);
    const token = await mintToken(user.userId, user.orgId);

    const greet = await callTool("greet", { name: "Aamash" }, 10, token);
    expect(greet.status).toBe(200);
    expect(greet.body.result?.isError).toBeFalsy();
    expect(greet.body.result?.content?.[0]?.text).toContain("Aamash");

    const time = await callTool("get_time", { timezone: "UTC" }, 11, token);
    expect(time.status).toBe(200);
    expect(time.body.result?.isError).toBeFalsy();
    expect(time.body.result?.content?.[0]?.text).toContain("UTC");

    const prompts = await rpc("prompts/list", {}, 12, undefined, token);
    expect(prompts.status).toBe(200);
    expect(prompts.body.result?.prompts?.some((p) => p.name === "summarize_notes")).toBe(true);

    const resources = await rpc("resources/templates/list", {}, 13, undefined, token);
    expect(resources.status).toBe(200);
    expect(resources.body.result?.resourceTemplates?.some((r) => r.uriTemplate.includes("note://"))).toBe(true);
  }, 30000);
});
