import { McpServer, ProtocolError } from "@modelcontextprotocol/server";
import { describe, expect, it } from "vitest";
import {
  clientDeclaresTasks,
  handleTasksCancel,
  handleTasksGet,
  handleTasksUpdate,
  MemoryTaskStore,
  registerTasksSpike,
  TASKS_EXTENSION,
  toCreateTaskResult,
  toTaskResult,
  type TaskRecord,
} from "../src/tasks-spike";

function task(overrides: Partial<TaskRecord> = {}): TaskRecord {
  return {
    taskId: "rep-test-1",
    status: "working",
    statusMessage: "Reading orders.",
    createdAt: "2026-12-06T10:00:00.000Z",
    lastUpdatedAt: "2026-12-06T10:01:00.000Z",
    ttlMs: 7 * 24 * 60 * 60 * 1000,
    pollIntervalMs: 5000,
    ...overrides,
  };
}

const ORG_A_ID = "rep-org-a";
const allowOnlyA = async (taskId: string) => taskId === ORG_A_ID;

function tasksMeta(): Record<string, unknown> {
  return {
    "io.modelcontextprotocol/clientCapabilities": {
      extensions: { [TASKS_EXTENSION]: {} },
    },
  };
}

describe("Tasks extension capability", () => {
  it("detects the per-request client capability", () => {
    expect(clientDeclaresTasks(tasksMeta())).toBe(true);
    expect(clientDeclaresTasks({})).toBe(false);
    expect(clientDeclaresTasks(undefined)).toBe(false);
    expect(clientDeclaresTasks({ "io.modelcontextprotocol/clientCapabilities": { extensions: { "x/other": {} } } })).toBe(false);
  });
});

describe("Task result shapes", () => {
  it("builds a CreateTaskResult with the task discriminator", () => {
    const result = toCreateTaskResult(task());
    expect(result.resultType).toBe("task");
    expect(result.taskId).toBe("rep-test-1");
    expect(result.status).toBe("working");
    expect(typeof result.createdAt).toBe("string");
    expect(result.ttlMs).toBeGreaterThan(0);
  });

  it("builds a tasks/get result with the standard result discriminator", () => {
    const result = toTaskResult(task({ status: "completed", result: { content: [] } }));
    expect(result.resultType).toBe("complete");
    expect(result.status).toBe("completed");
    expect(result.result).toEqual({ content: [] });
  });
});

describe("tasks/get", () => {
  it("returns the detailed task for the owner", async () => {
    const store = new MemoryTaskStore();
    store.put(task({ taskId: ORG_A_ID }));
    const result = await handleTasksGet({ taskId: ORG_A_ID }, store, allowOnlyA);
    expect(result.status).toBe("working");
    expect(result.taskId).toBe(ORG_A_ID);
  });

  it("returns input_required with the outstanding inputRequests", async () => {
    const store = new MemoryTaskStore();
    store.put(task({ taskId: ORG_A_ID, status: "input_required", inputRequests: { "confirm-range": { method: "elicitation/create" } } }));
    const result = await handleTasksGet({ taskId: ORG_A_ID }, store, allowOnlyA);
    expect(result.status).toBe("input_required");
    expect(result.inputRequests).toEqual({ "confirm-range": { method: "elicitation/create" } });
  });

  it("returns the final result when completed and the error when failed", async () => {
    const store = new MemoryTaskStore();
    store.put(task({ taskId: ORG_A_ID, status: "completed", result: { content: [{ type: "text", text: "done" }] } }));
    expect((await handleTasksGet({ taskId: ORG_A_ID }, store, allowOnlyA)).result).toEqual({ content: [{ type: "text", text: "done" }] });

    store.put(task({ taskId: ORG_A_ID, status: "failed", error: { code: -32603, message: "boom" } }));
    expect((await handleTasksGet({ taskId: ORG_A_ID }, store, allowOnlyA)).error).toEqual({ code: -32603, message: "boom" });
  });

  it("refuses another company's task ID with -32602 and no existence leak", async () => {
    const store = new MemoryTaskStore();
    store.put(task({ taskId: "rep-org-b" }));
    await expect(handleTasksGet({ taskId: "rep-org-b" }, store, allowOnlyA)).rejects.toMatchObject({
      code: -32602,
      message: "Failed to retrieve task: Task not found",
    });
    // An ID that does not exist at all gets the same answer.
    await expect(handleTasksGet({ taskId: "rep-nope" }, store, allowOnlyA)).rejects.toMatchObject({ code: -32602 });
    await expect(handleTasksGet({ taskId: "rep-org-b" }, store, allowOnlyA)).rejects.toBeInstanceOf(ProtocolError);
  });
});

describe("tasks/update", () => {
  it("acknowledges with an empty result and records only outstanding keys", async () => {
    const store = new MemoryTaskStore();
    store.put(task({ taskId: ORG_A_ID, status: "input_required", inputRequests: { "confirm-range": { method: "elicitation/create" } } }));
    const ack = await handleTasksUpdate(
      { taskId: ORG_A_ID, inputResponses: { "confirm-range": { action: "accept", content: { confirm: true } }, unknown: { action: "accept" } } },
      store,
      allowOnlyA,
    );
    expect(ack).toEqual({ resultType: "complete" });
    expect(store.answers[0].accepted).toEqual({ "confirm-range": { action: "accept", content: { confirm: true } } });
    // The only outstanding request was answered, so the task continues.
    expect((await store.get(ORG_A_ID))?.status).toBe("working");
  });

  it("stays input_required after a partial response", async () => {
    const store = new MemoryTaskStore();
    store.put(task({ taskId: ORG_A_ID, status: "input_required", inputRequests: { a: {}, b: {} } }));
    await handleTasksUpdate({ taskId: ORG_A_ID, inputResponses: { a: { action: "accept" } } }, store, allowOnlyA);
    const after = await store.get(ORG_A_ID);
    expect(after?.status).toBe("input_required");
    expect(after?.inputRequests).toEqual({ b: {} });
  });

  it("ignores a duplicate answer for an already-satisfied key", async () => {
    const store = new MemoryTaskStore();
    store.put(task({ taskId: ORG_A_ID, status: "input_required", inputRequests: { a: {} } }));
    await handleTasksUpdate({ taskId: ORG_A_ID, inputResponses: { a: { action: "accept" } } }, store, allowOnlyA);
    await handleTasksUpdate({ taskId: ORG_A_ID, inputResponses: { a: { action: "decline" } } }, store, allowOnlyA);
    expect(store.answers[1].accepted).toEqual({});
    expect((await store.get(ORG_A_ID))?.status).toBe("working");
  });

  it("refuses another company's task ID", async () => {
    const store = new MemoryTaskStore();
    store.put(task({ taskId: "rep-org-b", status: "input_required", inputRequests: { a: {} } }));
    await expect(handleTasksUpdate({ taskId: "rep-org-b", inputResponses: { a: {} } }, store, allowOnlyA)).rejects.toMatchObject({ code: -32602 });
    expect(store.answers.length).toBe(0);
  });
});

describe("tasks/cancel", () => {
  it("acknowledges and records the cooperative cancel request", async () => {
    const store = new MemoryTaskStore();
    store.put(task({ taskId: ORG_A_ID }));
    const ack = await handleTasksCancel({ taskId: ORG_A_ID }, store, allowOnlyA);
    expect(ack).toEqual({ resultType: "complete" });
    expect(store.cancelRequests).toEqual([ORG_A_ID]);
    // Cooperative: the observable status may still be working until the Workflow stops.
    expect((await store.get(ORG_A_ID))?.status).toBe("working");
  });

  it("refuses another company's task ID", async () => {
    const store = new MemoryTaskStore();
    store.put(task({ taskId: "rep-org-b" }));
    await expect(handleTasksCancel({ taskId: "rep-org-b" }, store, allowOnlyA)).rejects.toMatchObject({ code: -32602 });
    expect(store.cancelRequests).toEqual([]);
  });
});

describe("SDK seams", () => {
  it("registers the three custom methods on a real McpServer", () => {
    const server = new McpServer({ name: "spike", version: "1.0.0" });
    const store = new MemoryTaskStore();
    expect(() => registerTasksSpike(server, { store, authorize: allowOnlyA })).not.toThrow();
  });
});
