// Step 17: structured logging and tracing for MCP tool calls.
// Logs are JSON data: tool, user, company, request, duration and result.
// Never arguments, never secrets, never full personal data.
import { tracing } from "cloudflare:workers";

export type ToolLogResult = "ok" | "error" | "forbidden" | "refused";

export type ToolLog = {
  event: "tool_call";
  tool: string;
  userId?: string;
  orgId?: string;
  requestId?: string;
  durationMs: number;
  result: ToolLogResult;
  httpStatus?: number;
  errorType?: string;
};

// One structured line per call, easy to search and count in Workers Logs.
export function logToolCall(entry: ToolLog): void {
  try {
    console.log(JSON.stringify({ ...entry, ts: new Date().toISOString() }));
  } catch {
    // Logging must never break the request.
  }
}

// Map the tool result to a small, searchable outcome.
export function classifyToolResult(result: unknown): ToolLogResult {
  const r = result as { isError?: boolean; resultType?: string; content?: Array<{ text?: string }> } | null;
  if (r?.resultType === "input_required") return "ok";
  if (!r?.isError) return "ok";
  const text = (r.content ?? []).map((c) => String(c?.text ?? "")).join(" ");
  if (/confirmation refused|Nothing was done|declined|not confirmed/i.test(text)) return "refused";
  if (/requires an admin|not a member|mcp:write|forbidden|not authorized|requires the/i.test(text)) return "forbidden";
  return "error";
}

// Custom span around a unit of work (database, queue or workflow). Falls back to
// running the function directly if tracing is unavailable.
export function withSpan<T>(name: string, fn: () => Promise<T>): Promise<T> {
  try {
    return tracing.enterSpan(name, () => fn());
  } catch {
    return fn();
  }
}
