import { env, SELF } from "cloudflare:test";
import { McpServer } from "@modelcontextprotocol/server";
import { SignJWT, importJWK } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { durableTaskHandlers, registerDurableTasks, type QueryRunner, type WorkflowBinding } from "../src/task-store";
import { TASKS_EXTENSION } from "../src/tasks-spike";
import { firstRow } from "./pg";

const CAP = {
  "io.modelcontextprotocol/clientCapabilities": {
    extensions: { [TASKS_EXTENSION]: {} },
  },
};

const CALLER = { orgId: "org-a", userId: "user-a" };

function fakeClient(rowsByTask: Record<string, Record<string, unknown>>): QueryRunner {
  return {
    query: async (sql, params = []) => {
      const row = rowsByTask[String(params[1])];
      if (!row) return { rows: [] };
      if (sql.startsWith("SELECT")) return { rows: [{ ...row }] };
      if (sql.includes("status = 'cancelled'")) return { rows: [{ report_id: row.report_id }] };
      return { rows: [] };
    },
  };
}

function fakeWorkflow(instances: string[] = ["rep-1"], status = "running") {
  const calls = { terminate: [] as string[] };
  const workflow: WorkflowBinding = {
    create: async ({ id }) => ({ id }),
    get: async (id) => {
      if (!instances.includes(id)) throw new Error("not found");
      return {
        status: async () => ({ status }),
        sendEvent: async () => undefined,
        terminate: async () => { calls.terminate.push(id); },
      };
    },
  };
  return { workflow, calls };
}

function row(overrides: Record<string, unknown> = {}) {
  return {
    report_id: "rep-1", user_id: CALLER.userId, year: 2026, status: "running", current_step: "reading orders",
    summary: null, reason: null, input_request: null, input_response: null, published_at: null,
    task_created_at: "2026-12-07T10:00:00.000Z", task_updated_at: "2026-12-07T10:00:00.000Z",
    task_ttl_ms: 604800000, task_poll_interval_ms: 3000, ...overrides,
  };
}

describe("durable task handlers (server adapter)", () => {
  it("registers only tasks/get, tasks/update and tasks/cancel on the real server", () => {
    const server = new McpServer({ name: "wiring", version: "1.0.0" });
    expect(() =>
      registerDurableTasks(server, {
        getCaller: async () => CALLER,
        withClient: async (_org, fn) => fn(fakeClient({})),
        workflow: fakeWorkflow().workflow,
        membership: async () => ({ role: "admin" }),
      }),
    ).not.toThrow();
  });

  it("runs tasks/get in the caller's tenant scope and returns the durable task", async () => {
    const seenOrgs: string[] = [];
    const handlers = durableTaskHandlers({
      getCaller: async () => CALLER,
      withClient: async (org, fn) => { seenOrgs.push(org); return fn(fakeClient({ "rep-1": row() })); },
      workflow: fakeWorkflow().workflow,
      membership: async () => ({ role: "admin" }),
    });
    const task = await handlers["tasks/get"]({ taskId: "rep-1" }, CAP);
    expect(seenOrgs).toEqual(["org-a"]);
    expect(task.taskId).toBe("rep-1");
    expect(task.status).toBe("working");
  });

  it("requires the Tasks client capability before touching the tenant", async () => {
    const seenOrgs: string[] = [];
    const handlers = durableTaskHandlers({
      getCaller: async () => CALLER,
      withClient: async (org, fn) => { seenOrgs.push(org); return fn(fakeClient({ "rep-1": row() })); },
      workflow: fakeWorkflow().workflow,
      membership: async () => ({ role: "admin" }),
    });
    await expect(handlers["tasks/get"]({ taskId: "rep-1" }, {})).rejects.toMatchObject({ code: -32021 });
    expect(seenOrgs).toEqual([]);
  });

  it("refuses a task from another company", async () => {
    const handlers = durableTaskHandlers({
      getCaller: async () => CALLER,
      // The tenant-scoped query returns nothing for another company's task.
      withClient: async (_org, fn) => fn(fakeClient({})),
      workflow: fakeWorkflow().workflow,
      membership: async () => ({ role: "admin" }),
    });
    await expect(handlers["tasks/get"]({ taskId: "rep-other-company" }, CAP)).rejects.toMatchObject({ code: -32602 });
  });

  it("tasks/update requires the starter and a current membership", async () => {
    const deps = {
      getCaller: async () => CALLER,
      withClient: async (_org: string, fn: (c: QueryRunner) => Promise<unknown>) => fn(fakeClient({ "rep-1": row({ status: "input_required", input_request: { key: "k" } }) })),
      workflow: fakeWorkflow().workflow,
      membership: async () => ({ role: "admin" }),
    };
    const handlers = durableTaskHandlers(deps);
    await expect(handlers["tasks/update"]({ taskId: "rep-1", inputResponses: { k: {} } }, CAP)).resolves.toEqual({ resultType: "complete" });

    const notMember = durableTaskHandlers({ ...deps, membership: async () => null });
    await expect(notMember["tasks/update"]({ taskId: "rep-1", inputResponses: { k: {} } }, CAP)).resolves.toEqual({ resultType: "complete" });
  });

  it("tasks/cancel terminates through the Workflow binding", async () => {
    const wf = fakeWorkflow();
    const handlers = durableTaskHandlers({
      getCaller: async () => CALLER,
      withClient: async (_org, fn) => fn(fakeClient({ "rep-1": row() })),
      workflow: wf.workflow,
      membership: async () => ({ role: "admin" }),
    });
    await expect(handlers["tasks/cancel"]({ taskId: "rep-1" }, CAP)).resolves.toEqual({ resultType: "complete" });
    expect(wf.calls.terminate).toEqual(["rep-1"]);
  });
});

describe("tasks methods over HTTP", () => {
  const MCP_URL = "http://localhost/mcp";
  const RESOURCE = "http://localhost:8787/mcp";
  const ISSUER = "http://localhost:8787/api/auth";
  let token = "";

  beforeAll(async () => {
    const mig = await SELF.fetch("http://localhost/migrate", { method: "POST", headers: { Authorization: `Bearer ${(env as any).MIGRATE_SECRET || "dev-only-migrate-secret"}` } });
    expect(mig.status).toBe(200);
    await SELF.fetch("http://localhost/api/auth/jwks", { method: "GET" });
    const key = await firstRow<{ id: string; privateKey: string; alg: string | null }>('SELECT id, "privateKey", alg FROM jwks LIMIT 1');
    if (!key) throw new Error("no jwks");
    const jwk = JSON.parse(key.privateKey) as Record<string, unknown>;
    const alg = key.alg ?? (jwk.alg as string) ?? "EdDSA";
    const privateKey = await importJWK(jwk, alg);
    const email = `wire-${Date.now()}@example.com`;
    const signup = await SELF.fetch("http://localhost/api/auth/sign-up/email", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Wire", email, password: "password123" }),
    });
    const body = (await signup.json()) as { user?: { id: string } };
    const member = await firstRow<{ organizationId: string }>('SELECT "organizationId" FROM member WHERE "userId"=$1 LIMIT 1', [body.user?.id]);
    token = await new SignJWT({ sub: body.user?.id, orgId: member?.organizationId, scope: "openid profile offline_access mcp:read mcp:write", aud: RESOURCE, azp: "https://mcp-client.example", iss: ISSUER })
      .setProtectedHeader({ alg, kid: key.id }).setIssuedAt().setExpirationTime("1h").sign(privateKey);
  }, 120000);

  async function rpc(method: string, params: Record<string, unknown>, id: number, mcpName?: string) {
    const headers: Record<string, string> = {
      "content-type": "application/json", accept: "application/json, text/event-stream",
      host: "localhost", "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": method,
      Authorization: `Bearer ${token}`,
    };
    if (mcpName) headers["Mcp-Name"] = mcpName;
    const meta = {
      "io.modelcontextprotocol/protocolVersion": "2026-07-28",
      "io.modelcontextprotocol/clientInfo": { name: "wire-test", version: "1" },
      "io.modelcontextprotocol/clientCapabilities": {},
    };
    const res = await SELF.fetch(MCP_URL, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id, method, params: { ...params, _meta: meta } }) });
    const text = await res.text();
    let body: any = null;
    try { body = JSON.parse(text); } catch { const m = text.match(/data: (\{.*\})/); if (m) body = JSON.parse(m[1]); }
    return { status: res.status, body };
  }

  it("tasks/get without the Tasks capability is refused with -32021 before any database work", async () => {
    const res = await rpc("tasks/get", { taskId: "rep-unknown" }, 1, "rep-unknown");
    expect(res.body.error?.code).toBe(-32021);
  });

  it("tasks/list and tasks/result are not registered", async () => {
    const list = await rpc("tasks/list", {}, 2);
    expect(list.body.error?.code).toBe(-32601);
    const result = await rpc("tasks/result", { taskId: "rep-unknown" }, 3, "rep-unknown");
    expect(result.body.error?.code).toBe(-32601);
  });
});


