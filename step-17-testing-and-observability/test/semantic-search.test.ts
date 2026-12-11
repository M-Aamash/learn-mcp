import { env, SELF } from "cloudflare:test";
import { SignJWT, importJWK } from "jose";
import { Pool, neonConfig } from "@neondatabase/serverless";
import { beforeAll, describe, expect, it } from "vitest";
import { authQuery, firstRow } from "./pg";

neonConfig.poolQueryViaFetch = true;

type JsonRpc = { result?: { content?: Array<{ text?: string }>; structuredContent?: any; isError?: boolean; tools?: Array<{ name: string }> }; error?: any };
const meta = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientInfo": { name: "s8", version: "1" }, "io.modelcontextprotocol/clientCapabilities": {} };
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
  if (!row) throw new Error("no jwks"); const jwk = JSON.parse(row.privateKey) as Record<string, unknown>;
  keyAlg = (row.alg ?? (jwk.alg as string) ?? "EdDSA"); keyId = row.id; privateKey = await importJWK(jwk, keyAlg);
}
async function mintToken(userId: string, orgId: string) {
  return new SignJWT({ sub: userId, orgId, scope: "openid profile offline_access mcp:read mcp:write", aud: RESOURCE, azp: "https://mcp-client.example", iss: ISSUER })
    .setProtectedHeader({ alg: keyAlg, kid: keyId }).setIssuedAt().setExpirationTime("1h").sign(privateKey);
}
async function signUp(email: string) {
  const res = await SELF.fetch("http://localhost/api/auth/sign-up/email", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "T", email, password: "password123" }) });
  const body = (await res.json().catch(() => null)) as { user?: { id: string } } | null;
  const userId = body?.user?.id; if (!userId) throw new Error("signup failed");
  const member = await firstRow<{ organizationId: string; role: string }>('SELECT "organizationId", role FROM member WHERE "userId"=$1 LIMIT 1', [userId]);
  if (!member) throw new Error("no member"); return { userId, orgId: member.organizationId, role: member.role };
}
function ownerPool() { const url = (env as any).DATABASE_URL; if (!url) throw new Error("DATABASE_URL missing"); return new Pool({ connectionString: url, max: 2 }); }

function hashString(input: string) { let h = 2166136261; for (let i=0;i<input.length;i++){h^=input.charCodeAt(i); h=Math.imul(h,16777619);} return h>>>0; }
function mulberry32(seed:number){ return function(){ let t=(seed+=0x6D2B79F5); t=Math.imul(t^(t>>>15),t|1); t^=t+Math.imul(t^(t>>>7),t|61); return ((t^(t>>>14))>>>0)/4294967296; }; }
function detEmbed(text:string){ const normalized=text.toLowerCase().replace(/[^a-z0-9\s]/g," ").replace(/\s+/g," ").trim(); const tokens=normalized?normalized.split(" "):["empty"]; const v=new Array(1024).fill(0); for(const tok of tokens){ const h=hashString(tok); const idx=h%1024; const sign=((h>>>1)&1)===0?1:-1; v[idx]+=sign; const idx2=hashString(tok+"_2")%1024; v[idx2]+=sign*0.5; } const whole=hashString(normalized||"empty"); const rand=mulberry32(whole); for(let i=0;i<32;i++){ const idx=Math.floor(rand()*1024); v[idx]+=(rand()*2-1)*0.1; } let norm=0; for(let i=0;i<1024;i++) norm+=v[i]*v[i]; norm=Math.sqrt(norm)||1; for(let i=0;i<1024;i++) v[i]/=norm; return v; }
function vecLiteral(v:number[]){ return `[${v.join(",")}]`; }

async function seedPolicies(orgId: string, docId: string, title: string, rules: string[]) {
  const pool = ownerPool(); const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`INSERT INTO policy_documents (org_id,document_id,title,updated_at) VALUES ($1,$2,$3,now()) ON CONFLICT (org_id,document_id) DO UPDATE SET title=EXCLUDED.title, updated_at=now()`, [orgId,docId,title]);
    await client.query(`DELETE FROM policy_passages WHERE org_id=$1 AND document_id=$2`, [orgId,docId]);
    for (let i=0;i<rules.length;i++) {
      const line=i+1; const content=rules[i];
      await client.query(`INSERT INTO policy_passages (org_id,document_id,line,content,embedding) VALUES ($1,$2,$3,$4,$5::vector)`, [orgId,docId,line,content,vecLiteral(detEmbed(content))]);
    }
    await client.query("COMMIT");
  } finally { client.release(); await pool.end(); }
}

describe("Step 08 semantic search", () => {
  let orgA="", orgB="", tokenA="", tokenB="", userA="", userB="";
  beforeAll(async () => {
    const mig = await SELF.fetch("http://localhost/migrate", { method: "POST", headers: { Authorization: `Bearer ${(env as any).MIGRATE_SECRET || "dev-only-migrate-secret"}` } });
    expect(mig.status).toBe(200);
    await loadSigningKey();
    const sfx = Date.now().toString().slice(-7);
    const a = await signUp(`s8a-${sfx}@example.com`);
    const b = await signUp(`s8b-${sfx}@example.com`);
    userA=a.userId; orgA=a.orgId; userB=b.userId; orgB=b.orgId;
    tokenA = await mintToken(userA, orgA); tokenB = await mintToken(userB, orgB);
    await seedPolicies(orgA, "a-policies", "Company A Sales Policies", [
      "1. Discount rule: New customers may receive up to 10% discount with manager approval.",
      "2. Returns rule: Unopened items may be returned within 30 days for a full refund.",
      "3. Credit terms: Standard credit term is Net 30 for approved business accounts.",
    ]);
    await seedPolicies(orgB, "b-policies", "Company B Sales Policies", [
      "1. Discount rule: New customers may receive up to 5% discount with supervisor approval.",
      "2. Returns rule: Unopened items may be returned within 15 days for a full refund.",
      "3. Credit terms: Standard credit term is Net 15 for approved business accounts.",
    ]);
  }, 120000);

  it("registers Step 08 tools", async () => {
    const list = await rpc("tools/list", {}, 1, undefined, tokenA);
    const names = (list.body.result?.tools ?? []).map((t:any)=>t.name);
    for (const n of ["search_sales_policy","find_products","add_policy_document"]) expect(names).toContain(n);
  });

  it("search_sales_policy returns cited passages for own company", async () => {
    const r = await callTool("search_sales_policy", { question: "What discount can a new customer get?" }, 2, tokenA);
    expect(r.body.result?.isError).toBeFalsy();
    const sc = r.body.result?.structuredContent;
    expect(sc.abstained).toBe(false);
    expect(sc.matches.length).toBeGreaterThan(0);
    expect(sc.matches[0].document).toContain("Company A");
    expect(sc.matches[0].line).toBeGreaterThan(0);
  }, 30000);

  it("search_sales_policy abstains for off-topic question", async () => {
    const r = await callTool("search_sales_policy", { question: "Do you offer interplanetary rocket shipping?" }, 3, tokenA);
    expect(r.body.result?.isError).toBeFalsy();
    expect(r.body.result?.structuredContent?.abstained).toBe(true);
  }, 30000);

  it("tenant isolation: Company A search never returns Company B passages", async () => {
    const r = await callTool("search_sales_policy", { question: "discount new customer" }, 4, tokenA);
    const s = JSON.stringify(r.body.result?.structuredContent ?? {});
    expect(s).not.toContain("Company B");
    expect(s).not.toContain(orgB);
  }, 30000);

  it("add_policy_document is admin-only and rejects normal member", async () => {
    // make B user member in orgA? easier: create member role user in orgA
    const sfx = Date.now().toString().slice(-6);
    const m = await signUp(`s8m-${sfx}@example.com`);
    await authQuery(`INSERT INTO member (id, "organizationId", "userId", role, "createdAt") VALUES ($1, $2, $3, 'member', $4) ON CONFLICT DO NOTHING`, [crypto.randomUUID(), orgA, m.userId, new Date().toISOString()]);
    const memberToken = await mintToken(m.userId, orgA);
    const r = await callTool("add_policy_document", { document_id: "x", title: "X", content: "1. Rule one" }, 5, memberToken);
    expect(r.body.result?.isError).toBe(true);
    expect((r.body.result?.content?.[0]?.text ?? "").toLowerCase()).toContain("admin");
  }, 30000);

  it("add_policy_document works for admin and replaces previous version", async () => {
    const r = await callTool("add_policy_document", { document_id: "a-policies", title: "Company A Sales Policies", content: "1. Discount rule: New customers may receive up to 10% discount with manager approval.\n2. Returns rule: Unopened items may be returned within 30 days for a full refund.\n3. Credit terms: Standard credit term is Net 30 for approved business accounts.\n4. New rule: Free delivery over $200." }, 6, tokenA);
    expect(r.body.result?.isError).toBeFalsy();
    expect(r.body.result?.structuredContent?.passageCount).toBe(4);
  }, 30000);
});


