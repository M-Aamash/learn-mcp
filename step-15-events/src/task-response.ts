// Step 14 prototype: turn one tools/call result into a 2026-07-28 Tasks
// CreateTaskResult at the Streamable HTTP boundary, without changing the SDK.
//
// Scope: only `start_sales_report` for clients that declared the Tasks extension.
// Every other request/response (other tools, errors, notifications, OAuth) is
// returned byte-for-byte unchanged.
import { clientDeclaresTasks, MemoryTaskStore, TASKS_EXTENSION, type TaskRecord } from "./tasks-spike";

// Task metadata for the prototype. The real implementation derives TTL from the
// Workflow retention and the poll interval from the instance's progress.
export const TASK_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const TASK_POLL_INTERVAL_MS = 3000;

type JsonRpc = {
  jsonrpc?: string;
  id?: unknown;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: unknown;
};

// Prototype-only task store shared by the HTTP wrapper and the tasks/* handlers.
// In-memory means it is per-isolate and NOT durable; the real implementation uses
// the reports table in Neon plus the Workflow instance.
export const prototypeTaskStore = new MemoryTaskStore();

export function isStartSalesReportCall(body: unknown): boolean {
  const b = body as JsonRpc | null;
  if (!b || b.method !== "tools/call") return false;
  return (b.params as { name?: unknown } | undefined)?.name === "start_sales_report";
}

export function hasTasksCapability(body: unknown): boolean {
  const b = body as JsonRpc | null;
  return clientDeclaresTasks(b?.params?._meta);
}

// Build the task seed from the tool's own durable identity (report_id). Returns
// null for error results or anything that is not a started report, so those
// responses are never rewritten.
export function taskFromToolResult(result: unknown, now: Date = new Date()): TaskRecord | null {
  const r = result as { isError?: boolean; structuredContent?: { report_id?: unknown } } | null;
  if (!r || r.isError) return null;
  const reportId = r.structuredContent?.report_id;
  if (typeof reportId !== "string" || !reportId) return null;
  const ts = now.toISOString();
  return {
    taskId: reportId,
    status: "working",
    statusMessage: "The sales report is being generated.",
    createdAt: ts,
    lastUpdatedAt: ts,
    ttlMs: TASK_TTL_MS,
    pollIntervalMs: TASK_POLL_INTERVAL_MS,
  };
}

export function createTaskResult(task: TaskRecord): Record<string, unknown> {
  return { resultType: "task", ...task };
}

// Rewrite one JSON-RPC message body, returning the original text when nothing changes.
export function rewriteJsonRpcMessage(text: string, now: Date = new Date()): { text: string; changed: boolean } {
  let parsed: JsonRpc;
  try {
    parsed = JSON.parse(text) as JsonRpc;
  } catch {
    return { text, changed: false };
  }
  if (!parsed || typeof parsed !== "object" || parsed.method !== undefined) return { text, changed: false };
  const task = taskFromToolResult(parsed.result, now);
  if (!task) return { text, changed: false };
  // Prototype: record the handle so tasks/get can resolve it in the same isolate.
  prototypeTaskStore.put(task);
  return {
    text: JSON.stringify({ ...parsed, result: createTaskResult(task) }),
    changed: true,
  };
}

// SSE framing is kept as-is: only `data:` payloads are rewritten.
export function rewriteSse(text: string, now: Date = new Date()): { text: string; changed: boolean } {
  const blocks = text.split(/\r?\n\r?\n/);
  let changed = false;
  const out = blocks.map((block) => {
    const lines = block.split(/\r?\n/);
    const rewritten = lines.map((line) => {
      if (!line.startsWith("data:")) return line;
      const payload = line.slice(5).trimStart();
      const res = rewriteJsonRpcMessage(payload, now);
      if (!res.changed) return line;
      changed = true;
      return `data: ${res.text}`;
    });
    return rewritten.join("\n");
  });
  return { text: out.join("\n\n"), changed };
}

// Wrap the Streamable HTTP response. The request body is inspected on a clone,
// so the MCP handler still receives the untouched request.
export async function rewriteTaskResponse(
  response: Response,
  requestBody: unknown,
  now: Date = new Date(),
): Promise<Response> {
  if (!isStartSalesReportCall(requestBody) || !hasTasksCapability(requestBody)) return response;
  if (!response.ok || !response.body) return response;
  const contentType = response.headers.get("content-type") ?? "";
  const isSse = contentType.includes("text/event-stream");
  const isJson = contentType.includes("application/json");
  if (!isSse && !isJson) return response;

  const text = await response.text();
  const rewritten = isSse ? rewriteSse(text, now) : rewriteJsonRpcMessage(text, now);
  if (!rewritten.changed) {
    // Preserve the untouched response, including streaming headers.
    return new Response(text, { status: response.status, statusText: response.statusText, headers: response.headers });
  }
  return new Response(rewritten.text, { status: response.status, statusText: response.statusText, headers: response.headers });
}

export { TASKS_EXTENSION };
