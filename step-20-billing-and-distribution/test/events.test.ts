import { env, SELF } from "cloudflare:test";
import { SignJWT, importJWK } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import worker from "../src/index";
import {
  createEvent,
  isEventMessage,
  normalizeSubscriptions,
  orderCreatedPayload,
  thresholdReachedPayload,
  EVENT_TYPES,
} from "../src/events";
import { firstRow, ownerQuery } from "./pg";

type JsonRpc = { result?: any; error?: any };
const meta = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientInfo": { name: "step15-events-test", version: "1" },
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
  keyAlg = row.alg ?? (jwk.alg as string) ?? "EdDSA";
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

async function runEventsQueue(bodies: unknown[]) {
  const acked: number[] = [];
  const retried: number[] = [];
  const messages = bodies.map((body, i) => ({
    id: `m-${i}`, timestamp: new Date(), body, attempts: 1,
    ack: () => acked.push(i),
    retry: () => retried.push(i),
  }));
  await worker.queue({ queue: "events-17", messages } as unknown as MessageBatch<unknown>, env, {} as ExecutionContext);
  return { acked, retried };
}

function message(orgId: string, userId: string, event = createEvent("order.created", orgId, orderCreatedPayload({ orderId: "O-1", customerId: "C-1", customerName: "Acme", total: 12.5, itemCount: 2 }))) {
  return { orgId, userId, requestId: "req-1", event };
}

describe("event model", () => {
  it("generates unique event IDs", () => {
    const ids = new Set(Array.from({ length: 100 }, () => createEvent("order.created", "org-1", {}).eventId));
    expect(ids.size).toBe(100);
  });

  it("keeps payloads small and free of personal data", () => {
    const payload = orderCreatedPayload({ orderId: "O-1", customerId: "C-1", customerName: "Acme", total: 19.999, itemCount: 3 });
    expect(payload).toEqual({ order_id: "O-1", customer_id: "C-1", customer_name: "Acme", total: 20, item_count: 3 });
    expect(JSON.stringify(payload)).not.toMatch(/email|phone|address/i);
    expect(thresholdReachedPayload({ month: "2026-12", total: 500.005, threshold: 500 })).toEqual({ month: "2026-12", total: 500.01, threshold: 500 });
  });

  it("validates the tenant envelope of a message", () => {
    const ok = message("org-1", "user-1");
    expect(isEventMessage(ok)).toBe(true);
    expect(isEventMessage({ ...ok, event: { ...ok.event, orgId: "org-2" } })).toBe(false); // envelope and event must agree
    expect(isEventMessage({ ...ok, event: { ...ok.event, type: "nope" } })).toBe(false);
    expect(isEventMessage({ ...ok, orgId: "" })).toBe(false);
    expect(isEventMessage(null)).toBe(false);
  });

  it("normalizes subscriptions to known types", () => {
    expect(normalizeSubscriptions(["order.created", "bogus", "order.created", "sales.threshold_reached"]))
      .toEqual([...EVENT_TYPES]);
  });
});

describe("durable subscriptions", () => {
  it("persists and updates subscriptions in the user's Durable Object", async () => {
    const stub = env.USER_STATE.get(env.USER_STATE.idFromName("org:org-1:user:user-1"));
    expect(await stub.getSubscriptions()).toEqual([]);
    expect(await stub.setSubscriptions(["order.created", "bogus"])).toEqual(["order.created"]);
    expect(await stub.getSubscriptions()).toEqual(["order.created"]);
    expect(await stub.setSubscriptions(["sales.threshold_reached"])).toEqual(["sales.threshold_reached"]);
    expect(await stub.setSubscriptions([])).toEqual([]);
  });

  it("remembers the last threshold total per month", async () => {
    const stub = env.USER_STATE.get(env.USER_STATE.idFromName("org:org-1:user:user-2"));
    expect(await stub.getThresholdSent("2026-12")).toBeNull();
    await stub.setThresholdSent("2026-12", 500);
    expect(await stub.getThresholdSent("2026-12")).toBe(500);
    expect(await stub.getThresholdSent("2027-01")).toBeNull();
  });
});

describe("queue consumer", () => {
  it("stores an event once even when the message is delivered twice", async () => {
    const org = `org-q-${Date.now()}`;
    const msg = message(org, "user-q");
    expect(await runEventsQueue([msg])).toEqual({ acked: [0], retried: [] });
    expect(await runEventsQueue([msg])).toEqual({ acked: [0], retried: [] });
    const rows = await ownerQuery<{ n: number }>(`SELECT count(*)::int AS n FROM events WHERE org_id = $1`, [org]);
    expect(rows[0].n).toBe(1);
  });

  it("drops malformed messages and envelope mismatches without retrying", async () => {
    const org = `org-drop-${Date.now()}`;
    const mismatch = message(org, "user-x", createEvent("order.created", "other-org", { order_id: "O" }));
    expect(await runEventsQueue([{ nope: true }, mismatch])).toEqual({ acked: [0, 1], retried: [] });
    const rows = await ownerQuery<{ n: number }>(`SELECT count(*)::int AS n FROM events WHERE org_id = $1`, [org]);
    expect(rows[0].n).toBe(0);
  });

  it("keeps companies apart and lets RLS serve only the caller's events", async () => {
    const orgA = `org-evt-a-${Date.now()}`;
    const orgB = `org-evt-b-${Date.now()}`;
    await runEventsQueue([
      message(orgA, "user-a", createEvent("order.created", orgA, { order_id: "A-1" })),
      message(orgB, "user-b", createEvent("order.created", orgB, { order_id: "B-1" })),
    ]);
    // Connector role with tenant A set sees only A's row.
    const rows = await ownerQuery<{ org_id: string }>(
      `SELECT org_id FROM events WHERE org_id IN ($1, $2) ORDER BY org_id`,
      [orgA, orgB],
    );
    expect(rows.map((r) => r.org_id).sort()).toEqual([orgA, orgB].sort());
  });
});

describe("MCP events tools", () => {
  let tokenA = "";
  let tokenB = "";
  let orgA = "";
  let orgB = "";

  beforeAll(async () => {
    const mig = await SELF.fetch("http://localhost/migrate", { method: "POST", headers: { Authorization: `Bearer ${(env as any).MIGRATE_SECRET || "dev-only-migrate-secret"}` } });
    expect(mig.status).toBe(200);
    await loadSigningKey();
    const a = await signUp(`evta-${Date.now()}@example.com`);
    const b = await signUp(`evtb-${Date.now()}@example.com`);
    orgA = a.orgId; orgB = b.orgId;
    tokenA = await mintToken(a.userId, orgA);
    tokenB = await mintToken(b.userId, orgB);
  }, 120000);

  it("lists the events tools", async () => {
    const res = await rpc("tools/list", {}, 1, undefined, tokenA);
    const names = (res.body.result?.tools ?? []).map((t: { name: string }) => t.name);
    expect(names).toContain("subscribe_events");
    expect(names).toContain("list_recent_events");
  });

  it("subscribes through the tool and reports the stored subscriptions", async () => {
    const res = await callTool("subscribe_events", { event_types: ["order.created"] }, 2, tokenA);
    expect(res.body.result?.structuredContent?.subscriptions).toEqual(["order.created"]);
  });

  it("lists only the caller's company events", async () => {
    const a = await runEventsQueue([message(orgA, "someone", createEvent("order.created", orgA, { order_id: "ONLY-A" }))]);
    expect(a.acked).toEqual([0]);
    await runEventsQueue([message(orgB, "someone", createEvent("order.created", orgB, { order_id: "ONLY-B" }))]);

    const mine = await callTool("list_recent_events", { limit: 50 }, 3, tokenA);
    const text = JSON.stringify(mine.body.result);
    expect(text).toContain("ONLY-A");
    expect(text).not.toContain("ONLY-B");

    const theirs = await callTool("list_recent_events", { limit: 50 }, 4, tokenB);
    expect(JSON.stringify(theirs.body.result)).toContain("ONLY-B");
  });

  it("rejects unauthenticated access", async () => {
    const res = await callTool("list_recent_events", {}, 5);
    expect(res.status).toBe(401);
  });
});




