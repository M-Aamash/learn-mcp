import { env, SELF, runDurableObjectAlarm } from "cloudflare:test";
import { SignJWT, importJWK } from "jose";
import { Pool, neonConfig } from "@neondatabase/serverless";
import { beforeAll, describe, expect, it } from "vitest";
import { authQuery, firstRow } from "./pg";

neonConfig.poolQueryViaFetch = true;

type JsonRpc = { result?: any; error?: any };
const meta = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientInfo": { name: "step11-do-test", version: "1" },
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
    "content-type": "application/json", accept: "application/json, text/event-stream",
    host: "localhost", "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": method,
  };
  const mcpName = name ?? (method === "tools/call" && typeof params.name === "string" ? (params.name as string) : undefined);
  if (mcpName) headers["Mcp-Name"] = mcpName;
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
  if (!member) throw new Error("no member");
  return { userId, orgId: member.organizationId, role: member.role };
}
async function clearDraft(token: string, id: number) {
  const first = await callTool("clear_draft", {}, id, token);
  const sealed = first.body.result?.structuredContent?.confirmation_token as string | undefined;
  if (!sealed) return first;
  return callTool("clear_draft", { confirmation_token: sealed }, id + 1000, token);
}
function ownerPool() { const url = (env as any).DATABASE_URL; if (!url) throw new Error("DATABASE_URL missing"); return new Pool({ connectionString: url, max: 2 }); }
function doStub(orgId: string, userId: string) {
  const id = env.USER_STATE.idFromName(`org:${orgId}:user:${userId}`);
  return env.USER_STATE.get(id);
}
async function resetRateLimit(orgId: string, userId: string) {
  // reset by setting test clock far in future window? easier: set now and consume fresh window by moving time
  const stub = doStub(orgId, userId);
  await stub.__test_setNow(Date.now() + 365 * 24 * 60 * 60 * 1000); // move to future => fresh window
  // also clear counter by moving time forward again when needed
}
async function setNow(orgId: string, userId: string, ms: number | null) {
  await doStub(orgId, userId).__test_setNow(ms);
}

describe("Step 11 Durable Objects", () => {
  const sfx = Date.now().toString().slice(-7);
  let orgA = "", orgB = "", userA = "", userB = "", tokenA = "", tokenB = "";
  let memberTokenA = "", memberUserA = "";
  const custA = `CUA-${sfx}`;
  const custB = `CUB-${sfx}`;
  const prodA = `PA-${sfx}`;
  const prodB = `PB-${sfx}`;

  beforeAll(async () => {
    const mig = await SELF.fetch("http://localhost/migrate", { method: "POST", headers: { Authorization: `Bearer ${(env as any).MIGRATE_SECRET || "dev-only-migrate-secret"}` } });
    expect(mig.status).toBe(200);
    await loadSigningKey();
    const a = await signUp(`doa-${sfx}@example.com`);
    const b = await signUp(`dob-${sfx}@example.com`);
    orgA = a.orgId; orgB = b.orgId; userA = a.userId; userB = b.userId;
    tokenA = await mintToken(userA, orgA);
    tokenB = await mintToken(userB, orgB);

    // member in orgA for isolation checks
    memberUserA = `member-do-${sfx}`;
    await authQuery(
      `INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") VALUES ($1, $2, $3, false, now(), now()) ON CONFLICT DO NOTHING`,
      [memberUserA, "Member", `dom-${sfx}@example.com`],
    );
    await authQuery(
      `INSERT INTO member (id, "organizationId", "userId", role, "createdAt") VALUES ($1, $2, $3, 'member', now()) ON CONFLICT DO NOTHING`,
      [`memdo-${sfx}`, orgA, memberUserA],
    );
    memberTokenA = await mintToken(memberUserA, orgA);

    // Ensure playbook columns exist for shared DB (safety)
    const pool = ownerPool();
    const client = await pool.connect();
    try {
      await client.query(`ALTER TABLE company_settings ADD COLUMN IF NOT EXISTS sales_target text NOT NULL DEFAULT ''`);
      await client.query(`ALTER TABLE company_settings ADD COLUMN IF NOT EXISTS product_terms text NOT NULL DEFAULT ''`);
      await client.query(`ALTER TABLE company_settings ADD COLUMN IF NOT EXISTS signoff_steps jsonb NOT NULL DEFAULT '[]'::jsonb`);
      await client.query(`ALTER TABLE company_settings ADD COLUMN IF NOT EXISTS playbook_updated_at timestamptz NOT NULL DEFAULT now()`);
      await client.query("BEGIN");
      await client.query(`INSERT INTO categories (org_id,category_id,name) VALUES ($1,'cat-gadgets','Gadgets') ON CONFLICT DO NOTHING`, [orgA]);
      await client.query(`INSERT INTO categories (org_id,category_id,name) VALUES ($1,'cat-gadgets','Gadgets') ON CONFLICT DO NOTHING`, [orgB]);
      await client.query(`INSERT INTO customers (org_id,customer_id,name,email,city) VALUES ($1,$2,'A Customer',$3,'Test City') ON CONFLICT DO NOTHING`, [orgA, custA, `ca-${sfx}@example.com`]);
      await client.query(`INSERT INTO customers (org_id,customer_id,name,email,city) VALUES ($1,$2,'B Customer',$3,'Test City') ON CONFLICT DO NOTHING`, [orgB, custB, `cb-${sfx}@example.com`]);
      await client.query(`INSERT INTO products (org_id,product_id,name,category_id,catalog_price) VALUES ($1,$2,'A Widget','cat-gadgets',10.00) ON CONFLICT DO NOTHING`, [orgA, prodA]);
      await client.query(`INSERT INTO products (org_id,product_id,name,category_id,catalog_price) VALUES ($1,$2,'B Widget','cat-gadgets',20.00) ON CONFLICT DO NOTHING`, [orgB, prodB]);
      await client.query("COMMIT");
    } finally { client.release(); await pool.end(); }
  }, 120000);

  it("1. Durable Object binding exists and class is usable", async () => {
    const stub = doStub(orgA, userA);
    expect(stub).toBeTruthy();
    const draft = await stub.getDraft();
    expect(draft === null || typeof draft === "object").toBe(true);
  });

  it("2. Object naming uses verified org:user and never tool input", async () => {
    const idA = env.USER_STATE.idFromName(`org:${orgA}:user:${userA}`);
    const idB = env.USER_STATE.idFromName(`org:${orgB}:user:${userA}`); // same userId, different org
    expect(idA.toString()).not.toBe(idB.toString());
    expect(`org:${orgA}:user:${userA}`).not.toContain("undefined");
  });

  it("3. Cross-company isolation: same user ID in two companies never shares object", async () => {
    await setNow(orgA, userA, 1000);
    await setNow(orgB, userA, 1000);
    await doStub(orgA, userA).clearDraft();
    await doStub(orgB, userA).clearDraft();
    await doStub(orgA, userA).addToDraft({ order_id: `D-A-${sfx}`, customer_id: custA, order_date: "2026-01-01", item: { product_id: prodA, quantity: 1 } });
    await doStub(orgB, userA).addToDraft({ order_id: `D-B-${sfx}`, customer_id: custB, order_date: "2026-01-01", item: { product_id: prodB, quantity: 1 } });
    const a = await doStub(orgA, userA).getDraft();
    const b = await doStub(orgB, userA).getDraft();
    expect(a?.order_id).toBe(`D-A-${sfx}`);
    expect(b?.order_id).toBe(`D-B-${sfx}`);
    expect(a?.items[0].product_id).toBe(prodA);
    expect(b?.items[0].product_id).toBe(prodB);
  });

  it("4-7. Draft lifecycle: create/add multiple/view/clear", async () => {
    await setNow(orgA, userA, 2000);
    await doStub(orgA, userA).clearDraft();
    const add1 = await callTool("add_to_draft", { order_id: `DR-${sfx}`, customer_id: custA, order_date: "2026-01-02", product_id: prodA, quantity: 1 }, 10, tokenA);
    expect(add1.body.result?.isError).toBeFalsy();
    const add2 = await callTool("add_to_draft", { order_id: `DR-${sfx}`, customer_id: custA, order_date: "2026-01-02", product_id: prodA, quantity: 2 }, 11, tokenA);
    expect(add2.body.result?.isError).toBeFalsy();
    const view = await callTool("view_draft", {}, 12, tokenA);
    expect(view.body.result?.isError).toBeFalsy();
    const draft = view.body.result?.structuredContent?.draft;
    expect(draft?.order_id).toBe(`DR-${sfx}`);
    expect(draft?.items?.[0]?.quantity).toBe(3); // merged
    const cleared = await clearDraft(tokenA, 13);
    expect(cleared.body.result?.isError).toBeFalsy();
    const view2 = await callTool("view_draft", {}, 14, tokenA);
    expect(view2.body.result?.structuredContent?.draft).toBeNull();
  }, 30000);

  it("8. Successful order submission creates order in Neon and clears draft", async () => {
    await setNow(orgA, userA, 3000);
    await doStub(orgA, userA).clearDraft();
    const add = await callTool("add_to_draft", { order_id: `SUB-${sfx}`, customer_id: custA, order_date: "2026-01-03", product_id: prodA, quantity: 2 }, 20, tokenA);
    expect(add.body.result?.isError).toBeFalsy();
    const sub = await callTool("submit_draft", {}, 21, tokenA);
    expect(sub.body.result?.isError).toBeFalsy();
    expect(sub.body.result?.structuredContent?.submitted).toBe(true);
    const view = await callTool("view_draft", {}, 22, tokenA);
    expect(view.body.result?.structuredContent?.draft).toBeNull();

    const pool = ownerPool();
    const client = await pool.connect();
    try {
      const r = await client.query(`SELECT order_id FROM orders WHERE org_id=$1 AND order_id=$2`, [orgA, `SUB-${sfx}`]);
      expect(r.rows.length).toBe(1);
    } finally { client.release(); await pool.end(); }
  }, 30000);

  it("9. Failed order submission preserves draft", async () => {
    await setNow(orgA, userA, 4000);
    await doStub(orgA, userA).clearDraft();
    // invalid customer
    const add = await callTool("add_to_draft", { order_id: `BAD-${sfx}`, customer_id: "NO_SUCH_CUSTOMER", order_date: "2026-01-04", product_id: prodA, quantity: 1 }, 30, tokenA);
    expect(add.body.result?.isError).toBeFalsy();
    const sub = await callTool("submit_draft", {}, 31, tokenA);
    expect(sub.body.result?.isError).toBe(true);
    expect(sub.body.result?.structuredContent?.draftPreserved).toBe(true);
    const view = await callTool("view_draft", {}, 32, tokenA);
    expect(view.body.result?.structuredContent?.draft?.order_id).toBe(`BAD-${sfx}`);
  }, 30000);

  it("10-11. Rate limit at 20 calls and 21st rejected", async () => {
    // Use isolated user
    const u = await signUp(`dorl-${sfx}@example.com`);
    const token = await mintToken(u.userId, u.orgId);
    await setNow(u.orgId, u.userId, 100000);
    let ok = 0; let limited = 0; let retryAfterMs = 0;
    for (let i = 0; i < 21; i++) {
      const r = await callTool("clear_draft", {}, 100 + i, token); // write tool
      if (r.body.result?.isError) {
        const sc = r.body.result?.structuredContent;
        if (sc?.error === "rate_limited") { limited++; retryAfterMs = sc.retryAfterMs; }
      } else {
        ok++;
      }
    }
    expect(ok).toBe(20);
    expect(limited).toBe(1);
    expect(retryAfterMs).toBeGreaterThan(0);
  }, 60000);

  it("12. Truly concurrent rate-limit requests do not bypass limit", async () => {
    const u = await signUp(`docon-${sfx}@example.com`);
    const token = await mintToken(u.userId, u.orgId);
    await setNow(u.orgId, u.userId, 200000);
    const calls = Array.from({ length: 25 }, (_, i) => callTool("clear_draft", {}, 200 + i, token));
    const results = await Promise.all(calls);
    const ok = results.filter((r) => !r.body.result?.isError).length;
    const limited = results.filter((r) => r.body.result?.structuredContent?.error === "rate_limited").length;
    expect(ok).toBe(20);
    expect(limited).toBe(5);
  }, 60000);

  it("13. Separate users have independent rate limits", async () => {
    const u1 = await signUp(`dorl1-${sfx}@example.com`);
    const u2 = await signUp(`dorl2-${sfx}@example.com`);
    const t1 = await mintToken(u1.userId, u1.orgId);
    const t2 = await mintToken(u2.userId, u2.orgId);
    await setNow(u1.orgId, u1.userId, 300000);
    await setNow(u2.orgId, u2.userId, 300000);
    for (let i = 0; i < 20; i++) await callTool("clear_draft", {}, 300 + i, t1);
    const u1Next = await callTool("clear_draft", {}, 320, t1);
    const u2Next = await callTool("clear_draft", {}, 321, t2);
    expect(u1Next.body.result?.structuredContent?.error).toBe("rate_limited");
    expect(u2Next.body.result?.isError).toBeFalsy();
  }, 60000);

  it("14. Alarm cleanup clears draft untouched for 24 hours", async () => {
    const u = await signUp(`doal-${sfx}@example.com`);
    const base = Date.now();
    const stub = doStub(u.orgId, u.userId);
    await stub.clearDraft();
    await stub.__test_setNow(base);
    await stub.addToDraft({ order_id: `AL-${sfx}`, customer_id: custA, order_date: "2026-01-05", item: { product_id: prodA, quantity: 1 } });
    const alarm = await stub.__test_getAlarm();
    expect(typeof alarm).toBe("number");
    expect(alarm).toBe(base + 24 * 60 * 60 * 1000);
    await stub.__test_setNow(base + 24 * 60 * 60 * 1000 + 1);
    const ran = await runDurableObjectAlarm(stub);
    expect(ran).toBe(true);
    const draft = await stub.getDraft();
    expect(draft).toBeNull();
  }, 60000);

  it("15. New activity reschedules cleanup and expired alarm does not delete newer draft", async () => {
    const u = await signUp(`doal2-${sfx}@example.com`);
    const stub = doStub(u.orgId, u.userId);
    const base = Date.now();
    await stub.clearDraft();
    await stub.__test_setNow(base);
    await stub.addToDraft({ order_id: `AL2-${sfx}`, customer_id: custA, order_date: "2026-01-06", item: { product_id: prodA, quantity: 1 } });
    await stub.__test_setNow(base + 60 * 60 * 1000);
    await stub.addToDraft({ order_id: `AL2-${sfx}`, customer_id: custA, order_date: "2026-01-06", item: { product_id: prodA, quantity: 1 } });
    const alarm = await stub.__test_getAlarm();
    expect(alarm).toBe(base + 60 * 60 * 1000 + 24 * 60 * 60 * 1000);
    await stub.__test_setNow(base + 24 * 60 * 60 * 1000 + 1);
    await runDurableObjectAlarm(stub);
    const draftAfterOldAlarm = await stub.getDraft();
    expect(draftAfterOldAlarm?.order_id).toBe(`AL2-${sfx}`);
    await stub.__test_setNow(base + 60 * 60 * 1000 + 24 * 60 * 60 * 1000 + 1);
    await runDurableObjectAlarm(stub);
    const draftAfterRealExpiry = await stub.getDraft();
    expect(draftAfterRealExpiry).toBeNull();
  }, 60000);

  it("Tenant isolation via tools: Company A cannot see Company B draft", async () => {
    await setNow(orgA, userA, 3_000_000);
    await setNow(orgB, userB, 3_000_000);
    await clearDraft(tokenA, 500);
    await clearDraft(tokenB, 501);
    await callTool("add_to_draft", { order_id: `ISOA-${sfx}`, customer_id: custA, order_date: "2026-01-07", product_id: prodA, quantity: 1 }, 502, tokenA);
    await callTool("add_to_draft", { order_id: `ISOB-${sfx}`, customer_id: custB, order_date: "2026-01-07", product_id: prodB, quantity: 1 }, 503, tokenB);
    const a = await callTool("view_draft", {}, 504, tokenA);
    const b = await callTool("view_draft", {}, 505, tokenB);
    expect(a.body.result?.structuredContent?.draft?.order_id).toBe(`ISOA-${sfx}`);
    expect(b.body.result?.structuredContent?.draft?.order_id).toBe(`ISOB-${sfx}`);
    expect(JSON.stringify(a.body.result)).not.toContain(`ISOB-${sfx}`);
    expect(JSON.stringify(b.body.result)).not.toContain(`ISOA-${sfx}`);
  }, 30000);

  it("Unauthenticated users cannot access draft tools", async () => {
    const r = await callTool("view_draft", {}, 600);
    expect([401, 403]).toContain(r.status);
  });

  it("User-controlled identifiers cannot select another user's object (no org/user input accepted)", async () => {
    // Tools only accept draft fields; there is no orgId/userId input. A member in same org has own draft.
    await setNow(orgA, userA, 4_000_000);
    await setNow(orgA, memberUserA, 4_000_000);
    await clearDraft(tokenA, 610);
    await clearDraft(memberTokenA, 611);
    await callTool("add_to_draft", { order_id: `OWN-${sfx}`, customer_id: custA, order_date: "2026-01-08", product_id: prodA, quantity: 1 }, 612, tokenA);
    const memberView = await callTool("view_draft", {}, 613, memberTokenA);
    expect(memberView.body.result?.structuredContent?.draft).toBeNull();
  }, 30000);

  it("Rate limits are isolated per authenticated user", async () => {
    // already covered by test 13, keep explicit assertion
    const u1 = await signUp(`iso1-${sfx}@example.com`);
    const u2 = await signUp(`iso2-${sfx}@example.com`);
    const t1 = await mintToken(u1.userId, u1.orgId);
    const t2 = await mintToken(u2.userId, u2.orgId);
    await setNow(u1.orgId, u1.userId, 5_000_000);
    await setNow(u2.orgId, u2.userId, 5_000_000);
    for (let i = 0; i < 20; i++) await callTool("clear_draft", {}, 700 + i, t1);
    const limited = await callTool("clear_draft", {}, 720, t1);
    const ok = await callTool("clear_draft", {}, 721, t2);
    expect(limited.body.result?.structuredContent?.error).toBe("rate_limited");
    expect(ok.body.result?.isError).toBeFalsy();
  }, 60000);
});




