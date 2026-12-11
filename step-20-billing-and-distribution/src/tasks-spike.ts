// Step 14 spike: the MCP Tasks extension protocol on top of the Step 13 Workflow.
// Local-only: the store is in memory here; the real implementation maps tasks to
// reports rows in Neon and Workflow instances.
//
// Protocol reference: ext-tasks specification 2026-07-28.
//   - Only tasks/get, tasks/update and tasks/cancel exist (no tasks/list, no tasks/result).
//   - tools/call is the only task-augmented method.
//   - tasks/get returns the final result once the task is terminal.
import { McpServer, ProtocolError, ProtocolErrorCode } from "@modelcontextprotocol/server";
import { z } from "zod";

export const TASKS_EXTENSION = "io.modelcontextprotocol/tasks";

export type TaskStatus = "working" | "input_required" | "completed" | "failed" | "cancelled";

// The Task shape from the spec, plus the status-specific payload fields.
export type TaskRecord = {
  taskId: string;
  status: TaskStatus;
  statusMessage?: string;
  createdAt: string;
  lastUpdatedAt: string;
  ttlMs: number | null;
  pollIntervalMs?: number;
  inputRequests?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { code: number; message: string; data?: unknown };
};

// Client capability lives in the per-request _meta envelope (2026-07-28).
export function clientDeclaresTasks(meta: unknown): boolean {
  if (!meta || typeof meta !== "object") return false;
  const caps = (meta as Record<string, unknown>)["io.modelcontextprotocol/clientCapabilities"];
  if (!caps || typeof caps !== "object") return false;
  const extensions = (caps as Record<string, unknown>).extensions;
  if (!extensions || typeof extensions !== "object") return false;
  return TASKS_EXTENSION in (extensions as Record<string, unknown>);
}

export function requireTasksCapability(meta: unknown): void {
  if (!clientDeclaresTasks(meta)) {
    // -32021 Missing Required Client Capability (spec error for non-declaring clients).
    throw new ProtocolError(-32021, "Missing required client capability", {
      requiredCapabilities: { extensions: { [TASKS_EXTENSION]: {} } },
    });
  }
}

// tools/call result when the server decides to run the request as a task.
export function toCreateTaskResult(task: TaskRecord): Record<string, unknown> {
  return { resultType: "task", ...task };
}

// tasks/get result: the detailed task, inlined result or error when terminal.
export function toTaskResult(task: TaskRecord): Record<string, unknown> {
  return { resultType: "complete", ...task };
}

export const TaskIdParams = z.object({ taskId: z.string().min(1) });
export const UpdateTaskParams = z.object({
  taskId: z.string().min(1),
  // MRTR response map: { "<request key>": { action, content } }.
  inputResponses: z.record(z.string(), z.unknown()),
});
export const TaskResult = z.looseObject({
  resultType: z.literal("complete"),
  taskId: z.string(),
  status: z.enum(["working", "input_required", "completed", "failed", "cancelled"]),
});
export const EmptyAck = z.object({ resultType: z.literal("complete") });

export type TaskStore = {
  get(taskId: string): Promise<TaskRecord | null>;
  // Accepts a subset of responses; unknown/already-answered keys are ignored.
  applyInput(taskId: string, inputResponses: Record<string, unknown>): Promise<void>;
  // Cooperative: records the intent, the Workflow is terminated separately.
  requestCancel(taskId: string): Promise<void>;
};

// Resolves the caller's company from the verified token and checks the task belongs to it.
export type TaskAuthorizer = (taskId: string) => Promise<boolean>;

// Unknown and foreign IDs get the same error, so a guessed ID reveals nothing.
function taskNotFound(): never {
  throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Failed to retrieve task: Task not found");
}

async function authorizedTask(taskId: string, store: TaskStore, authorize: TaskAuthorizer): Promise<TaskRecord> {
  const allowed = await authorize(taskId);
  const task = allowed ? await store.get(taskId) : null;
  if (!task) taskNotFound();
  return task;
}

export async function handleTasksGet(
  params: { taskId: string },
  store: TaskStore,
  authorize: TaskAuthorizer,
): Promise<Record<string, unknown>> {
  return toTaskResult(await authorizedTask(params.taskId, store, authorize));
}

export async function handleTasksUpdate(
  params: { taskId: string; inputResponses: Record<string, unknown> },
  store: TaskStore,
  authorize: TaskAuthorizer,
): Promise<Record<string, unknown>> {
  await authorizedTask(params.taskId, store, authorize);
  await store.applyInput(params.taskId, params.inputResponses);
  // The spec requires an empty acknowledgement; the observable status may lag.
  return { resultType: "complete" };
}

export async function handleTasksCancel(
  params: { taskId: string },
  store: TaskStore,
  authorize: TaskAuthorizer,
): Promise<Record<string, unknown>> {
  await authorizedTask(params.taskId, store, authorize);
  await store.requestCancel(params.taskId);
  // Cooperative cancellation: ack now, the task may still finish otherwise.
  return { resultType: "complete" };
}

// Registers the three task methods as custom MCP methods on the underlying
// Server (McpServer exposes it as `server`). The installed SDK has task wire
// schemas but no typed runtime surface for them (see NOTES).
export function registerTasksSpike(server: McpServer, deps: { store: TaskStore; authorize: TaskAuthorizer }): void {
  const protocol = server.server;
  protocol.setRequestHandler("tasks/get", { params: TaskIdParams, result: TaskResult }, async (params, ctx) => {
    requireTasksCapability(ctx.mcpReq.envelope ?? ctx.mcpReq._meta);
    return handleTasksGet(params, deps.store, deps.authorize) as Promise<never>;
  });
  protocol.setRequestHandler("tasks/update", { params: UpdateTaskParams, result: EmptyAck }, async (params, ctx) => {
    requireTasksCapability(ctx.mcpReq.envelope ?? ctx.mcpReq._meta);
    return handleTasksUpdate(params, deps.store, deps.authorize) as Promise<never>;
  });
  protocol.setRequestHandler("tasks/cancel", { params: TaskIdParams, result: EmptyAck }, async (params, ctx) => {
    requireTasksCapability(ctx.mcpReq.envelope ?? ctx.mcpReq._meta);
    return handleTasksCancel(params, deps.store, deps.authorize) as Promise<never>;
  });
}

// Minimal in-memory store for the spike.
export class MemoryTaskStore implements TaskStore {
  readonly tasks = new Map<string, TaskRecord>();
  readonly answers: Array<{ taskId: string; accepted: Record<string, unknown> }> = [];
  readonly cancelRequests: string[] = [];

  put(task: TaskRecord): void {
    this.tasks.set(task.taskId, task);
  }

  async get(taskId: string): Promise<TaskRecord | null> {
    return this.tasks.get(taskId) ?? null;
  }

  async applyInput(taskId: string, inputResponses: Record<string, unknown>): Promise<void> {
    const task = this.tasks.get(taskId);
    if (!task) return;
    const outstanding = task.inputRequests ?? {};
    const accepted: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(inputResponses)) {
      // Ignore keys that were never issued or are already answered.
      if (key in outstanding) {
        accepted[key] = value;
        delete outstanding[key];
      }
    }
    this.answers.push({ taskId, accepted });
    task.inputRequests = outstanding;
    task.lastUpdatedAt = new Date().toISOString();
    if (Object.keys(outstanding).length === 0) {
      task.status = "working";
      task.statusMessage = "Input received; continuing.";
    }
  }

  async requestCancel(taskId: string): Promise<void> {
    this.cancelRequests.push(taskId);
  }
}


