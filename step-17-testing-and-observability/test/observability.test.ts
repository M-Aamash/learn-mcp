import { afterEach, describe, expect, it, vi } from "vitest";
import { classifyToolResult, logToolCall, withSpan } from "../src/observability";

afterEach(() => vi.restoreAllMocks());

describe("Step 17 structured logging", () => {
  it("emits one JSON line with the required fields and no arguments", () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    logToolCall({
      event: "tool_call",
      tool: "list_orders",
      userId: "user-1",
      orgId: "org-1",
      requestId: "req-1",
      durationMs: 12,
      result: "ok",
      httpStatus: 200,
    });
    expect(spy).toHaveBeenCalledTimes(1);
    const line = JSON.parse(String(spy.mock.calls[0][0]));
    expect(line).toMatchObject({ event: "tool_call", tool: "list_orders", result: "ok", durationMs: 12, userId: "user-1", orgId: "org-1" });
    expect(typeof line.ts).toBe("string");
    expect(line.arguments).toBeUndefined();
    expect(JSON.stringify(line)).not.toMatch(/postgresql|password|token/i);
  });

  it("classifies tool outcomes for search", () => {
    expect(classifyToolResult({ content: [] })).toBe("ok");
    expect(classifyToolResult({ isError: true, content: [{ text: "Confirmation refused: expired" }] })).toBe("refused");
    expect(classifyToolResult({ isError: true, content: [{ text: "This action requires an admin role" }] })).toBe("forbidden");
    expect(classifyToolResult({ isError: true, content: [{ text: "Unable to read report status right now." }] })).toBe("error");
  });

  it("runs work inside a span and returns its value", async () => {
    await expect(withSpan("test.span", async () => 42)).resolves.toBe(42);
  });
});
