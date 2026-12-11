import { describe, expect, it } from "vitest";
import {
  createDurableTask,
  durableTasksCancel,
  durableTasksGet,
  durableTasksUpdate,
  mapDetailedTask,
  recoverTask,
  TaskProtocolError,
  type QueryRunner,
  type ReportRow,
  type WorkflowBinding,
} from "../src/task-store";

type Row = Record<string, any>;

// Stateful fake of the Neon reports table: matches the SQL fragments the helpers use.
function fakeReportsClient(initial: Row[] = [], options: { failOn?: { match: string; times: number } } = {}) {
  const rows = new Map<string, Row>();
  for (const r of initial) rows.set(`${r.org_id}|${r.report_id}`, { ...r });
  const calls: Array<{ sql: string; params?: unknown[] }> = [];
  let failuresLeft = options.failOn?.times ?? 0;
  const client: QueryRunner = {
    query: async (sql, params = []) => {
      calls.push({ sql, params });
      if (options.failOn && sql.includes(options.failOn.match) && failuresLeft > 0) {
        failuresLeft--;
        throw new Error("simulated Neon failure");
      }
      if (sql.includes("INSERT INTO reports")) {
        const [org, task, user, year, created, ttl, poll] = params as any[];
        const key = `${org}|${task}`;
        if (rows.has(key)) return { rows: [] };
        rows.set(key, {
          org_id: org, report_id: task, user_id: user, year,
          status: "preparing", current_step: "starting", summary: null, reason: null,
          input_request: null, input_response: null, published_at: null,
          task_created_at: created, task_updated_at: created,
          task_ttl_ms: ttl, task_poll_interval_ms: poll,
        });
        return { rows: [{ report_id: task }] };
      }
      if (sql.startsWith("SELECT") && sql.includes("FROM reports WHERE org_id = $1 AND report_id = $2")) {
        const r = rows.get(`${params[0]}|${params[1]}`);
        return { rows: r ? [{ ...r }] : [] };
      }
      if (sql.includes("status = 'running'")) {
        const r = rows.get(`${params[0]}|${params[1]}`);
        if (!r || !["preparing", "running"].includes(r.status)) return { rows: [] };
        r.status = "running"; r.current_step = "reading orders";
        return { rows: [{ report_id: r.report_id }] };
      }
      if (sql.includes("status = 'failed'")) {
        const r = rows.get(`${params[0]}|${params[1]}`);
        if (!r || r.status !== "preparing") return { rows: [] };
        r.status = "failed"; r.reason = params[2];
        return { rows: [{ report_id: r.report_id }] };
      }
      if (sql.includes("input_response = $4::jsonb")) {
        const r = rows.get(`${params[0]}|${params[1]}`);
        if (!r || r.status !== "input_required" || r.input_request?.key !== params[2] || r.input_response !== null) return { rows: [] };
        r.input_response = JSON.parse(params[3] as string);
        return { rows: [{ report_id: r.report_id }] };
      }
      if (sql.includes("input_request = NULL")) {
        const r = rows.get(`${params[0]}|${params[1]}`);
        if (!r) return { rows: [] };
        r.input_request = null; r.input_response = null;
        return { rows: [{ report_id: r.report_id }] };
      }
      if (sql.includes("current_step = 'cancelled'")) {
        const r = rows.get(`${params[0]}|${params[1]}`);
        if (!r || ["published", "refused", "expired", "failed", "cancelled"].includes(r.status)) return { rows: [] };
        r.status = "cancelled"; r.current_step = "cancelled"; r.reason = params[2];
        return { rows: [{ report_id: r.report_id }] };
      }
      if (sql.includes("status = 'expired'")) {
        const r = rows.get(`${params[0]}|${params[1]}`);
        if (!r || ["published", "refused", "expired", "failed", "cancelled"].includes(r.status)) return { rows: [] };
        if (new Date(r.task_created_at).getTime() + Number(r.task_ttl_ms ?? 604800000) >= Date.now()) return { rows: [] };
        r.status = "expired"; r.reason = params[2];
        return { rows: [{ report_id: r.report_id }] };
      }
      if (sql.includes("status = 'cancelled'")) {
        const r = rows.get(`${params[0]}|${params[1]}`);
        if (!r || ["published", "refused", "expired", "failed", "cancelled"].includes(r.status)) return { rows: [] };
        r.status = "cancelled"; r.cancel_reason = params[2];
        return { rows: [{ report_id: r.report_id }] };
      }
      return { rows: [] };
    },
  };
  return { client, rows, calls };
}

function fakeWorkflow(opts: { createError?: Error; sendError?: Error; terminateError?: Error; status?: string; existing?: string[] } = {}) {
  const instances = new Set(opts.existing ?? []);
  const calls = { create: [] as string[], send: [] as Array<{ id: string; event: any }>, terminate: [] as string[] };
  const workflow: WorkflowBinding = {
    create: async ({ id }) => {
      calls.create.push(id);
      if (opts.createError) throw opts.createError;
      if (instances.has(id)) throw new Error("instance already exists");
      instances.add(id);
      return { id };
    },
    get: async (id) => {
      if (!instances.has(id)) throw new Error("not found");
      return {
        status: async () => ({ status: opts.status ?? "running" }),
        sendEvent: async (event) => {
          calls.send.push({ id, event });
          if (opts.sendError) throw opts.sendError;
        },
        terminate: async () => {
          calls.terminate.push(id);
          if (opts.terminateError) throw opts.terminateError;
          instances.delete(id);
        },
      };
    },
  };
  return { workflow, calls, instances };
}

const CALLER = { orgId: "org-a", userId: "user-a" };
const NOW = new Date("2026-12-07T10:00:00.000Z");

function report(overrides: Partial<ReportRow & { org_id: string }> = {}): Row {
  return {
    org_id: CALLER.orgId,
    report_id: "rep-1",
    user_id: CALLER.userId,
    year: 2026,
    status: "running",
    current_step: "reading orders",
    summary: null,
    reason: null,
    input_request: null,
    input_response: null,
    published_at: null,
    task_created_at: NOW.toISOString(),
    task_updated_at: NOW.toISOString(),
    task_ttl_ms: 604800000,
    task_poll_interval_ms: 3000,
    ...overrides,
  };
}

describe("durable task creation", () => {
  it("creates the report row before the Workflow and returns a handle only afterwards", async () => {
    const { client, rows } = fakeReportsClient();
    const { workflow, calls, instances } = fakeWorkflow();
    const res = await createDurableTask({ client, workflow, caller: CALLER, year: 2026, now: NOW, taskId: "rep-new-1" });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.task.taskId).toBe("rep-new-1");
    expect(res.task.status).toBe("working");
    expect(res.task.ttlMs).toBeGreaterThan(0);
    expect(res.task.pollIntervalMs).toBeGreaterThan(0);
    expect(calls.create).toEqual(["rep-new-1"]);
    expect(instances.has("rep-new-1")).toBe(true);
    expect(rows.get("org-a|rep-new-1")?.status).toBe("running");
  });

  it("marks the report failed and returns no handle when Workflow creation fails", async () => {
    const { client, rows } = fakeReportsClient();
    const { workflow } = fakeWorkflow({ createError: new Error("queue unavailable") });
    const res = await createDurableTask({ client, workflow, caller: CALLER, year: 2026, now: NOW, taskId: "rep-fail-1" });
    expect(res).toEqual({ ok: false, taskId: "rep-fail-1", reason: "The Workflow could not be started." });
    const row = rows.get("org-a|rep-fail-1")!;
    expect(row.status).toBe("failed");
    expect(row.reason).toBe("The Workflow could not be started.");
  });

  it("returns the existing task on a duplicate ID and never creates a second instance", async () => {
    const { client } = fakeReportsClient();
    const { workflow, calls } = fakeWorkflow();
    const first = await createDurableTask({ client, workflow, caller: CALLER, year: 2026, now: NOW, taskId: "rep-dup-1" });
    const second = await createDurableTask({ client, workflow, caller: CALLER, year: 2026, now: NOW, taskId: "rep-dup-1" });
    expect(first.ok && second.ok).toBe(true);
    if (first.ok && second.ok) {
      expect(second.existing).toBe(true);
      expect(second.task.taskId).toBe(first.task.taskId);
    }
    expect(calls.create).toEqual(["rep-dup-1"]);
  });

  it("reconciles when create() reports a duplicate but the instance exists", async () => {
    const { client, rows } = fakeReportsClient();
    const { workflow, calls } = fakeWorkflow({ existing: ["rep-race-1"], createError: new Error("already exists") });
    const res = await createDurableTask({ client, workflow, caller: CALLER, year: 2026, now: NOW, taskId: "rep-race-1" });
    expect(res.ok).toBe(true);
    expect(calls.create).toEqual(["rep-race-1"]); // one attempt, no second instance
    expect(rows.get("org-a|rep-race-1")?.status).toBe("running");
  });

  it("handles concurrent creation without sharing state", async () => {
    const { client } = fakeReportsClient();
    const { workflow, instances } = fakeWorkflow();
    const [a, b] = await Promise.all([
      createDurableTask({ client, workflow, caller: CALLER, year: 2026, now: NOW, taskId: "rep-conc-1" }),
      createDurableTask({ client, workflow, caller: CALLER, year: 2026, now: NOW, taskId: "rep-conc-2" }),
    ]);
    expect(a.ok && b.ok).toBe(true);
    expect(instances.size).toBe(2);
  });

  it("does not hand an existing task ID to another starter or company", async () => {
    const { client } = fakeReportsClient([report()]);
    const { workflow } = fakeWorkflow({ existing: ["rep-1"] });
    await expect(createDurableTask({ client, workflow, caller: { orgId: "org-a", userId: "other" }, year: 2026, now: NOW, taskId: "rep-1" }))
      .rejects.toMatchObject({ code: -32602 });
  });
});

describe("tasks/get ownership and mapping", () => {
  it("returns the task to the same company and starter", async () => {
    const { client } = fakeReportsClient([report()]);
    const { workflow } = fakeWorkflow({ existing: ["rep-1"] });
    const task = await durableTasksGet({ client, workflow, caller: CALLER, taskId: "rep-1" });
    expect(task.taskId).toBe("rep-1");
    expect(task.status).toBe("working");
  });

  it("lets any member of the owning company read the task", async () => {
    const { client } = fakeReportsClient([report()]);
    const { workflow } = fakeWorkflow({ existing: ["rep-1"] });
    const task = await durableTasksGet({ client, workflow, caller: { orgId: "org-a", userId: "teammate" }, taskId: "rep-1" });
    expect(task.taskId).toBe("rep-1");
  });

  it("refuses another company and unknown IDs with the same -32602", async () => {
    const { client } = fakeReportsClient([report()]);
    const { workflow } = fakeWorkflow({ existing: ["rep-1"] });
    const cases: Array<[{ orgId: string; userId: string }, string]> = [
      [{ orgId: "org-b", userId: CALLER.userId }, "rep-1"],
      [{ orgId: "org-a", userId: CALLER.userId }, "rep-unknown"],
    ];
    for (const [caller, taskId] of cases) {
      await expect(durableTasksGet({ client, workflow, caller, taskId })).rejects.toMatchObject({
        code: -32602,
        message: "Failed to retrieve task: Task not found",
      });
    }
  });

  it("maps every report state to the spec's task status", () => {
    const cases: Array<[Partial<ReportRow>, string | null, string]> = [
      [{ status: "running" }, "running", "working"],
      [{ status: "awaiting_approval" }, "waiting", "working"],
      [{ status: "input_required", input_request: { key: "confirm-range", method: "elicitation/create", params: { message: "18 months?" } } }, "running", "input_required"],
      [{ status: "published", summary: { totals: { revenue: 1 } } }, "complete", "completed"],
      [{ status: "refused", reason: "role lost" }, "complete", "completed"],
      [{ status: "expired" }, "complete", "completed"],
      [{ status: "failed", reason: "boom" }, "errored", "failed"],
      [{ status: "cancelled" }, "terminated", "cancelled"],
      [{ status: "running" }, "terminated", "cancelled"],
      [{ status: "running" }, "errored", "failed"],
    ];
    for (const [overrides, instanceStatus, expected] of cases) {
      const detailed = mapDetailedTask(report(overrides as Row) as unknown as ReportRow, instanceStatus);
      expect(detailed.status).toBe(expected);
    }
    const input = mapDetailedTask(report({ status: "input_required", input_request: { key: "k", method: "elicitation/create", params: { message: "m" } } }) as unknown as ReportRow, "running");
    expect(input.inputRequests).toEqual({ k: { method: "elicitation/create", params: { message: "m" } } });
    const published = mapDetailedTask(report({ status: "published", summary: { x: 1 } }) as unknown as ReportRow, "complete");
    expect((published.result as Row).structuredContent).toEqual({ report_id: "rep-1", summary: { x: 1 } });
    const refused = mapDetailedTask(report({ status: "refused", reason: "no" }) as unknown as ReportRow, "complete");
    expect((refused.result as Row).isError).toBe(true);
  });
});

describe("authorization split (audit fix 1)", () => {
  it("tasks/update still requires the original starter", async () => {
    const { client } = fakeReportsClient([report({ status: "input_required", input_request: { key: "k" } })]);
    const { workflow } = fakeWorkflow({ existing: ["rep-1"] });
    await expect(
      durableTasksUpdate({
        client, workflow, membership: async () => ({ role: "admin" }),
        caller: { orgId: "org-a", userId: "teammate" }, taskId: "rep-1", inputResponses: { k: {} },
      }),
    ).rejects.toMatchObject({ code: -32602 });
  });

  it("a same-company member may cancel a task", async () => {
    const { client, rows } = fakeReportsClient([report()]);
    const { workflow, calls } = fakeWorkflow({ existing: ["rep-1"] });
    await durableTasksCancel({ client, workflow, caller: { orgId: "org-a", userId: "teammate" }, taskId: "rep-1" });
    expect(calls.terminate).toEqual(["rep-1"]);
    expect(rows.get("org-a|rep-1")?.status).toBe("cancelled");
  });
});

describe("duplicate event delivery (audit fix 2)", () => {
  it("does not send again after a successful delivery cleared the request", async () => {
    const { client } = fakeReportsClient([report({ status: "input_required", input_request: { key: "k" } })]);
    const { workflow, calls } = fakeWorkflow({ existing: ["rep-1"] });
    const deps = { client, workflow, membership: async () => ({ role: "admin" }), caller: CALLER, taskId: "rep-1", inputResponses: { k: { action: "accept" } } };
    await durableTasksUpdate(deps);
    await durableTasksUpdate(deps);
    expect(calls.send.length).toBe(1);
  });

  it("uses a stable event id for a delivery retry so the Workflow can deduplicate", async () => {
    const { client } = fakeReportsClient([report({ status: "input_required", input_request: { key: "k" } })]);
    const failing = fakeWorkflow({ existing: ["rep-1"], sendError: new Error("down") });
    await expect(durableTasksUpdate({ client, workflow: failing.workflow, membership: async () => ({ role: "admin" }), caller: CALLER, taskId: "rep-1", inputResponses: { k: { action: "accept" } } })).rejects.toMatchObject({ code: -32603 });
    const retrying = fakeWorkflow({ existing: ["rep-1"] });
    await durableTasksUpdate({ client, workflow: retrying.workflow, membership: async () => ({ role: "admin" }), caller: CALLER, taskId: "rep-1", inputResponses: { k: { action: "accept" } } });
    expect(failing.calls.send[0].event.payload.eventId).toBe("rep-1:k");
    expect(retrying.calls.send[0].event.payload.eventId).toBe("rep-1:k");
  });

  it("resends an unconfirmed persisted response instead of leaving it stuck", async () => {
    const { client, rows } = fakeReportsClient([report({ status: "input_required", input_request: { key: "k" }, input_response: { action: "accept" } })]);
    const { workflow, calls } = fakeWorkflow({ existing: ["rep-1"] });
    const res = await durableTasksUpdate({ client, workflow, membership: async () => ({ role: "admin" }), caller: CALLER, taskId: "rep-1", inputResponses: { k: { action: "accept" } } });
    expect(res).toEqual({ resultType: "complete" });
    expect(calls.send.length).toBe(1);
    expect(rows.get("org-a|rep-1")?.input_request).toBeNull();
  });
});

describe("cancellation recovery (audit fix 3)", () => {
  it("repairs a running row when tasks/get sees a terminated Workflow", async () => {
    const { client, rows } = fakeReportsClient([report()]);
    const { workflow } = fakeWorkflow({ existing: ["rep-1"], status: "terminated" });
    const task = await durableTasksGet({ client, workflow, caller: { orgId: "org-a", userId: "teammate" }, taskId: "rep-1" });
    expect(task.status).toBe("cancelled");
    expect(rows.get("org-a|rep-1")?.status).toBe("cancelled");
  });

  it("expires a task only after its TTL when the Workflow is gone", async () => {
    const stale = report({ task_created_at: new Date(Date.now() - 8 * 24 * 3600 * 1000).toISOString(), task_ttl_ms: 7 * 24 * 3600 * 1000 });
    const { client } = fakeReportsClient([stale]);
    const { workflow } = fakeWorkflow();
    const task = await durableTasksGet({ client, workflow, caller: CALLER, taskId: "rep-1" });
    expect(task.status).toBe("completed"); // expired is a business outcome with an isError result
  });

  it("does not expire a fresh task when the instance lookup fails", async () => {
    const { client } = fakeReportsClient([report()]);
    const { workflow } = fakeWorkflow();
    const task = await durableTasksGet({ client, workflow, caller: CALLER, taskId: "rep-1" });
    expect(task.status).toBe("working");
  });

  it("can repair a cancellation whose Neon update failed", async () => {
    const { client } = fakeReportsClient([report()], { failOn: { match: "status = 'cancelled'", times: 1 } });
    const { workflow, calls } = fakeWorkflow({ existing: ["rep-1"] });
    await expect(durableTasksCancel({ client, workflow, caller: CALLER, taskId: "rep-1" })).rejects.toThrow("simulated Neon failure");
    const retry = await durableTasksCancel({ client, workflow, caller: CALLER, taskId: "rep-1" });
    expect(retry).toEqual({ resultType: "complete" });
    // The instance was already terminated, so the retry must not terminate it again.
    expect(calls.terminate.length).toBe(1);
  });
});
describe("recovery after partial creation", () => {
  it("marks a preparing task running when the instance exists, without creating another", async () => {
    const { client, rows } = fakeReportsClient([report({ status: "preparing" })]);
    const { workflow, calls } = fakeWorkflow({ existing: ["rep-1"] });
    const row = await recoverTask({ client, workflow, caller: CALLER, taskId: "rep-1" });
    expect(row.status).toBe("running");
    expect(calls.create).toEqual([]);
    expect(rows.get("org-a|rep-1")?.status).toBe("running");
  });

  it("fails a preparing task whose instance is gone, without creating one", async () => {
    const { client } = fakeReportsClient([report({ status: "preparing" })]);
    const { workflow, calls } = fakeWorkflow();
    const row = await recoverTask({ client, workflow, caller: CALLER, taskId: "rep-1" });
    expect(row.status).toBe("failed");
    expect(calls.create).toEqual([]);
  });

  it("leaves a finished task alone", async () => {
    const { client } = fakeReportsClient([report({ status: "published" })]);
    const { workflow, calls } = fakeWorkflow({ existing: ["rep-1"], status: "complete" });
    const row = await recoverTask({ client, workflow, caller: CALLER, taskId: "rep-1" });
    expect(row.status).toBe("published");
    expect(calls.create).toEqual([]);
  });
});

describe("tasks/update", () => {
  const waiting = () =>
    report({ status: "input_required", input_request: { key: "confirm-range", method: "elicitation/create", params: { message: "18 months?" } } });

  it("accepts an answer, sends the event and clears the request", async () => {
    const { client, rows } = fakeReportsClient([waiting()]);
    const { workflow, calls } = fakeWorkflow({ existing: ["rep-1"] });
    const res = await durableTasksUpdate({
      client, workflow, membership: async () => ({ role: "admin" }), caller: CALLER, taskId: "rep-1",
      inputResponses: { "confirm-range": { action: "accept", content: { confirm: true } } },
    });
    expect(res).toEqual({ resultType: "complete" });
    expect(calls.send[0].event).toEqual({ type: "report-input", payload: { key: "confirm-range", response: { action: "accept", content: { confirm: true } }, eventId: "rep-1:confirm-range" } });
    expect(rows.get("org-a|rep-1")?.input_request).toBeNull();
  });

  it("forwards a decline too (the Workflow decides what to do)", async () => {
    const { client } = fakeReportsClient([waiting()]);
    const { workflow, calls } = fakeWorkflow({ existing: ["rep-1"] });
    await durableTasksUpdate({
      client, workflow, membership: async () => ({ role: "member" }), caller: CALLER, taskId: "rep-1",
      inputResponses: { "confirm-range": { action: "decline" } },
    });
    expect(calls.send[0].event.payload.response).toEqual({ action: "decline" });
  });

  it("ignores duplicate answers and partial responses", async () => {
    const answered = fakeReportsClient([report({ status: "input_required", input_request: null })]);
    const wf1 = fakeWorkflow({ existing: ["rep-1"] });
    expect(await durableTasksUpdate({ client: answered.client, workflow: wf1.workflow, membership: async () => ({ role: "admin" }), caller: CALLER, taskId: "rep-1", inputResponses: { k: {} } }))
      .toEqual({ resultType: "complete" });
    expect(wf1.calls.send).toEqual([]);

    const partial = fakeReportsClient([waiting()]);
    const wf2 = fakeWorkflow({ existing: ["rep-1"] });
    expect(await durableTasksUpdate({ client: partial.client, workflow: wf2.workflow, membership: async () => ({ role: "admin" }), caller: CALLER, taskId: "rep-1", inputResponses: { other: {} } }))
      .toEqual({ resultType: "complete" });
    expect(wf2.calls.send).toEqual([]);
    expect(partial.rows.get("org-a|rep-1")?.input_request).not.toBeNull();
  });

  it("keeps the request outstanding when sendEvent fails, so a retry can deliver it", async () => {
    const { client, rows } = fakeReportsClient([waiting()]);
    const failing = fakeWorkflow({ existing: ["rep-1"], sendError: new Error("workflow unavailable") });
    await expect(durableTasksUpdate({
      client, workflow: failing.workflow, membership: async () => ({ role: "admin" }), caller: CALLER, taskId: "rep-1",
      inputResponses: { "confirm-range": { action: "accept", content: { confirm: true } } },
    })).rejects.toMatchObject({ code: -32603 });
    expect(rows.get("org-a|rep-1")?.input_request).not.toBeNull();

    const retrying = fakeWorkflow({ existing: ["rep-1"] });
    const res = await durableTasksUpdate({
      client, workflow: retrying.workflow, membership: async () => ({ role: "admin" }), caller: CALLER, taskId: "rep-1",
      inputResponses: { "confirm-range": { action: "accept", content: { confirm: true } } },
    });
    expect(res).toEqual({ resultType: "complete" });
    expect(retrying.calls.send.length).toBe(1);
    expect(rows.get("org-a|rep-1")?.input_request).toBeNull();
  });

  it("does not forward the answer when the membership lookup fails", async () => {
    const { client } = fakeReportsClient([report({ status: "input_required", input_request: { key: "k" } })]);
    const { workflow, calls } = fakeWorkflow({ existing: ["rep-1"] });
    await expect(
      durableTasksUpdate({
        client, workflow,
        membership: async () => { throw new Error("D1 unavailable"); },
        caller: CALLER, taskId: "rep-1", inputResponses: { k: { action: "accept" } },
      }),
    ).rejects.toMatchObject({ code: -32603 });
    expect(calls.send).toEqual([]);
  });

  it("cancels the task when the user was removed instead of forwarding the answer", async () => {
    const { client, rows } = fakeReportsClient([waiting()]);
    const { workflow, calls } = fakeWorkflow({ existing: ["rep-1"] });
    const res = await durableTasksUpdate({
      client, workflow, membership: async () => null, caller: CALLER, taskId: "rep-1",
      inputResponses: { "confirm-range": { action: "accept" } },
    });
    expect(res).toEqual({ resultType: "complete" });
    expect(calls.send).toEqual([]);
    expect(calls.terminate).toEqual(["rep-1"]);
    expect(rows.get("org-a|rep-1")?.status).toBe("cancelled");
    expect(rows.get("org-a|rep-1")?.cancel_reason).toContain("no longer a member");
  });
});

describe("tasks/cancel", () => {
  it("terminates the Workflow and closes the record", async () => {
    const { client, rows } = fakeReportsClient([report()]);
    const { workflow, calls } = fakeWorkflow({ existing: ["rep-1"] });
    expect(await durableTasksCancel({ client, workflow, caller: CALLER, taskId: "rep-1" })).toEqual({ resultType: "complete" });
    expect(calls.terminate).toEqual(["rep-1"]);
    expect(rows.get("org-a|rep-1")?.status).toBe("cancelled");
  });

  it("acknowledges an already-terminal task without touching it", async () => {
    const { client } = fakeReportsClient([report({ status: "published" })]);
    const { workflow, calls } = fakeWorkflow({ existing: ["rep-1"], status: "complete" });
    expect(await durableTasksCancel({ client, workflow, caller: CALLER, taskId: "rep-1" })).toEqual({ resultType: "complete" });
    expect(calls.terminate).toEqual([]);
  });

  it("refuses to report cancelled when termination failed and the instance still exists", async () => {
    const { client, rows } = fakeReportsClient([report()]);
    const { workflow } = fakeWorkflow({ existing: ["rep-1"], terminateError: new Error("network") });
    await expect(durableTasksCancel({ client, workflow, caller: CALLER, taskId: "rep-1" })).rejects.toBeInstanceOf(TaskProtocolError);
    expect(rows.get("org-a|rep-1")?.status).toBe("running");
  });
});


