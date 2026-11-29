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
    resources?: Array<{ uri: string; name?: string }>;
    contents?: Array<{ uri?: string; text?: string }>;
    resourceTemplates?: Array<{ uriTemplate?: string }>;
    messages?: Array<{ role: string; content?: { text?: string } }>;
  };
  error?: { message?: string };
};

const meta = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientInfo": {
    name: "step-03-test",
    version: "1.0.0",
  },
  "io.modelcontextprotocol/clientCapabilities": {},
};

async function rpc(
  method: string,
  params: Record<string, unknown>,
  id: number,
  headerName?: string,
): Promise<{ status: number; body: JsonRpc }> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    host: "localhost",
    "MCP-Protocol-Version": "2026-07-28",
    "Mcp-Method": method,
  };
  if (headerName) headers["Mcp-Name"] = headerName;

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

describe("notes tools, resources and prompt", () => {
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
    expect(got.body.result?.structuredContent?.note).toEqual(note);

    const listed = await callTool("list_notes", {}, 4);
    expect(
      (listed.body.result?.structuredContent?.notes as Array<{ id: string }>).some(
        (item) => item.id === note.id,
      ),
    ).toBe(true);

    const deleted = await callTool("delete_note", { id: note.id }, 5);
    expect(deleted.body.result?.structuredContent?.deleted).toBe(true);

    const afterDelete = await callTool("get_note", { id: note.id }, 6);
    expect(afterDelete.body.result?.isError).toBe(true);
    expect(afterDelete.body.result?.content?.[0]?.text).toContain("list_notes");
  });

  it("exposes notes as resources and offers the summarize prompt", async () => {
    const created = await callTool(
      "create_note",
      { text: "Follow up with Lahore Traders", kind: "follow_up" },
      7,
    );
    const note = created.body.result?.structuredContent?.note as { id: string };

    const listed = await rpc("resources/list", {}, 8);
    expect(listed.status).toBe(200);
    expect((listed.body.result?.resources ?? []).some((r) => r.uri === `note://${note.id}`)).toBe(true);

    const templates = await rpc("resources/templates/list", {}, 9);
    expect(templates.status).toBe(200);
    expect(
      (templates.body.result?.resourceTemplates ?? []).some(
        (t) => t.uriTemplate === "note://{id}",
      ),
    ).toBe(true);

    const read = await rpc("resources/read", { uri: `note://${note.id}` }, 10, `note://${note.id}`);
    expect(read.status).toBe(200);
    expect(read.body.result?.contents?.[0]?.text).toBe("Follow up with Lahore Traders");

    const prompts = await rpc("prompts/list", {}, 11);
    expect(prompts.status).toBe(200);
    // prompts/list has no Mcp-Name header requirement; the result carries the name.
    expect(JSON.stringify(prompts.body)).toContain("summarize_notes");

    const prompt = await rpc(
      "prompts/get",
      { name: "summarize_notes", arguments: { tag: "follow_up" } },
      12,
      "summarize_notes",
    );
    expect(prompt.status).toBe(200);
    const text = prompt.body.result?.messages?.[0]?.content?.text ?? "";
    expect(text).toContain("list_notes");
    expect(text).toContain("note://{id}");
    expect(text).toContain("follow_up");

    await callTool("delete_note", { id: note.id }, 13);
    const after = await rpc("resources/list", {}, 14);
    expect((after.body.result?.resources ?? []).some((r) => r.uri === `note://${note.id}`)).toBe(false);
  });

  it("returns a recoverable error for invalid input", async () => {
    const invalid = await callTool("create_note", { text: "" }, 15);
    const serialized = JSON.stringify(invalid.body);
    expect([200, 400]).toContain(invalid.status);
    expect(serialized).toMatch(/text|Too small|too small/i);
  });
});
