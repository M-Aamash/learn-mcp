import { env, SELF } from "cloudflare:test";
import { SignJWT, importJWK } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { applyStripeEvent, assertPlanActive, currentPeriod, evaluateUsage, verifyStripeSignature, type BillingClient, type StripeEvent } from "../src/billing";
import { firstRow, ownerQuery } from "./pg";

// --- In-memory fake of the billing tables (for pure event tests) -------------
function fakeBilling(seed?: { sessions?: Array<[string, string, string]>; plans?: Array<[string, string, string, number]>; subscriptions?: Array<[string, string]> }) {
  const events = new Set<string>();
  const sessions = new Map((seed?.sessions ?? []).map(([id, org, plan]) => [id, { org_id: org, plan_id: plan }]));
  const plans = new Map((seed?.plans ?? []).map(([org, plan, status, epoch]) => [org, { plan_id: plan, status, epoch }]));
  const bySub = new Map(seed?.subscriptions ?? []);
  const calls: Array<{ sql: string; params?: unknown[] }> = [];
  const client: BillingClient = {
    query: async (sql, params = []) => {
      calls.push({ sql, params });
      if (sql.includes("INSERT INTO stripe_events")) {
        if (events.has(String(params[0]))) return { rows: [] };
        events.add(String(params[0]));
        return { rows: [{ event_id: params[0] }] };
      }
      if (sql.includes("FROM checkout_sessions")) {
        const s = sessions.get(String(params[0]));
        return { rows: s ? [{ ...s }] : [] };
      }
      if (sql.includes("UPDATE company_plans SET plan_id = 'free'")) {
        const org = bySub.get(String(params[0]));
        const p = org ? plans.get(org) : undefined;
        if (!p || p.epoch >= Number(params[1])) return { rows: [] };
        p.plan_id = "free"; p.status = "cancelled"; p.epoch = Number(params[1]);
        return { rows: [{ org_id: org }] };
      }
      if (sql.includes("UPDATE company_plans SET plan_id")) {
        const p = plans.get(String(params[0]));
        if (!p || p.epoch >= Number(params[2])) return { rows: [] };
        p.plan_id = String(params[1]); p.status = "active"; p.epoch = Number(params[2]);
        return { rows: [{ org_id: params[0] }] };
      }
      if (sql.includes("UPDATE checkout_sessions")) return { rows: [] };
      return { rows: [] };
    },
  };
  return { client, plans, calls };
}

function checkoutEvent(id: string, created: number, sessionId: string, metadataOrg: string): StripeEvent {
  return { id, type: "checkout.session.completed", created, data: { object: { id: sessionId, metadata: { org_id: metadataOrg } } } };
}

describe("Step 20 plans and usage", () => {
  it("decides the limit from plan, usage and status", () => {
    expect(evaluateUsage({ plan: "free", limit: 100, used: 5, period: "2026-12" }).ok).toBe(true);
    const atLimit = evaluateUsage({ plan: "free", limit: 100, used: 100, period: "2026-12" });
    expect(atLimit.ok).toBe(false);
    if (!atLimit.ok) expect(atLimit.reason).toContain("limit reached");
    const cancelled = evaluateUsage({ plan: "pro", limit: 2000, used: 1, period: "2026-12", status: "cancelled" });
    expect(cancelled.ok).toBe(false);
  });

  it("uses the calendar month as the period", () => {
    expect(currentPeriod(new Date("2026-12-09T10:00:00Z"))).toBe("2026-12");
  });

  it("counts concurrent calls one at a time and never passes the limit", async () => {
    const stub = env.USER_STATE.get(env.USER_STATE.idFromName(`org:concurrent-org`));
    await stub.__test_resetUsage();
    const results = await Promise.all(Array.from({ length: 25 }, () => stub.checkAndConsumeUsage(10, "2026-12")));
    expect(results.filter((r) => r.ok).length).toBe(10);
    expect(results.filter((r) => !r.ok).length).toBe(15);
  });

  it("keeps each company's usage separate", async () => {
    const a = env.USER_STATE.get(env.USER_STATE.idFromName(`org:company-a`));
    const b = env.USER_STATE.get(env.USER_STATE.idFromName(`org:company-b`));
    await a.__test_resetUsage(); await b.__test_resetUsage();
    for (let i = 0; i < 5; i++) await a.checkAndConsumeUsage(10, "2026-12");
    expect((await a.getUsage("2026-12")).used).toBe(5);
    expect((await b.getUsage("2026-12")).used).toBe(0);
  });
});

describe("Step 20 Stripe webhook safety", () => {
  const SECRET = "whsec_test";
  async function signature(payload: string, t: number, secret = SECRET) {
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${t}.${payload}`)));
    return `t=${t},v1=${Array.from(sig).map((b) => b.toString(16).padStart(2, "0")).join("")}`;
  }

  it("verifies a genuine signature and refuses tampered or expired ones", async () => {
    const now = 1_800_000_000;
    const payload = JSON.stringify({ id: "evt_1" });
    const good = await signature(payload, now);
    await expect(verifyStripeSignature(payload, good, SECRET, now)).resolves.toEqual({ ok: true });
    expect((await verifyStripeSignature(payload + "x", good, SECRET, now)).ok).toBe(false);
    expect((await verifyStripeSignature(payload, good, SECRET, now + 3600)).ok).toBe(false);
    expect((await verifyStripeSignature(payload, "garbage", SECRET, now)).ok).toBe(false);
  });

  it("changes the company recorded for the session, never the one in metadata", async () => {
    const { client, plans } = fakeBilling({ sessions: [["cs_1", "org-a", "pro"]], plans: [["org-a", "free", "active", 0], ["org-b", "free", "active", 0]] });
    const res = await applyStripeEvent(client, checkoutEvent("evt_1", 100, "cs_1", "org-b"));
    expect(res.applied).toBe(true);
    expect(plans.get("org-a")?.plan_id).toBe("pro");
    expect(plans.get("org-b")?.plan_id).toBe("free");
  });

  it("applies the same event only once", async () => {
    const { client, plans } = fakeBilling({ sessions: [["cs_1", "org-a", "pro"]], plans: [["org-a", "free", "active", 0]] });
    const event = checkoutEvent("evt_dup", 100, "cs_1", "org-a");
    expect((await applyStripeEvent(client, event)).applied).toBe(true);
    const epoch = plans.get("org-a")?.epoch;
    expect((await applyStripeEvent(client, event)).applied).toBe(false);
    expect(plans.get("org-a")?.epoch).toBe(epoch);
  });

  it("ignores an older event that arrives after a newer one", async () => {
    const { client, plans } = fakeBilling({ sessions: [["cs_new", "org-a", "pro"], ["cs_old", "org-a", "team"]], plans: [["org-a", "free", "active", 0]] });
    expect((await applyStripeEvent(client, checkoutEvent("evt_new", 200, "cs_new", "org-a"))).applied).toBe(true);
    const res = await applyStripeEvent(client, checkoutEvent("evt_old", 100, "cs_old", "org-a"));
    expect(res.applied).toBe(false);
    expect(plans.get("org-a")?.plan_id).toBe("pro");
  });

  it("downgrades and cancels on subscription deletion", async () => {
    const { client, plans } = fakeBilling({ subscriptions: [["sub_1", "org-a"]], plans: [["org-a", "pro", "active", 100]] });
    const event: StripeEvent = { id: "evt_del", type: "customer.subscription.deleted", created: 300, data: { object: { id: "sub_1" } } };
    expect((await applyStripeEvent(client, event)).applied).toBe(true);
    expect(plans.get("org-a")).toMatchObject({ plan_id: "free", status: "cancelled" });
  });

  it("stops background work when the subscription was cancelled", async () => {
    await expect(assertPlanActive(async () => ({ plan_id: "free", status: "cancelled" }))).resolves.toMatchObject({ ok: false });
    await expect(assertPlanActive(async () => ({ plan_id: "pro", status: "active" }))).resolves.toEqual({ ok: true });
    await expect(assertPlanActive(async () => null)).resolves.toEqual({ ok: true });
  });
});

describe("Step 20 live webhook and upgrade authorization", () => {
  const MCP_URL = "http://localhost/mcp";
  const RESOURCE = "http://localhost:8787/mcp";
  const ISSUER = "http://localhost:8787/api/auth";
  let adminToken = "";
  let memberToken = "";
  let orgA = "";

  beforeAll(async () => {
    const mig = await SELF.fetch("http://localhost/migrate", { method: "POST", headers: { Authorization: `Bearer ${(env as any).MIGRATE_SECRET || "dev-only-migrate-secret"}` } });
    expect(mig.status).toBe(200);
    await SELF.fetch("http://localhost/api/auth/jwks", { method: "GET" });
    const key = await firstRow<{ id: string; privateKey: string; alg: string | null }>('SELECT id, "privateKey", alg FROM jwks LIMIT 1');
    if (!key) throw new Error("no jwks");
    const jwk = JSON.parse(key.privateKey) as Record<string, unknown>;
    const alg = key.alg ?? (jwk.alg as string) ?? "EdDSA";
    const privateKey = await importJWK(jwk, alg);
    const signup = await SELF.fetch("http://localhost/api/auth/sign-up/email", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Billing", email: `bill-${Date.now()}@example.com`, password: "password123" }) });
    const body = (await signup.json()) as { user?: { id: string } };
    const member = await firstRow<{ organizationId: string }>('SELECT "organizationId" FROM member WHERE "userId"=$1 LIMIT 1', [body.user?.id]);
    orgA = member?.organizationId ?? "";
    const mint = (userId: string) => new SignJWT({ sub: userId, orgId: orgA, scope: "openid profile offline_access mcp:read mcp:write", aud: RESOURCE, azp: "https://mcp-client.example", iss: ISSUER })
      .setProtectedHeader({ alg, kid: key.id }).setIssuedAt().setExpirationTime("1h").sign(privateKey);
    adminToken = await mint(body.user!.id);
    const memberId = `member-bill-${Date.now()}`;
    await ownerQuery(`INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") VALUES ($1,'M',$2,false,now(),now()) ON CONFLICT DO NOTHING`, [memberId, `${memberId}@example.com`]);
    await ownerQuery(`INSERT INTO member (id, "organizationId", "userId", role, "createdAt") VALUES ($1,$2,$3,'member',now()) ON CONFLICT DO NOTHING`, [`m-${memberId}`, orgA, memberId]);
    memberToken = await mint(memberId);
    await ownerQuery(`INSERT INTO company_plans (org_id, plan_id) VALUES ($1,'free') ON CONFLICT (org_id) DO NOTHING`, [orgA]);
  }, 120000);

  it("refuses an upgrade from a member who is not an owner or admin", async () => {
    const res = await SELF.fetch(MCP_URL, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", host: "localhost", "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": "tools/call", "Mcp-Name": "upgrade_plan", Authorization: `Bearer ${memberToken}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "upgrade_plan", arguments: { plan_id: "pro" }, _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientInfo": { name: "billing-test", version: "1" }, "io.modelcontextprotocol/clientCapabilities": {} } } }),
    });
    const body = (await res.json()) as { result?: { isError?: boolean; content?: Array<{ text?: string }> } };
    expect(body.result?.isError).toBe(true);
    expect(body.result?.content?.[0]?.text).toContain("owner or admin");
  });

  it("accepts a signed Stripe webhook once and ignores a replay", async () => {
    const sessionId = `cs_test_${Date.now()}`;
    await ownerQuery(`INSERT INTO checkout_sessions (session_id, org_id, plan_id, created_by) VALUES ($1,$2,'pro','tester') ON CONFLICT DO NOTHING`, [sessionId, orgA]);
    const event = { id: `evt_test_${Date.now()}`, type: "checkout.session.completed", created: Math.floor(Date.now() / 1000), data: { object: { id: sessionId } } };
    const payload = JSON.stringify(event);
    const secret = "test-only-stripe-webhook-secret";
    const t = Math.floor(Date.now() / 1000);
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${t}.${payload}`)));
    const header = `t=${t},v1=${Array.from(sig).map((b) => b.toString(16).padStart(2, "0")).join("")}`;

    const first = await SELF.fetch("http://localhost/stripe/webhook", { method: "POST", headers: { "stripe-signature": header, "content-type": "application/json" }, body: payload });
    expect(first.status).toBe(200);
    expect(((await first.json()) as { applied?: boolean }).applied).toBe(true);
    const plan = await ownerQuery<{ plan_id: string }>(`SELECT plan_id FROM company_plans WHERE org_id=$1`, [orgA]);
    expect(plan[0].plan_id).toBe("pro");

    const second = await SELF.fetch("http://localhost/stripe/webhook", { method: "POST", headers: { "stripe-signature": header, "content-type": "application/json" }, body: payload });
    expect(((await second.json()) as { applied?: boolean }).applied).toBe(false);

    const bad = await SELF.fetch("http://localhost/stripe/webhook", { method: "POST", headers: { "stripe-signature": "t=1,v1=deadbeef", "content-type": "application/json" }, body: payload });
    expect(bad.status).toBe(400);
  });
});

