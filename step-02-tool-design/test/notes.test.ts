import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

type JsonRpc = {
  result?: {
    content?: Array<{ text?: string }>;
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
    tools?: Array<{
      name: string;
      annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
    }>;
  };
  error?: { message?: string };
};

const meta = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientInfo": { name: "step-02-test", version: "1.0.0" },
  "io.modelcontextprotocol/clientCapabilities": {},
};

async function rpc(
  method: string,
  params: Record<string, unknown>,
  id: number,
  toolName?: string,
): Promise<{ status: number; body: JsonRpc }> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    host: "localhost",
    "MCP-Protocol-Version": "2026-07-28",
    "Mcp-Method": method,
  };
  if (toolName) headers["Mcp-Name"] = toolName;

  const response = await SELF.fetch("http://localhost/mcp", {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method,
      params: { ...params, _meta: meta },
    }),
  });
  return { status: response.status, body: (await response.json()) as JsonRpc };
}

function callTool(name: string, args: Record<string, unknown>, id: number) {
  return rpc("tools/call", { name, arguments: args }, id, name);
}

describe("notes tools", () => {
  it("lists four tools with the right annotations", async () => {
    const { status, body } = await rpc("tools/list", {}, 1);
    expect(status).toBe(200);
    const tools = body.result?.tools ?? [];
    expect(tools.map((tool) => tool.name).sort()).toEqual([
      "create_note",
      "delete_note",
      "get_note",
      "list_notes",
    ]);
    const byName = new Map(tools.map((tool) => [tool.name, tool]));
    expect(byName.get("list_notes")?.annotations?.readOnlyHint).toBe(true);
    expect(byName.get("get_note")?.annotations?.readOnlyHint).toBe(true);
    expect(byName.get("delete_note")?.annotations?.destructiveHint).toBe(true);
  });

  it("creates, reads, lists and deletes a note in KV", async () => {
    const created = await callTool(
      "create_note",
      { text: "Called Ali at Karachi Foods", customer: "Karachi Foods", kind: "call" },
      2,
    );
    expect(created.status).toBe(200);
    const note = created.body.result?.structuredContent?.note as {
      id: string;
      text: string;
    };
    expect(note.id).toBeTruthy();
    expect(note.text).toBe("Called Ali at Karachi Foods");

    const got = await callTool("get_note", { id: note.id }, 3);
    expect(got.status).toBe(200);
    expect(got.body.result?.structuredContent?.note).toEqual(note);

    const listed = await callTool("list_notes", {}, 4);
    expect(listed.status).toBe(200);
    const notes = listed.body.result?.structuredContent?.notes as Array<{
      id: string;
    }>;
    expect(notes.some((item) => item.id === note.id)).toBe(true);

    const deleted = await callTool("delete_note", { id: note.id }, 5);
    expect(deleted.status).toBe(200);
    expect(deleted.body.result?.structuredContent?.deleted).toBe(true);

    const afterDelete = await callTool("get_note", { id: note.id }, 6);
    expect(afterDelete.body.result?.isError).toBe(true);
    expect(afterDelete.body.result?.content?.[0]?.text).toContain("list_notes");
  });

  it("returns a recoverable error for invalid input", async () => {
    const invalid = await callTool("create_note", { text: "" }, 7);
    const serialized = JSON.stringify(invalid.body);
    expect([200, 400]).toContain(invalid.status);
    expect(serialized).toMatch(/text|Too small|too small/i);
  });
});
