// Step 14: durable Tasks layer backed by the Neon `reports` table and the
// Cloudflare Workflow instance. No in-memory state: every operation re-reads the
// database, so any stateless Worker copy can answer after a restart.
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/server";
import { requireTasksCapability, type TaskRecord } from "./tasks-spike";

// Minimal query surface (a tenant-scoped Neon client, or a fake in tests).
export type QueryRunner = {
  query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>;
};

export type WorkflowInstanceHandle = {
  status: () => Promise<{ status: string; error?: { message?: string } }>;
  sendEvent: (event: { type: string; payload?: unknown }) => Promise<void>;
  terminate: () => Promise<void>;
};

export type WorkflowBinding = {
  create: (options: { id: string; params: Record<string, unknown> }) => Promise<{ id: string }>;
  get: (id: string) => Promise<WorkflowInstanceHandle>;
};

export type TaskCaller = { orgId: string; userId: string };
export type MembershipLookup = (orgId: string, userId: string) => Promise<{ role: string } | null>;

export const TASK_NOT_FOUND = "Failed to retrieve task: Task not found";
export const TASK_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const TASK_POLL_INTERVAL_MS = 3000;
export const TASK_INPUT_EVENT = "report-input";

// JSON-RPC errors cross the wire as protocol errors, not task statuses.
export class TaskProtocolError extends Error {
  constructor(
    public readonly code: number,
    message: string,
    public readonly data?: unknown,
  ) {
    super(message);
    this.name = "TaskProtocolError";
  }
}

export function taskNotFound(): never {
  throw new TaskProtocolError(-32602, TASK_NOT_FOUND);
}

const TERMINAL = new Set(["published", "refused", "expired", "failed", "cancelled"]);

export type ReportRow = {
  report_id: string;
  user_id: string;
  year: number;
  status: string;
  current_step: string | null;
  summary: unknown;
  reason: string | null;
  input_request: unknown;
  input_response: unknown;
  published_at: string | null;
  task_created_at: string | null;
  task_updated_at: string | null;
  task_ttl_ms: number | null;
  task_poll_interval_ms: number | null;
};

// Every report query is scoped by the caller's company; RLS enforces it too.
export async function loadReport(client: QueryRunner, orgId: string, taskId: string): Promise<ReportRow | null> {
  const res = await client.query(
    `SELECT report_id, user_id, year, status, current_step, summary, reason, input_request, input_response,
            published_at::text AS published_at, task_created_at::text AS task_created_at,
            task_updated_at::text AS task_updated_at, task_ttl_ms, task_poll_interval_ms
     FROM reports WHERE org_id = $1 AND report_id = $2`,
    [orgId, taskId],
  );
  return (res.rows[0] as ReportRow | undefined) ?? null;
}

// tasks/get and tasks/cancel are company-scoped: any member of the company that
// owns the task may read or cancel it (the spec requires authz, the step README
// scopes it to the company).
export function assertTaskCompany(row: ReportRow | null): ReportRow {
  if (!row) taskNotFound();
  return row;
}

// tasks/update is stricter: the answer must come from the company AND the user
// who started the task.
export function assertTaskStarter(row: ReportRow | null, caller: TaskCaller): ReportRow {
  const r = assertTaskCompany(row);
  if (r.user_id !== caller.userId) taskNotFound();
  return r;
}

export function taskStatusOf(row: ReportRow, instanceStatus: string | null): TaskRecord["status"] {
  if (row.status === "cancelled") return "cancelled";
  if (row.status === "input_required") return "input_required";
  if (row.status === "published" || row.status === "refused" || row.status === "expired") return "completed";
  if (row.status === "failed") return "failed";
  if (instanceStatus === "terminated") return "cancelled";
  if (instanceStatus === "errored") return "failed";
  return "working";
}

function callToolResult(row: ReportRow): Record<string, unknown> {
  const isError = row.status !== "published";
  const text = isError
    ? row.reason ?? `The report ended with status "${row.status}".`
    : `Report ${row.report_id} is published.`;
  return {
    content: [{ type: "text", text }],
    structuredContent: isError ? { error: text, report_id: row.report_id } : { report_id: row.report_id, summary: row.summary },
    ...(isError ? { isError: true } : {}),
  };
}

// DetailedTask for tasks/get: final result or error once terminal.
export function mapDetailedTask(row: ReportRow, instanceStatus: string | null): Record<string, unknown> {
  const status = taskStatusOf(row, instanceStatus);
  const base: Record<string, unknown> = {
    taskId: row.report_id,
    status,
    statusMessage: row.current_step ?? undefined,
    createdAt: row.task_created_at ?? new Date(0).toISOString(),
    lastUpdatedAt: row.task_updated_at ?? new Date(0).toISOString(),
    ttlMs: row.task_ttl_ms ?? null,
    pollIntervalMs: row.task_poll_interval_ms ?? TASK_POLL_INTERVAL_MS,
  };
  if (status === "input_required") {
    const req = row.input_request as { key?: string; method?: string; params?: unknown } | null;
    base.inputRequests = req?.key ? { [req.key]: { method: req.method ?? "elicitation/create", params: req.params } } : {};
  }
  if (status === "completed") base.result = callToolResult(row);
  if (status === "failed") {
    base.error = { code: -32603, message: row.reason ?? "The report job failed." };
  }
  return base;
}

async function markRunning(client: QueryRunner, orgId: string, taskId: string): Promise<void> {
  await client.query(
    `UPDATE reports SET status = 'running', current_step = 'reading orders', task_updated_at = now()
     WHERE org_id = $1 AND report_id = $2 AND status IN ('preparing', 'running') RETURNING report_id`,
    [orgId, taskId],
  );
}

async function markFailed(client: QueryRunner, orgId: string, taskId: string, reason: string): Promise<void> {
  await client.query(
    `UPDATE reports SET status = 'failed', reason = $3, current_step = 'failed', task_updated_at = now()
     WHERE org_id = $1 AND report_id = $2 AND status = 'preparing' RETURNING report_id`,
    [orgId, taskId, reason],
  );
}

export type CreateResult =
  | { ok: true; task: TaskRecord; existing: boolean }
  | { ok: false; taskId: string; reason: string };

// Durable first, Workflow second, task handle last.
// 1. INSERT the report row (durable). 2. create the Workflow instance with the same ID.
// 3. mark running. A handle is returned only after 1-3 succeed.
export async function createDurableTask(deps: {
  client: QueryRunner;
  workflow: WorkflowBinding;
  caller: TaskCaller;
  year: number;
  now?: Date;
  ttlMs?: number;
  pollIntervalMs?: number;
  // Test hook: lets a test force an ID collision. Production never passes it.
  taskId?: string;
}): Promise<CreateResult> {
  const { client, workflow, caller } = deps;
  const now = (deps.now ?? new Date()).toISOString();
  const ttlMs = deps.ttlMs ?? TASK_TTL_MS;
  const pollIntervalMs = deps.pollIntervalMs ?? TASK_POLL_INTERVAL_MS;
  const taskId = deps.taskId ?? `rep-${crypto.randomUUID()}`;

  const inserted = await client.query(
    `INSERT INTO reports (org_id, report_id, user_id, year, status, current_step, task_created_at, task_updated_at, task_ttl_ms, task_poll_interval_ms)
     VALUES ($1, $2, $3, $4, 'preparing', 'starting', $5::timestamptz, $5::timestamptz, $6, $7)
     ON CONFLICT (org_id, report_id) DO NOTHING RETURNING report_id`,
    [caller.orgId, taskId, caller.userId, deps.year, now, ttlMs, pollIntervalMs],
  );

  if (inserted.rows.length === 0) {
    // The ID already exists (retry or collision): never a second row or instance.
    const existing = await loadReport(client, caller.orgId, taskId);
    const row = assertTaskStarter(existing, caller);
    return { ok: true, task: mapDetailedTask(row, null) as unknown as TaskRecord, existing: true };
  }

  try {
    await workflow.create({
      id: taskId,
      params: { reportId: taskId, year: deps.year, orgId: caller.orgId, userId: caller.userId, requestId: crypto.randomUUID() },
    });
  } catch {
    // A duplicate ID error means the instance already exists (a concurrent create
    // or a retry); reconcile instead of creating another one.
    const instance = await workflow.get(taskId).catch(() => null);
    if (!instance) {
      await markFailed(client, caller.orgId, taskId, "The Workflow could not be started.");
      return { ok: false, taskId, reason: "The Workflow could not be started." };
    }
  }

  await markRunning(client, caller.orgId, taskId);
  return {
    ok: true,
    existing: false,
    task: {
      taskId,
      status: "working",
      statusMessage: "The sales report is being generated.",
      createdAt: now,
      lastUpdatedAt: now,
      ttlMs,
      pollIntervalMs,
    },
  };
}

// Reconcile a partially created task. Never calls create() when an instance exists.
export async function recoverTask(deps: {
  client: QueryRunner;
  workflow: WorkflowBinding;
  caller: TaskCaller;
  taskId: string;
}): Promise<ReportRow> {
  const row = assertTaskCompany(await loadReport(deps.client, deps.caller.orgId, deps.taskId));
  const instance = await deps.workflow.get(deps.taskId).catch(() => null);
  if (instance) {
    const instanceStatus = (await instance.status()).status;
    const updated = row.status === "preparing" ? { ...row, status: "running" } : row;
    if (row.status === "preparing") await markRunning(deps.client, deps.caller.orgId, deps.taskId);
    // A terminated instance with a non-terminal row is repaired, not left running.
    return reconcileTaskState(deps.client, deps.caller.orgId, deps.taskId, updated, instanceStatus);
  }
  if (row.status === "preparing") {
    await markFailed(deps.client, deps.caller.orgId, deps.taskId, "The Workflow instance no longer exists.");
    return { ...row, status: "failed", reason: "The Workflow instance no longer exists." };
  }
  // Instance gone: expire the row only after its TTL (a transient get() error must
  // not end a live task).
  return reconcileTaskState(deps.client, deps.caller.orgId, deps.taskId, row, null);
}

// Repair rows whose Workflow is gone. Called on read paths so a failed status
// update after termination cannot leave a task reported as running forever.
export async function reconcileTaskState(
  client: QueryRunner,
  orgId: string,
  taskId: string,
  row: ReportRow,
  instanceStatus: string | null,
): Promise<ReportRow> {
  if (TERMINAL.has(row.status)) return row;
  if (instanceStatus === "terminated") {
    const res = await client.query(
      `UPDATE reports SET status = 'cancelled', current_step = 'cancelled', cancel_reason = $3,
         cancelled_at = now(), task_updated_at = now()
       WHERE org_id = $1 AND report_id = $2 AND status NOT IN ('published', 'refused', 'expired', 'failed', 'cancelled')
       RETURNING report_id`,
      [orgId, taskId, "The Workflow instance was terminated."],
    );
    if (res.rows.length > 0) {
      return { ...row, status: "cancelled", current_step: "cancelled", reason: "The Workflow instance was terminated." };
    }
    return row;
  }
  if (instanceStatus === null) {
    const res = await client.query(
      `UPDATE reports SET status = 'expired', current_step = 'expired', reason = $3, task_updated_at = now()
       WHERE org_id = $1 AND report_id = $2 AND status NOT IN ('published', 'refused', 'expired', 'failed', 'cancelled')
         AND task_created_at IS NOT NULL
         AND task_created_at + (COALESCE(task_ttl_ms, 604800000) || ' milliseconds')::interval < now()
       RETURNING report_id`,
      [orgId, taskId, "The task expired before it finished."],
    );
    if (res.rows.length > 0) {
      return { ...row, status: "expired", current_step: "expired", reason: "The task expired before it finished." };
    }
  }
  return row;
}

export async function durableTasksGet(deps: {
  client: QueryRunner;
  workflow: WorkflowBinding;
  caller: TaskCaller;
  taskId: string;
}): Promise<Record<string, unknown>> {
  const row = assertTaskCompany(await loadReport(deps.client, deps.caller.orgId, deps.taskId));
  let instanceStatus: string | null = null;
  try {
    instanceStatus = (await (await deps.workflow.get(deps.taskId)).status()).status;
  } catch {
    // Past retention: the Neon row still answers.
  }
  // Reconcile before mapping, so a terminated/expired job never reads as running.
  const reconciled = await reconcileTaskState(deps.client, deps.caller.orgId, deps.taskId, row, instanceStatus);
  return mapDetailedTask(reconciled, instanceStatus);
}

export async function durableTasksUpdate(deps: {
  client: QueryRunner;
  workflow: WorkflowBinding;
  membership: MembershipLookup;
  caller: TaskCaller;
  taskId: string;
  inputResponses: Record<string, unknown>;
}): Promise<Record<string, unknown>> {
  const row = assertTaskStarter(await loadReport(deps.client, deps.caller.orgId, deps.taskId), deps.caller);
  const member = await deps
    .membership(deps.caller.orgId, deps.caller.userId)
    .catch(() => {
      // A failed lookup is not proof of membership: do not forward the answer.
      throw new TaskProtocolError(-32603, "Membership could not be verified right now. Retry tasks/update.");
    });
  if (!member) {
    await cancelTask(deps.client, deps.workflow, deps.caller.orgId, deps.taskId, "The user who started this task is no longer a member of this company.");
    return { resultType: "complete" };
  }
  const outstanding = row.input_request as { key?: string; params?: unknown } | null;
  if (!outstanding?.key) return { resultType: "complete" }; // duplicate or unknown: ignored
  const response = deps.inputResponses[outstanding.key];
  if (response === undefined) return { resultType: "complete" }; // partial: stay input_required
  // Stable across retries so the Workflow can ignore a duplicate delivery.
  const eventId = `${deps.taskId}:${outstanding.key}`;

  const claimed = await deps.client.query(
    `UPDATE reports SET input_response = $4::jsonb, task_updated_at = now()
     WHERE org_id = $1 AND report_id = $2 AND status = 'input_required' AND input_request->>'key' = $3 AND input_response IS NULL
     RETURNING report_id`,
    [deps.caller.orgId, deps.taskId, outstanding.key, JSON.stringify(response)],
  );
  if (claimed.rows.length === 0) {
    // The response was already persisted by an earlier attempt (its delivery was
    // not confirmed) or the request is gone. Resend only while it is outstanding;
    // the eventId keeps the resend idempotent in the Workflow consumer.
    const latest = await loadReport(deps.client, deps.caller.orgId, deps.taskId);
    if (!latest?.input_request) return { resultType: "complete" };
  }

  try {
    await (await deps.workflow.get(deps.taskId)).sendEvent({ type: TASK_INPUT_EVENT, payload: { key: outstanding.key, response, eventId } });
  } catch {
    // Keep input_request so tasks/get still shows it and the client can retry the
    // same key; the stored response marks this delivery as unconfirmed.
    throw new TaskProtocolError(-32603, "The input could not be delivered to the report job. Retry tasks/update.");
  }

  await deps.client.query(
    `UPDATE reports SET input_request = NULL, input_response = NULL, task_updated_at = now()
     WHERE org_id = $1 AND report_id = $2 RETURNING report_id`,
    [deps.caller.orgId, deps.taskId],
  );
  return { resultType: "complete" };
}

async function cancelTask(client: QueryRunner, workflow: WorkflowBinding, orgId: string, taskId: string, reason: string): Promise<void> {
  // Check first: retrying after a failed database update must not get stuck because
  // terminate() on an already-terminated instance throws.
  let instanceStatus: string | null = null;
  try {
    instanceStatus = (await (await workflow.get(taskId)).status()).status;
  } catch {
    instanceStatus = null; // instance gone (expired or never existed)
  }
  if (instanceStatus !== null && !["terminated", "complete", "errored"].includes(instanceStatus)) {
    try {
      await (await workflow.get(taskId)).terminate();
    } catch {
      const latest = await workflow
        .get(taskId)
        .then(async (h) => (await h.status()).status)
        .catch(() => null);
      if (latest !== null && !["terminated", "complete", "errored"].includes(latest)) {
        throw new TaskProtocolError(-32603, "Cancellation could not be delivered to the report job. Retry tasks/cancel.");
      }
    }
  }
  await client.query(
    `UPDATE reports SET status = 'cancelled', cancel_reason = $3, cancelled_at = now(), task_updated_at = now()
     WHERE org_id = $1 AND report_id = $2 AND status NOT IN ('published', 'refused', 'expired', 'failed', 'cancelled')
     RETURNING report_id`,
    [orgId, taskId, reason],
  );
}

export async function durableTasksCancel(deps: {
  client: QueryRunner;
  workflow: WorkflowBinding;
  caller: TaskCaller;
  taskId: string;
  reason?: string;
}): Promise<Record<string, unknown>> {
  const row = assertTaskCompany(await loadReport(deps.client, deps.caller.orgId, deps.taskId));
  if (!TERMINAL.has(row.status)) {
    await cancelTask(deps.client, deps.workflow, deps.caller.orgId, deps.taskId, deps.reason ?? "Cancelled by the client.");
  }
  // Cooperative: always an empty acknowledgement.
  return { resultType: "complete" };
}


// ---------------------------------------------------------------------------
// MCP server wiring (Item 1)
// ---------------------------------------------------------------------------

export type DurableTaskDeps = {
  // Resolves the caller exactly like the tools do (verified token + membership).
  getCaller: () => Promise<TaskCaller>;
  // Runs a database operation inside the tenant transaction (app.tenant_id set).
  withClient: <T>(orgId: string, fn: (client: QueryRunner) => Promise<T>) => Promise<T>;
  workflow: WorkflowBinding;
  membership: MembershipLookup;
};

const TaskIdParams = z.object({ taskId: z.string().min(1) });
// The per-request driver lifts `inputResponses` out of params into
// ctx.mcpReq.inputResponses (2026-07-28 MRTR), so it is not part of this schema.
const UpdateTaskParams = z.looseObject({ taskId: z.string().min(1) });
const TaskResult = z.looseObject({
  resultType: z.literal("complete"),
  taskId: z.string(),
  status: z.enum(["working", "input_required", "completed", "failed", "cancelled"]),
});
const EmptyAck = z.object({ resultType: z.literal("complete") });

// The three task methods as plain functions, so the adapter can be tested without
// a transport. `meta` is the per-request envelope (or raw _meta).
export function durableTaskHandlers(deps: DurableTaskDeps) {
  return {
    "tasks/get": async (params: { taskId: string }, meta: unknown) => {
      requireTasksCapability(meta);
      const caller = await deps.getCaller();
      return deps.withClient(caller.orgId, (client) =>
        durableTasksGet({ client, workflow: deps.workflow, caller, taskId: params.taskId }),
      );
    },
    "tasks/update": async (params: { taskId: string; inputResponses: Record<string, unknown> }, meta: unknown) => {
      requireTasksCapability(meta);
      const caller = await deps.getCaller();
      return deps.withClient(caller.orgId, (client) =>
        durableTasksUpdate({
          client,
          workflow: deps.workflow,
          membership: deps.membership,
          caller,
          taskId: params.taskId,
          inputResponses: params.inputResponses,
        }),
      );
    },
    "tasks/cancel": async (params: { taskId: string }, meta: unknown) => {
      requireTasksCapability(meta);
      const caller = await deps.getCaller();
      return deps.withClient(caller.orgId, (client) =>
        durableTasksCancel({ client, workflow: deps.workflow, caller, taskId: params.taskId }),
      );
    },
  };
}

// Registers only tasks/get, tasks/update and tasks/cancel (no tasks/list, no tasks/result).
export function registerDurableTasks(server: McpServer, deps: DurableTaskDeps): void {
  const handlers = durableTaskHandlers(deps);
  const protocol = server.server;
  protocol.setRequestHandler("tasks/get", { params: TaskIdParams, result: TaskResult }, async (params, ctx) => {
    return handlers["tasks/get"](params, ctx.mcpReq.envelope ?? ctx.mcpReq._meta) as Promise<never>;
  });
  protocol.setRequestHandler("tasks/update", { params: UpdateTaskParams, result: EmptyAck }, async (params, ctx) => {
    return handlers["tasks/update"](
      { ...params, inputResponses: (ctx.mcpReq as { inputResponses?: Record<string, unknown> }).inputResponses ?? {} },
      ctx.mcpReq.envelope ?? ctx.mcpReq._meta,
    ) as Promise<never>;
  });
  protocol.setRequestHandler("tasks/cancel", { params: TaskIdParams, result: EmptyAck }, async (params, ctx) => {
    return handlers["tasks/cancel"](params, ctx.mcpReq.envelope ?? ctx.mcpReq._meta) as Promise<never>;
  });
}
