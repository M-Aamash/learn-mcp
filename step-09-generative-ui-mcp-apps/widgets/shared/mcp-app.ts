import { App } from "@modelcontextprotocol/ext-apps";

export type ToolResult = {
  content?: Array<{ type?: string; text?: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

let appInstance: App | null = null;

export function getApp(): App {
  if (!appInstance) {
    appInstance = new App({ name: "stockroom-widget", version: "1.0.0" }, {}, { autoResize: true });
  }
  return appInstance;
}

export function connectApp(handlers: {
  onToolResult?: (result: ToolResult) => void;
  onToolInput?: (input: Record<string, unknown>) => void;
  onHostContextChanged?: (ctx: Record<string, unknown>) => void;
}) {
  const app = getApp();
  app.ontoolresult = (result) => handlers.onToolResult?.(result as ToolResult);
  // Some hosts send tool input before result; handle defensively.
  (app as any).ontoolinput = (input: Record<string, unknown>) => handlers.onToolInput?.(input);
  app.onhostcontextchanged = (ctx) => handlers.onHostContextChanged?.(ctx as Record<string, unknown>);
  void app.connect();
  return app;
}

export function getStructured<T = Record<string, unknown>>(result?: ToolResult | null): T | null {
  if (!result) return null;
  if (result.structuredContent && typeof result.structuredContent === "object") {
    return result.structuredContent as T;
  }
  // Fallback: try parsing text content as JSON.
  const text = result.content?.find((c) => c.type === "text")?.text;
  if (!text) return null;
  try { return JSON.parse(text) as T; } catch { return null; }
}

export function getErrorText(result?: ToolResult | null): string | null {
  if (!result) return null;
  if (result.isError) return result.content?.find((c) => c.type === "text")?.text ?? "Tool call failed.";
  const sc = getStructured<Record<string, unknown>>(result);
  if (sc && sc.ok === false && typeof sc.error === "string") return sc.error;
  return null;
}
