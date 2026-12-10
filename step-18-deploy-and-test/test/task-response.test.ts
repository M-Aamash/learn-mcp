import { firstRow } from "./pg";
import { env, SELF } from "cloudflare:test";
import { SignJWT, importJWK } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import {
  createTaskResult,
  prototypeTaskStore,
  rewriteJsonRpcMessage,
  rewriteSse,
  rewriteTaskResponse,
  taskFromToolResult,
  TASK_POLL_INTERVAL_MS,
  TASK_TTL_MS,
} from "../src/task-response";

const NOW = new Date("2026-12-07T10:00:00.000Z");
const TASKS_CAP = { extensions: { "io.modelcontextprotocol/tasks": {} } };

function toolCallBody(name: string, meta: Record<string, unknown> = {}) {
  return {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: {
      name,
      arguments: {},
      _meta: {
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientInfo": { name: "wrapper-test", version: "1" },
        "io.modelcontextprotocol/clientCapabilities": meta,
      },
    },
  };
}

function toolResult(reportId: string | null, isError = false) {
  return {
    jsonrpc: "2.0",
    id: 1,
    result: {
      content: [{ type: "text", text: reportId ? "started" : "failed" }],
      structuredContent: reportId ? { orgId: "org-1", report_id: reportId, run_id: reportId, status: "running" } : { error: "nope" },
      ...(isError ? { isError: true } : {}),
    },
  };
}

describe("Task seed from a tool result", () => {
  it("builds a valid task from a started report", () => {
    const task = taskFromToolResult(toolResult("rep-1").result, NOW);
    expect(task).toEqual({
      taskId: "rep-1",
      status: "working",
      statusMessage: "The sales report is being generated.",
      createdAt: NOW.toISOString(),
      lastUpdatedAt: NOW.toISOString(),
      ttlMs: TASK_TTL_MS,
      pollIntervalMs: TASK_POLL_INTERVAL_MS,
    });
  });

  it("never builds a task from an error or a result without a report id", () => {
    expect(taskFromToolResult(toolResult("rep-1", true).result, NOW)).toBeNull();
    expect(taskFromToolResult(toolResult(null).result, NOW)).toBeNull();
    expect(taskFromToolResult(undefined, NOW)).toBeNull();
  });

  it("CreateTaskResult carries the task discriminator", () => {
    const result = createTaskResult(taskFromToolResult(toolResult("rep-2").result, NOW)!);
    expect(result.resultType).toBe("task");
    expect(result.taskId).toBe("rep-2");
    expect(typeof result.createdAt).toBe("string");
    expect(result.ttlMs).toBeGreaterThan(0);
    expect(result.pollIntervalMs).toBeGreaterThan(0);
  });
});

describe("JSON-RPC message rewriting", () => {
  it("rewrites only a successful tools/call result", () => {
    const ok = rewriteJsonRpcMessage(JSON.stringify(toolResult("rep-3")), NOW);
    expect(ok.changed).toBe(true);
    const parsed = JSON.parse(ok.text);
    expect(parsed.result.resultType).toBe("task");
    expect(parsed.result.taskId).toBe("rep-3");

    for (const text of [
      JSON.stringify(toolResult("rep-3", true)), // tool error
      JSON.stringify(toolResult(null)), // no report id
      JSON.stringify({ jsonrpc: "2.0", method: "notifications/message", params: {} }), // notification
      JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32602, message: "bad" } }), // protocol error
      "not json",
    ]) {
      expect(rewriteJsonRpcMessage(text, NOW)).toEqual({ text, changed: false });
    }
  });
});

describe("SSE rewriting", () => {
  it("rewrites only the data payload and keeps framing", () => {
    const sse = `event: message\ndata: ${JSON.stringify(toolResult("rep-4"))}\n\n`;
    const res = rewriteSse(sse, NOW);
    expect(res.changed).toBe(true);
    expect(res.text.startsWith("event: message\ndata: ")).toBe(true);
    expect(res.text.endsWith("\n\n")).toBe(true);
    const payload = JSON.parse(res.text.split("\n")[1].slice("data: ".length));
    expect(payload.result.resultType).toBe("task");
  });

  it("leaves non-task SSE events alone", () => {
    const sse = `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: 2, result: { content: [] } })}\n\n`;
    expect(rewriteSse(sse, NOW)).toEqual({ text: sse, changed: false });
  });
});

describe("rewriteTaskResponse gating", () => {
  const jsonResponse = () => new Response(JSON.stringify(toolResult("rep-5")), { status: 200, headers: { "content-type": "application/json" } });

  it("does not touch a client without Tasks support", async () => {
    const res = await rewriteTaskResponse(jsonResponse(), toolCallBody("start_sales_report", {}), NOW);
    expect(await res.json()).toEqual(toolResult("rep-5"));
  });

  it("does not touch another tool even with Tasks support", async () => {
    const res = await rewriteTaskResponse(jsonResponse(), toolCallBody("list_orders", TASKS_CAP), NOW);
    expect(await res.json()).toEqual(toolResult("rep-5"));
  });

  it("does not touch errors or non-JSON responses", async () => {
    const err = new Response(JSON.stringify(toolResult("rep-5", true)), { status: 200, headers: { "content-type": "application/json" } });
    expect(await (await rewriteTaskResponse(err, toolCallBody("start_sales_report", TASKS_CAP), NOW)).json()).toEqual(toolResult("rep-5", true));

    const html = new Response("<html>", { status: 200, headers: { "content-type": "text/html" } });
    expect(await (await rewriteTaskResponse(html, toolCallBody("start_sales_report", TASKS_CAP), NOW)).text()).toBe("<html>");

    const failed = new Response("boom", { status: 500 });
    expect((await rewriteTaskResponse(failed, toolCallBody("start_sales_report", TASKS_CAP), NOW)).status).toBe(500);
  });

  it("rewrites the targeted response and records the handle", async () => {
    const res = await rewriteTaskResponse(jsonResponse(), toolCallBody("start_sales_report", TASKS_CAP), NOW);
    const body = await res.json();
    expect(body.result.resultType).toBe("task");
    expect(body.result.taskId).toBe("rep-5");
    expect((await prototypeTaskStore.get("rep-5"))?.status).toBe("working");
  });

  it("handles concurrent rewrites independently", async () => {
    const make = (id: string) => new Response(JSON.stringify(toolResult(id)), { status: 200, headers: { "content-type": "application/json" } });
    const results = await Promise.all([
      rewriteTaskResponse(make("rep-c1"), toolCallBody("start_sales_report", TASKS_CAP), NOW),
      rewriteTaskResponse(make("rep-c2"), toolCallBody("start_sales_report", TASKS_CAP), NOW),
    ]);
    const ids = await Promise.all(results.map(async (r) => (await r.json()).result.taskId));
    expect(ids.sort()).toEqual(["rep-c1", "rep-c2"]);
    expect((await prototypeTaskStore.get("rep-c1"))?.taskId).toBe("rep-c1");
    expect((await prototypeTaskStore.get("rep-c2"))?.taskId).toBe("rep-c2");
  });
});

describe("HTTP / Streamable HTTP behavior", () => {
  const MCP_URL = "http://localhost/mcp";
  const RESOURCE = "http://localhost:8787/mcp";
  const ISSUER = "http://localhost:8787/api/auth";
  let privateKey: CryptoKey | Uint8Array;
  let keyAlg = "EdDSA";
  let keyId: string | undefined;
  let orgId = "";
  let userId = "";
  let token = "";

  function meta(cap: Record<string, unknown> = {}) {
    return {
      "io.modelcontextprotocol/protocolVersion": "2026-07-28",
      "io.modelcontextprotocol/clientInfo": { name: "http-test", version: "1" },
      "io.modelcontextprotocol/clientCapabilities": cap,
    };
  }

  async function rpc(method: string, params: Record<string, unknown>, id: number, opts: { name?: string; token?: string; mcpName?: string } = {}) {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      host: "localhost",
      "MCP-Protocol-Version": "2026-07-28",
      "Mcp-Method": method,
    };
    if (opts.name || opts.mcpName) headers["Mcp-Name"] = opts.mcpName ?? opts.name!;
    if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
    const res = await SELF.fetch(MCP_URL, {
      method: "POST",
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    });
    const text = await res.text();
    let body: any = null;
    try { body = JSON.parse(text); } catch { const m = text.match(/data: (\{.*\})/); if (m) body = JSON.parse(m[1]); }
    return { status: res.status, body };
  }

  beforeAll(async () => {
    const mig = await SELF.fetch("http://localhost/migrate", { method: "POST", headers: { Authorization: `Bearer ${(env as any).MIGRATE_SECRET || "dev-only-migrate-secret"}` } });
    expect(mig.status).toBe(200);
    await SELF.fetch("http://localhost/api/auth/jwks", { method: "GET" });
    const row = await firstRow<{ id: string; privateKey: string; alg: string | null }>('SELECT id, "privateKey", alg FROM jwks LIMIT 1');
    if (!row) throw new Error("no jwks");
    const jwk = JSON.parse(row.privateKey) as Record<string, unknown>;
    keyAlg = (row.alg ?? (jwk.alg as string) ?? "EdDSA");
    keyId = row.id;
    privateKey = await importJWK(jwk, keyAlg);
    const email = `wrap-${Date.now()}@example.com`;
    const res = await SELF.fetch("http://localhost/api/auth/sign-up/email", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Wrap", email, password: "password123" }),
    });
    const body = (await res.json()) as { user?: { id: string } };
    userId = body.user?.id ?? "";
    const member = await firstRow<{ organizationId: string }>('SELECT "organizationId" FROM member WHERE "userId"=$1 LIMIT 1', [userId]);
    orgId = member?.organizationId ?? "";
    token = await new SignJWT({ sub: userId, orgId, scope: "openid profile offline_access mcp:read mcp:write", aud: RESOURCE, azp: "https://mcp-client.example", iss: ISSUER })
      .setProtectedHeader({ alg: keyAlg, kid: keyId }).setIssuedAt().setExpirationTime("1h").sign(privateKey);
  }, 120000);

  it("unauthenticated requests are rejected and not rewritten", async () => {
    const res = await rpc("tools/call", { name: "start_sales_report", arguments: {}, _meta: meta(TASKS_CAP) }, 1);
    expect(res.status).toBe(401);
    expect(res.body?.error?.message).toContain("authorization");
  });

  it("a fallback client gets the normal CallToolResult for greet", async () => {
    const res = await rpc("tools/call", { name: "greet", arguments: { name: "Ada" }, _meta: meta({}) }, 2, { name: "greet", token });
    expect(res.status).toBe(200);
    expect(res.body.result.content[0].text).toBe("Hello, Ada!");
    expect(res.body.result.resultType).toBe("complete");
  });

  it("a Tasks-capable client still gets the normal result for an unrelated tool", async () => {
    const res = await rpc("tools/call", { name: "greet", arguments: { name: "Ada" }, _meta: meta(TASKS_CAP) }, 3, { name: "greet", token });
    expect(res.status).toBe(200);
    expect(res.body.result.resultType).toBe("complete");
  });

  it("malformed JSON-RPC bodies pass through unchanged", async () => {
    const res = await SELF.fetch(MCP_URL, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", Authorization: `Bearer ${token}` }, body: "{not json" });
    expect(res.status).toBeGreaterThanOrEqual(400);
  });

  it("tasks/get requires the Tasks capability (-32021)", async () => {
    const res = await rpc("tasks/get", { taskId: "rep-does-not-exist", _meta: meta({}) }, 4, { mcpName: "rep-does-not-exist", token });
    expect(res.body.error?.code).toBe(-32021);
  });

  // The durable task handlers read Neon, so ID-lookup assertions only run when a
  // database is configured (the local no-secrets run skips them; fakes cover them
  // in task-store.test.ts).
  const hasDb = Boolean((env as any).DATABASE_URL);

  it.skipIf(!hasDb)("tasks/get refuses unknown task IDs with -32602", async () => {
    const unknown = await rpc("tasks/get", { taskId: "rep-does-not-exist", _meta: meta(TASKS_CAP) }, 5, { mcpName: "rep-does-not-exist", token });
    expect(unknown.body.error?.code).toBe(-32602);
    expect(unknown.body.error?.message).toContain("Task not found");
  });

  it("the transport enforces the Mcp-Name MUST for task methods (-32020)", async () => {
    const noHeader = await rpc("tasks/get", { taskId: "rep-does-not-exist", _meta: meta(TASKS_CAP) }, 6, { token });
    expect(noHeader.body.error?.code).toBe(-32020);
    expect(noHeader.body.error?.message).toContain("Mcp-Name");
  });

  it.skipIf(!hasDb)("tasks/cancel refuses unknown task IDs with -32602", async () => {
    const res = await rpc("tasks/cancel", { taskId: "rep-does-not-exist", _meta: meta(TASKS_CAP) }, 7, { mcpName: "rep-does-not-exist", token });
    expect(res.body.error?.code).toBe(-32602);
  });
});






